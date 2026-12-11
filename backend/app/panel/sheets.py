"""A panelist's score sheet for one check (V-103, D-039).

The sheet is made the first time the panelist opens it, pre-filled from the
stored grading results so the suggestion is in view. A pre-filled row is not
the panelist's grade until they confirm it: by choosing a level (the
suggested one or another, with a reason), or by accepting the suggestions
in one recorded action. Rows with no suggestion need a chosen level, and so
do rows whose suggestion the system was unsure of: that suggestion is shown
for reference, never pre-filled or accepted in bulk. Submit
waits for every row to be confirmed. Only the panelist submits, and a
submitted sheet changes only after the instructor reopens it (ground rule
1). Every change carries the revision the panelist loaded, so two tabs
cannot overwrite each other unseen. Once the chair records the group's
result for the check, every sheet is frozen until the chair reopens it.
"""

from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit.service import actor_stamp, write_audit_event
from app.config import Settings
from app.errors import (
    NotFoundError,
    PanelEntryInvalidError,
    PanelSheetChangedError,
    PanelSheetIncompleteError,
    PanelSheetSubmittedError,
)
from app.models.enums import CriterionScope, PanelSheetStatus
from app.models.panel import PanelSheet, PanelSheetEntry
from app.models.run import CheckRun
from app.panel.chair import chair_for_run, chair_out
from app.panel.freeze import lock_open_result, result_is_recorded
from app.panel.layout import SheetPart, sheet_layout, stored_results
from app.panel.prefill import (
    DECIDED,
    UNSURE,
    Proposal,
    ai_proposal,
    level_by_name,
    snapshot_confidence,
)
from app.panel.reach import resolve_assigned_run
from app.panel.sheet_schemas import (
    PanelSheetOut,
    SheetEntryIn,
    SheetEntryOut,
    SheetSectionOut,
)
from app.panel.sheet_state import sheet_state
from app.panel.wording import panel_wording


def _float(value: Decimal | None) -> float | None:
    return float(value) if value is not None else None


def _awaiting_confirmation(entry: PanelSheetEntry) -> bool:
    return entry.level_name is not None and entry.confirmed_at is None


def has_decided_suggestion(entry: PanelSheetEntry) -> bool:
    """A suggestion the system decided itself: pre-filled, accepted in bulk,
    and the one a changed level has to give a reason against."""
    return snapshot_confidence(entry.ai_level_name, entry.ai_snapshot) == DECIDED


async def reference_proposals(
    session: AsyncSession,
    check_run_id: int,
    parts: list[SheetPart],
    entries: dict[int, PanelSheetEntry],
) -> dict[int, Proposal]:
    """Unsure proposals for paper rows stored with no suggestion at all,
    worked out from the stored grading results when the sheet is read.
    Sheets made before unsure suggestions were stored keep their rows as
    they are; this only lets them show the same reference line. Nothing is
    written, so a submitted sheet stays exactly as it was submitted."""
    wanted = [
        row
        for part in parts
        for row in part.rows
        if (entry := entries.get(row.criterion.id)) is not None
        and entry.scope == CriterionScope.paper
        and entry.ai_level_name is None
    ]
    if not wanted:
        return {}
    results = await stored_results(session, check_run_id)
    found: dict[int, Proposal] = {}
    for row in wanted:
        result = results.get(row.criterion.id)
        if result is None:
            continue
        proposal = ai_proposal(result.detail, result.outcome.value, row.scale)
        if proposal is not None and proposal.confidence == UNSURE:
            found[row.criterion.id] = proposal
    return found


async def _entries(session: AsyncSession, sheet_id: int) -> dict[int, PanelSheetEntry]:
    rows = await session.scalars(
        select(PanelSheetEntry)
        .where(PanelSheetEntry.sheet_id == sheet_id)
        .execution_options(populate_existing=True)
    )
    return {entry.criterion_id: entry for entry in rows}


