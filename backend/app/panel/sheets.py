"""A panelist's score sheet for one check (V-103, D-039).

The sheet is made the first time the panelist opens it, pre-filled from the
stored grading results. Every row stays the panelist's to confirm: accepting
a proposal, changing it with a reason, or choosing a level where there is
none. Only the panelist submits, and a submitted sheet changes only after
the instructor reopens it (ground rule 1). Every change carries the revision
the panelist loaded, so two tabs cannot overwrite each other unseen.
"""

from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit.service import write_audit_event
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
from app.panel.layout import SheetPart, sheet_layout, stored_results
from app.panel.prefill import ai_proposal, level_by_name
from app.panel.reach import resolve_assigned_run
from app.panel.sheet_schemas import (
    PanelSheetOut,
    SheetEntryIn,
    SheetEntryOut,
    SheetSectionOut,
)
from app.panel.wording import panel_wording


def _float(value: Decimal | None) -> float | None:
    return float(value) if value is not None else None


async def _entries(session: AsyncSession, sheet_id: int) -> dict[int, PanelSheetEntry]:
    rows = await session.scalars(
        select(PanelSheetEntry)
        .where(PanelSheetEntry.sheet_id == sheet_id)
        .execution_options(populate_existing=True)
    )
    return {entry.criterion_id: entry for entry in rows}


def sheet_out(
    sheet: PanelSheet, parts: list[SheetPart], entries: dict[int, PanelSheetEntry]
) -> PanelSheetOut:
    sections = []
    for part in parts:
        rows = []
        for row in part.rows:
            entry = entries.get(row.criterion.id)
            if entry is None:
                continue
            rows.append(
                SheetEntryOut(
                    criterion_id=row.criterion.id,
                    text=row.criterion.text,
                    scope=entry.scope.value,
                    levels=row.scale,
                    max_points=float(row.max_points),
                    ai_level_name=entry.ai_level_name,
                    ai_points=_float(entry.ai_points),
                    ai_snapshot=entry.ai_snapshot,
                    level_name=entry.level_name,
                    points=_float(entry.points),
                    override_reason=entry.override_reason,
                    overrides_suggestion=entry.ai_level_name is not None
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
                entries=rows,
            )
        )
    n_empty = sum(1 for entry in entries.values() if entry.level_name is None)
    return PanelSheetOut(
        sheet_id=sheet.id,
        check_run_id=sheet.check_run_id,
        status=sheet.status.value,
        revision=sheet.revision,
        submitted_at=sheet.submitted_at,
        reopened_at=sheet.reopened_at,
        editable=sheet.status != PanelSheetStatus.submitted,
        n_entries=len(entries),
        n_empty=n_empty,
        sections=sections,
    )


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
            session.add(
                PanelSheetEntry(
                    sheet_id=sheet_id,
                    criterion_id=row.criterion.id,
                    rubric_position=part.position,
                    scope=row.criterion.scope,
                    ai_level_name=proposal.level_name if proposal else None,
                    ai_points=proposal.points if proposal else None,
                    ai_snapshot=proposal.snapshot if proposal else None,
                    # The proposal is pre-filled as the panelist's level; it
                    # still counts as theirs only once they submit the sheet.
                    level_name=proposal.level_name if proposal else None,
                    points=proposal.points if proposal else None,
                )
            )


async def open_sheet(
    session: AsyncSession, panelist_id: int, check_run_id: int, settings: Settings
) -> PanelSheetOut:
    await resolve_assigned_run(session, panelist_id, check_run_id)
    check_run = await session.get(CheckRun, check_run_id)
    parts = await sheet_layout(session, check_run, settings)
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
    return sheet_out(sheet, parts, await _entries(session, sheet.id))


async def _editable_sheet(
    session: AsyncSession, panelist_id: int, check_run_id: int, expected_revision: int
) -> PanelSheet:
    """The panelist's sheet, locked for this change, after the reach, the
    revision and the submitted state have all been checked."""
    await resolve_assigned_run(session, panelist_id, check_run_id)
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
    return sheet_out(sheet, parts, await _entries(session, sheet.id))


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
        # A reason is asked for only where there was a proposal to differ
        # from; on rows with none (presentation, undecided) there is nothing
        # to explain, and going back to the proposal drops the reason.
        if entry.ai_level_name is not None and level.name != entry.ai_level_name:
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
    entry.level_name, entry.points, entry.override_reason = level_name, points, reason
    entry.updated_at = datetime.now(UTC)
    sheet.revision += 1
    if reason is not None and level_name != previous:
        await write_audit_event(
            session,
            event_type="panel_sheet_override_set",
            check_run_id=check_run_id,
            payload={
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
    """Fill every still-empty paper row that has a proposal with it. A row
    the panelist already chose is left alone, and presentation rows are
    never filled: the system did not see the defense."""
    sheet = await _editable_sheet(session, panelist_id, check_run_id, expected_revision)
    now = datetime.now(UTC)
    changed = 0
    for entry in (await _entries(session, sheet.id)).values():
        if (
            entry.scope == CriterionScope.paper
            and entry.level_name is None
            and entry.ai_level_name is not None
        ):
            entry.level_name, entry.points = entry.ai_level_name, entry.ai_points
            entry.override_reason = None
            entry.updated_at = now
            changed += 1
    if changed:
        sheet.revision += 1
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
    empty = sorted(
        (entry for entry in entries.values() if entry.level_name is None),
        key=lambda entry: (entry.rubric_position, entry.id),
    )
    if empty:
        raise PanelSheetIncompleteError(
            panel_wording()["sheet_incomplete"].format(count=len(empty)),
            [entry.criterion_id for entry in empty],
        )
    sheet.status = PanelSheetStatus.submitted
    sheet.submitted_at = datetime.now(UTC)
    sheet.revision += 1
    await write_audit_event(
        session,
        event_type="panel_sheet_submitted",
        check_run_id=check_run_id,
        payload={"sheet_id": sheet.id, "panelist_id": panelist_id, "revision": sheet.revision},
    )
    return await _finish(session, sheet, check_run_id, settings)
