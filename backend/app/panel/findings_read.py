"""What the panel and the instructor read about a finding's shared state
(D-043): the last action on it, who took it, and its history.

The state itself lives on the flag, one per finding. Who acted comes from the
audit entries each action writes, so it is the record of what really
happened, not a second copy that could drift. Words an instructor wrote
earlier stay on record but are not shown to panelists.
"""

from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.flags.finding_copy import family_label, finding_title, what_to_check
from app.models.audit import AuditLog
from app.models.instructor import Instructor
from app.panel.sheet_schemas import (
    FindingArithmeticOut,
    FindingHistoryItemOut,
    FindingHistoryOut,
    PanelistFindingNoteOut,
    PanelistFlagOut,
)
from app.panel.wording import panel_wording
from app.report.schemas import FlagSummaryOut

# Audit event -> the action it records. The text each one carries sits under
# a different payload key.
_EVENT_ACTIONS = {
    "flag_overridden": ("dismissed", "reason"),
    "flag_finding_confirmed": ("confirmed", "note"),
    "citation_source_confirmed": ("source_confirmed", "reason"),
    "flag_restored": ("restored", "reason"),
    "flag_reopened_by_correction": ("reopened", None),
    "flag_values_corrected": ("values_corrected", "note"),
    "flag_annotated": ("annotated", "annotation"),
}
# Actions that change the finding's state; an annotation is a note beside it.
_STATE_ACTIONS = {
    "dismissed",
    "confirmed",
    "source_confirmed",
    "reopened",
    "restored",
    "values_corrected",
}


async def _events(
    session: AsyncSession, check_run_id: int, flag_id: int | None = None
) -> list[dict[str, Any]]:
    query = select(AuditLog).where(
        AuditLog.check_run_id == check_run_id, AuditLog.event_type.in_(_EVENT_ACTIONS)
    )
    if flag_id is not None:
        query = query.where(AuditLog.payload["flag_id"].as_integer() == flag_id)
    rows = await session.scalars(query.order_by(AuditLog.id))
    events = []
    for row in rows:
        payload = row.payload or {}
        flag_id = payload.get("flag_id")
        if not isinstance(flag_id, int):
            continue
        action, text_key = _EVENT_ACTIONS[row.event_type]
        actor_id = payload.get("actor_id", payload.get("instructor_id"))
        events.append(
            {
                "flag_id": flag_id,
                "action": action,
                "actor_id": actor_id if isinstance(actor_id, int) else None,
                "actor_role": "panelist"
                if payload.get("actor_role") == "panelist"
                else "instructor",
                "at": row.created_at,
                "text": (payload.get(text_key) if text_key else None),
            }
        )
    return events


async def _names(session: AsyncSession, events: list[dict[str, Any]]) -> dict[int, str]:
    ids = {event["actor_id"] for event in events if event["actor_id"] is not None}
    if not ids:
        return {}
    return {
        account.id: account.display_name
        for account in await session.scalars(select(Instructor).where(Instructor.id.in_(ids)))
    }


def _shown_text(event: dict[str, Any]) -> str | None:
    """A panel member's words are shared with the panel; an instructor's
    earlier words are not."""
    return event["text"] if event["actor_role"] == "panelist" else None


async def finding_states(
    session: AsyncSession, check_run_id: int, flag_id: int | None = None
) -> dict[int, dict[str, Any]]:
    """Per flag: the last state-changing action and the last annotation."""
    events = await _events(session, check_run_id, flag_id)
    names = await _names(session, events)
    former = panel_wording()["former_account"]
    states: dict[int, dict[str, Any]] = {}
    for event in events:
        entry = states.setdefault(event["flag_id"], {})
        name = names.get(event["actor_id"], former)
        if event["action"] in _STATE_ACTIONS:
            entry["last"] = {**event, "name": name}
        else:
            entry["note"] = {**event, "name": name}
        # Every panelist's words are kept, one per audit entry: a note, or the
        # reason or note given with a confirm, dismiss, restore or correction.
        # A later action never hides an earlier one. An instructor's earlier
        # words stay on record but are not part of what the panel reads.
        if event["actor_role"] == "panelist" and event["text"]:
            entry.setdefault("notes", []).append({**event, "name": name})
    return states