def sheet_out(
    sheet: PanelSheet,
    parts: list[SheetPart],
    entries: dict[int, PanelSheetEntry],
    reference: dict[int, Proposal] | None = None,
    *,
    roles: dict | None = None,
) -> PanelSheetOut:
    """`roles` is who the group's chair is and whether a result is recorded
    (see `_roles`); without it the sheet shows no chair."""
    reference = reference or {}
    roles = roles or {}
    sections = []
    for part in parts:
        rows = []
        for row in part.rows:
            entry = entries.get(row.criterion.id)
            if entry is None:
                continue
            extra = reference.get(row.criterion.id) if entry.ai_level_name is None else None
            ai_level_name = extra.level_name if extra else entry.ai_level_name
            ai_points = extra.points if extra else entry.ai_points
            ai_snapshot = extra.snapshot if extra else entry.ai_snapshot
            rows.append(
                SheetEntryOut(
                    criterion_id=row.criterion.id,
                    text=row.criterion.text,
                    scope=entry.scope.value,
                    levels=row.scale,
                    max_points=float(row.max_points),
                    ai_level_name=ai_level_name,
                    ai_points=_float(ai_points),
                    ai_confidence=snapshot_confidence(ai_level_name, ai_snapshot),
                    ai_snapshot=ai_snapshot,
                    level_name=entry.level_name,
                    points=_float(entry.points),
                    override_reason=entry.override_reason,
                    confirmed=entry.confirmed_at is not None,
                    confirmed_at=entry.confirmed_at,
                    overrides_suggestion=has_decided_suggestion(entry)
                    and entry.level_name is not None
                    and entry.level_name != entry.ai_level_name,
                    updated_at=entry.updated_at,
                )
            )
        own = _part_entries(part, entries)
        sections.append(
            SheetSectionOut(
                rubric_id=part.rubric.id,
                title=part.rubric.title,
                position=part.position,
                pass_mark=float(part.pass_mark),
                max_points=float(part.max_points),
                total_points=float(sum((e.points or Decimal(0) for e in own), Decimal(0))),
                n_empty=sum(1 for e in own if e.level_name is None),
                n_unconfirmed=sum(1 for e in own if _awaiting_confirmation(e)),
                entries=rows,
            )
        )
    n_empty = sum(1 for entry in entries.values() if entry.level_name is None)
    return PanelSheetOut(
        sheet_id=sheet.id,
        check_run_id=sheet.check_run_id,
        status=sheet.status.value,
        state=sheet_state(sheet.status, sheet.revision),  # type: ignore[arg-type]
        revision=sheet.revision or 0,
        submitted_at=sheet.submitted_at,
        reopened_at=sheet.reopened_at,
        editable=sheet.status != PanelSheetStatus.submitted
        and not roles.get("result_recorded", False),
        chair=roles.get("chair"),
        is_chair=roles["chair"].is_you if roles.get("chair") is not None else False,
        result_recorded=roles.get("result_recorded", False),
        n_entries=len(entries),
        n_empty=n_empty,
        n_unconfirmed=sum(1 for entry in entries.values() if _awaiting_confirmation(entry)),
        sections=sections,
    )


async def _roles(session: AsyncSession, panelist_id: int, check_run_id: int) -> dict:
    """The group's chair as this panelist sees them, and whether the chair's
    result for the check is recorded (which freezes the sheet)."""
    return {
        "chair": chair_out(await chair_for_run(session, check_run_id), panelist_id),
        "result_recorded": await result_is_recorded(session, check_run_id),
    }


def _part_entries(part: SheetPart, entries: dict[int, PanelSheetEntry]) -> list[PanelSheetEntry]:
    return [entries[row.criterion.id] for row in part.rows if row.criterion.id in entries]


async def _create_entries(
    session: AsyncSession, sheet_id: int, check_run: CheckRun, parts: list[SheetPart]
) -> None:
    results = await stored_results(session, check_run.id)
    for part in parts:
        for row in part.rows:
            proposal = None
            if row.criterion.scope != CriterionScope.presentation:
                result = results.get(row.criterion.id)
                if result is not None:
                    proposal = ai_proposal(result.detail, result.outcome.value, row.scale)
            prefilled = proposal if proposal is not None and proposal.decided else None
            session.add(
                PanelSheetEntry(
                    sheet_id=sheet_id,
                    criterion_id=row.criterion.id,
                    rubric_position=part.position,
                    scope=row.criterion.scope,
                    ai_level_name=proposal.level_name if proposal else None,
                    ai_points=proposal.points if proposal else None,
                    ai_snapshot=proposal.snapshot if proposal else None,
                    # A decided suggestion is shown pre-filled, and
                    # unconfirmed (confirmed_at NULL) until the panelist
                    # confirms it. An unsure one leaves the row empty.
                    level_name=prefilled.level_name if prefilled else None,
                    points=prefilled.points if prefilled else None,
                )
            )


