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

from app.models.audit import AuditLog
from app.models.instructor import Instructor
from app.panel.sheet_schemas import FindingHistoryItemOut, FindingHistoryOut, PanelistFlagOut
from app.panel.wording import panel_wording
from app.report.schemas import FlagSummaryOut

# Audit event -> the action it records. The text each one carries sits under
# a different payload key.
_EVENT_ACTIONS = {
    "flag_overridden": ("dismissed", "reason"),
    "flag_finding_confirmed": ("confirmed", "note"),
    "citation_source_confirmed": ("source_confirmed", "reason"),
    "flag_reopened_by_correction": ("reopened", None),
    "flag_values_corrected": ("values_corrected", "note"),
    "flag_annotated": ("annotated", "annotation"),
}
# Actions that change the finding's state; an annotation is a note beside it.
_STATE_ACTIONS = {"dismissed", "confirmed", "source_confirmed", "reopened", "values_corrected"}


async def _events(session: AsyncSession, check_run_id: int) -> list[dict[str, Any]]:
    rows = await session.scalars(
        select(AuditLog)
        .where(AuditLog.check_run_id == check_run_id, AuditLog.event_type.in_(_EVENT_ACTIONS))
        .order_by(AuditLog.id)
    )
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


async def finding_states(session: AsyncSession, check_run_id: int) -> dict[int, dict[str, Any]]:
    """Per flag: the last state-changing action and the last annotation."""
    events = await _events(session, check_run_id)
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


def with_state(card: PanelistFlagOut, state: dict[str, Any] | None) -> PanelistFlagOut:
    return card.model_copy(update=panelist_flag_fields(state))


async def panelist_cards(
    session: AsyncSession, check_run_id: int, flags: list[FlagSummaryOut], submitted: bool
) -> list[PanelistFlagOut]:
    from app.panel.report_view import panelist_flag

    states = await finding_states(session, check_run_id)
    return [with_state(panelist_flag(flag, submitted), states.get(flag.id)) for flag in flags]