def panelist_flag_fields(state: dict[str, Any] | None) -> dict[str, Any]:
    if not state:
        return {}
    fields: dict[str, Any] = {}
    last = state.get("last")
    if last:
        fields.update(
            last_action=last["action"],
            last_actor_name=last["name"],
            last_actor_role=last["actor_role"],
            last_actor_id=last["actor_id"],
            last_action_at=last["at"],
            state_note=_shown_text(last),
        )
    note = state.get("note")
    if note:
        fields.update(annotation=_shown_text(note), annotation_by_name=note["name"])
        if note["actor_role"] != "panelist":
            fields["annotation_by_name"] = None
        if not last:
            fields.update(
                last_action="annotated",
                last_actor_name=note["name"],
                last_actor_role=note["actor_role"],
                last_actor_id=note["actor_id"],
                last_action_at=note["at"],
            )
    return fields


async def finding_history(
    session: AsyncSession, check_run_id: int, flag_id: int, *, for_panelist: bool
) -> FindingHistoryOut:
    events = [e for e in await _events(session, check_run_id) if e["flag_id"] == flag_id]
    names = await _names(session, events)
    former = panel_wording()["former_account"]
    items = []
    for event in events:
        at: datetime = event["at"]
        text = _shown_text(event) if for_panelist else event["text"]
        items.append(
            FindingHistoryItemOut(
                action=event["action"],
                actor_name=names.get(event["actor_id"], former),
                actor_role=event["actor_role"],
                at=at,
                note=text,
            )
        )
    return FindingHistoryOut(flag_id=flag_id, items=items)


def with_state(
    card: PanelistFlagOut, state: dict[str, Any] | None, reader_id: int | None = None
) -> PanelistFlagOut:
    fields = panelist_flag_fields(state)
    fields["notes"] = [
        PanelistFindingNoteOut(
            author_name=note["name"],
            action=note["action"],
            is_you=(note["actor_id"] == reader_id)
            if note["actor_id"] is not None and reader_id is not None
            else None,
            at=note["at"],
            text=note["text"],
        )
        for note in (state or {}).get("notes", [])
    ]
    actor_id = fields.pop("last_actor_id", None)
    if "last_action" in fields:
        fields["last_actor_is_you"] = (
            actor_id == reader_id if actor_id is not None and reader_id is not None else None
        )
    return card.model_copy(update=fields)


def _reading(flag: FlagSummaryOut, private: Any) -> dict[str, Any]:
    """The title, family, location, what to check and the arithmetic of one
    finding, from the instructor's own record of it."""
    comparison = getattr(private, "p_value_comparison", None)
    stat_values = getattr(private, "stat_values", None)
    values = (
        [{"label": f.label, "value": f.value} for f in stat_values.fields] if stat_values else []
    )
    arithmetic = None
    if comparison is not None or values:
        arithmetic = FindingArithmeticOut(
            reported=comparison.reported if comparison else None,
            recalculated=comparison.recalculated if comparison else None,
            values=values,
        )
    return {
        "ordinal": flag.ordinal,
        "title": finding_title(flag.check_kind, flag.problem_kind, flag.criterion_text),
        "check_family": family_label(flag.check_kind),
        "what_to_check": what_to_check(
            flag.check_kind,
            flag.problem_kind,
            has_pair=bool(
                flag.is_passage_level or getattr(private, "agreement_pair", None) is not None
            ),
            has_citation_comparison=getattr(private, "citation_metadata_comparison", None)
            is not None,
        ),
        "location": flag.page_anchor,
        "arithmetic": arithmetic,
    }


async def panelist_cards(
    session: AsyncSession,
    check_run_id: int,
    flags: list[FlagSummaryOut],
    submitted: bool,
    records: list[Any] | None = None,
    reader_id: int | None = None,
) -> list[PanelistFlagOut]:
    """`records` are the instructor's own finding records (see
    `share.service.finding_flag_outs`): the cards read their evidence from
    them, so the panelist and the instructor are shown the same thing."""
    from app.panel.report_view import panelist_flag

    states = await finding_states(session, check_run_id)
    by_id = {record.id: record for record in records or []}
    cards = []
    for flag in flags:
        card = panelist_flag(flag, submitted).model_copy(update=_reading(flag, by_id.get(flag.id)))
        cards.append(with_state(card, states.get(flag.id), reader_id))
    return cards