async def _unsaved_sheet(
    session: AsyncSession, panelist_id: int, check_run: CheckRun, parts: list[SheetPart]
) -> PanelSheetOut:
    """The sheet as it would open, built without writing a row. The entries
    are plain objects the session never sees, so nothing is persisted."""
    results = await stored_results(session, check_run.id)
    entries: dict[int, PanelSheetEntry] = {}
    for part in parts:
        for row in part.rows:
            proposal = None
            if row.criterion.scope != CriterionScope.presentation:
                result = results.get(row.criterion.id)
                if result is not None:
                    proposal = ai_proposal(result.detail, result.outcome.value, row.scale)
            prefilled = proposal if proposal is not None and proposal.decided else None
            entries[row.criterion.id] = PanelSheetEntry(
                criterion_id=row.criterion.id,
                rubric_position=part.position,
                scope=row.criterion.scope,
                ai_level_name=proposal.level_name if proposal else None,
                ai_points=proposal.points if proposal else None,
                ai_snapshot=proposal.snapshot if proposal else None,
                level_name=prefilled.level_name if prefilled else None,
                points=prefilled.points if prefilled else None,
                updated_at=check_run.finished_at or datetime.now(UTC),
            )
    sheet = PanelSheet(
        id=0,
        check_run_id=check_run.id,
        panelist_id=panelist_id,
        status=PanelSheetStatus.draft,
        revision=0,
    )
    reference = await reference_proposals(session, check_run.id, parts, entries)
    roles = await _roles(session, panelist_id, check_run.id)
    return sheet_out(sheet, parts, entries, reference, roles=roles)


async def open_sheet(
    session: AsyncSession, panelist_id: int, check_run_id: int, settings: Settings
) -> PanelSheetOut:
    await resolve_assigned_run(session, panelist_id, check_run_id)
    check_run = await session.get(CheckRun, check_run_id)
    parts = await sheet_layout(session, check_run, settings)
    if await result_is_recorded(session, check_run_id):
        existing = await session.scalar(
            select(PanelSheet).where(
                PanelSheet.check_run_id == check_run_id, PanelSheet.panelist_id == panelist_id
            )
        )
        if existing is None:
            # The sheet is frozen and nothing was started, so reading it must
            # not leave a draft behind: show it from the layout, unsaved.
            return await _unsaved_sheet(session, panelist_id, check_run, parts)
    # Two first opens at once (two tabs) must make one sheet: the unique
    # pair decides, and the loser reads the winner's sheet.
    created = await session.scalar(
        insert(PanelSheet)
        .values(check_run_id=check_run_id, panelist_id=panelist_id)
        .on_conflict_do_nothing(constraint="uq_panel_sheet_run_panelist")
        .returning(PanelSheet.id)
    )
    if created is not None:
        await _create_entries(session, created, check_run, parts)
        await session.commit()
    sheet = await session.scalar(
        select(PanelSheet)
        .where(PanelSheet.check_run_id == check_run_id, PanelSheet.panelist_id == panelist_id)
        .execution_options(populate_existing=True)
    )
    entries = await _entries(session, sheet.id)
    reference = await reference_proposals(session, check_run_id, parts, entries)
    roles = await _roles(session, panelist_id, check_run_id)
    return sheet_out(sheet, parts, entries, reference, roles=roles)


async def _editable_sheet(
    session: AsyncSession, panelist_id: int, check_run_id: int, expected_revision: int
) -> PanelSheet:
    """The panelist's sheet, locked for this change, after the reach, the
    revision and the submitted state have all been checked. The report's
    lock comes first and the recorded-result check is made under it, so a
    change that began before the chair recorded cannot commit after."""
    await resolve_assigned_run(session, panelist_id, check_run_id)
    await lock_open_result(session, check_run_id)
    sheet = await session.scalar(
        select(PanelSheet)
        .where(PanelSheet.check_run_id == check_run_id, PanelSheet.panelist_id == panelist_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if sheet is None:
        raise NotFoundError(panel_wording()["sheet_not_found"])
    if sheet.revision != expected_revision:
        raise PanelSheetChangedError(panel_wording()["sheet_changed"], sheet.revision)
    if sheet.status == PanelSheetStatus.submitted:
        raise PanelSheetSubmittedError(panel_wording()["sheet_submitted"])
    return sheet


async def _finish(
    session: AsyncSession, sheet: PanelSheet, check_run_id: int, settings: Settings
) -> PanelSheetOut:
    await session.commit()
    check_run = await session.get(CheckRun, check_run_id)
    parts = await sheet_layout(session, check_run, settings)
    await session.refresh(sheet)
    entries = await _entries(session, sheet.id)
    reference = await reference_proposals(session, check_run_id, parts, entries)
    roles = await _roles(session, sheet.panelist_id, check_run_id)
    return sheet_out(sheet, parts, entries, reference, roles=roles)


async def set_entry(
    session: AsyncSession,
    panelist_id: int,
    check_run_id: int,
    criterion_id: int,
    body: SheetEntryIn,
    settings: Settings,
) -> PanelSheetOut:
    wording = panel_wording()
    sheet = await _editable_sheet(session, panelist_id, check_run_id, body.expected_revision)
    entries = await _entries(session, sheet.id)
    entry = entries.get(criterion_id)
    if entry is None:
        raise NotFoundError(wording["criterion_not_on_sheet"])
    check_run = await session.get(CheckRun, check_run_id)
    parts = await sheet_layout(session, check_run, settings)
    row = next(
        (row for part in parts for row in part.rows if row.criterion.id == criterion_id), None
    )
    if row is None:
        raise NotFoundError(wording["criterion_not_on_sheet"])

    previous = entry.level_name
    if body.level_name is None:
        level_name, points, reason = None, None, None
    else:
        level = level_by_name(row.scale, body.level_name)
        if level is None:
            raise PanelEntryInvalidError(wording["level_unknown"], "level_name")
        level_name, points, reason = level.name, Decimal(str(level.points)), None
        # A reason is asked for only where there was a decided proposal to
        # differ from; on rows with none (presentation, undecided) or only an
        # unsure reference there is nothing to explain, and going back to
        # the proposal drops the reason.
        if has_decided_suggestion(entry) and level.name != entry.ai_level_name:
            reason = (body.override_reason or "").strip()
            if not reason:
                raise PanelEntryInvalidError(wording["reason_required"], "override_reason")
            if len(reason) > settings.panel_override_reason_max_chars:
                raise PanelEntryInvalidError(
                    wording["reason_too_long"].format(
                        max_chars=settings.panel_override_reason_max_chars
                    ),
                    "override_reason",
                )
    now = datetime.now(UTC)
    entry.level_name, entry.points, entry.override_reason = level_name, points, reason
    # Choosing a level, the suggested one included, is the panelist's own
    # confirmation of it; emptying the row takes the confirmation away.
    entry.confirmed_at = now if level_name is not None else None
    entry.updated_at = now
    sheet.revision += 1
    if reason is not None and level_name != previous:
        await write_audit_event(
            session,
            event_type="panel_sheet_override_set",
            check_run_id=check_run_id,
            payload={
                **await actor_stamp(session, panelist_id, "panelist"),
                "sheet_id": sheet.id,
                "panelist_id": panelist_id,
                "criterion_id": criterion_id,
                "ai_level_name": entry.ai_level_name,
                "level_name": level_name,
            },
        )
    return await _finish(session, sheet, check_run_id, settings)


async def accept_all(
    session: AsyncSession,
    panelist_id: int,
    check_run_id: int,
    expected_revision: int,
    settings: Settings,
) -> PanelSheetOut:
    """The panelist's one action for "I accept the suggestions": every paper
    row with a decided suggestion that the panelist has not confirmed yet is
    set to the suggestion and confirmed. Rows they already confirmed are left
    alone, presentation rows are never touched (the system did not see the
    defense), and neither are rows whose suggestion the system was unsure
    of: each of those needs the panelist's own choice. Recorded in the audit
    with the number of rows."""
    sheet = await _editable_sheet(session, panelist_id, check_run_id, expected_revision)
    now = datetime.now(UTC)
    accepted = 0
    for entry in (await _entries(session, sheet.id)).values():
        if (
            entry.scope == CriterionScope.paper
            and has_decided_suggestion(entry)
            and entry.confirmed_at is None
        ):
            entry.level_name, entry.points = entry.ai_level_name, entry.ai_points
            entry.override_reason = None
            entry.confirmed_at = now
            entry.updated_at = now
            accepted += 1
    if accepted:
        sheet.revision += 1
        await write_audit_event(
            session,
            event_type="panel_sheet_suggestions_accepted",
            check_run_id=check_run_id,
            payload={
                **await actor_stamp(session, panelist_id, "panelist"),
                "sheet_id": sheet.id,
                "panelist_id": panelist_id,
                "count": accepted,
            },
        )
    return await _finish(session, sheet, check_run_id, settings)


async def submit_sheet(
    session: AsyncSession,
    panelist_id: int,
    check_run_id: int,
    expected_revision: int,
    settings: Settings,
) -> PanelSheetOut:
    sheet = await _editable_sheet(session, panelist_id, check_run_id, expected_revision)
    entries = await _entries(session, sheet.id)
    ordered = sorted(entries.values(), key=lambda entry: (entry.rubric_position, entry.id))
    pending = [entry.criterion_id for entry in ordered if entry.confirmed_at is None]
    if pending:
        raise PanelSheetIncompleteError(
            panel_wording()["sheet_incomplete"].format(count=len(pending)),
            pending,
            empty_criterion_ids=[e.criterion_id for e in ordered if e.level_name is None],
            unconfirmed_criterion_ids=[
                e.criterion_id for e in ordered if _awaiting_confirmation(e)
            ],
        )
    sheet.status = PanelSheetStatus.submitted
    sheet.submitted_at = datetime.now(UTC)
    sheet.revision += 1
    await write_audit_event(
        session,
        event_type="panel_sheet_submitted",
        check_run_id=check_run_id,
        payload={
            **await actor_stamp(session, panelist_id, "panelist"),
            "sheet_id": sheet.id,
            "panelist_id": panelist_id,
            "revision": sheet.revision,
        },
    )
    return await _finish(session, sheet, check_run_id, settings)
