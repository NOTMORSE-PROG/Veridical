"""The instructor's view of the panel's sheets for one check, and the
report's short summary of it (V-103).

Means, spreads and totals count only submitted sheets of panelists who are
on the group's panel now (assigned and switched on). Drafts and sheets of
people no longer on the panel are listed so nothing is hidden, and are left
out of every number. Points are the rubrics' own printed scale (D-038); the
readiness band is not touched here and nothing here feeds it.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from fractions import Fraction

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit.service import actor_stamp, write_audit_event
from app.config import Settings
from app.errors import ConflictError, NotFoundError, PanelSheetChangedError
from app.models.enums import AccountRole, CheckRunStatus, CriterionScope, PanelSheetStatus
from app.models.group import Group
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.panel import PanelAssignment, PanelSheet, PanelSheetEntry
from app.models.run import CheckRun, ReadinessReport
from app.panel.basis import panel_basis_for_runs, rubric_panel_points
from app.panel.freeze import lock_open_result
from app.panel.layout import SheetPart, sheet_layout, stored_results
from app.panel.prefill import ai_proposal, instructor_level
from app.panel.record import result_record
from app.panel.sheet_schemas import (
    AiProposalOut,
    ComparisonCriterionOut,
    ComparisonEntryOut,
    ComparisonPanelistOut,
    ComparisonSectionOut,
    ComparisonTotalOut,
    LevelPointsOut,
    PanelComparisonOut,
)
from app.panel.sheet_state import has_started, sheet_state
from app.panel.wording import panel_wording
from app.report.schemas import PanelSummaryOut, PanelSummarySectionOut


@dataclass(frozen=True)
class SpreadSummary:
    n: int
    mean: Fraction | None
    spread: Fraction | None
    disagreement: bool


def summarize(points: list[Decimal], max_points: Decimal, spread_fraction: float) -> SpreadSummary:
    """Mean and spread of submitted points for one criterion, worked in exact
    fractions. Disagreement needs two sheets at least and a spread above the
    configured share of the criterion's top points."""
    values = [Fraction(str(value)) for value in points]
    if not values:
        return SpreadSummary(0, None, None, False)
    mean = sum(values, Fraction(0)) / len(values)
    if len(values) < 2:
        return SpreadSummary(len(values), mean, None, False)
    spread = max(values) - min(values)
    limit = Fraction(str(spread_fraction)) * Fraction(str(max_points))
    return SpreadSummary(len(values), mean, spread, spread > limit)


def rounded(value: Fraction | None, decimals: int) -> float | None:
    if value is None:
        return None
    exact = Decimal(value.numerator) / Decimal(value.denominator)
    return float(exact.quantize(Decimal(1).scaleb(-decimals), rounding=ROUND_HALF_UP))


def reaches(total: Fraction, max_points: Decimal, pass_mark: Decimal) -> bool | None:
    possible = Fraction(str(max_points))
    if possible <= 0:
        return None
    return total * 100 >= Fraction(str(pass_mark)) * possible


@dataclass(frozen=True)
class Seat:
    """One person listed on the comparison: on the panel now, or the author
    of a sheet. `panelist_id` is None once that account was deleted."""

    panelist_id: int | None
    display_name: str
    on_panel: bool
    sheet: PanelSheet | None

    @property
    def counted(self) -> bool:
        return (
            self.on_panel
            and self.sheet is not None
            and self.sheet.status == PanelSheetStatus.submitted
        )


@dataclass
class PanelState:
    group: Group | None
    parts: list[SheetPart]
    seats: list[Seat]
    entries: dict[int, dict[int, PanelSheetEntry]]  # sheet id -> criterion id -> entry

    def counted(self) -> list[PanelSheet]:
        return [seat.sheet for seat in self.seats if seat.counted]

    def everyone_submitted(self) -> bool:
        on_panel = [seat for seat in self.seats if seat.on_panel]
        return bool(on_panel) and all(seat.counted for seat in on_panel)


async def load_panel_state(
    session: AsyncSession, check_run: CheckRun, manuscript: Manuscript, settings: Settings
) -> PanelState:
    group = await session.get(Group, manuscript.group_id) if manuscript.group_id else None
    # A manuscript filed under another instructor's group never reads that
    # group's panel: the same rule the report's points and a panelist's own
    # reach use.
    if group is not None and group.instructor_id != manuscript.instructor_id:
        group = None
    people: dict[int, Instructor] = {}
    on_panel: set[int] = set()
    if group is not None:
        for account in await session.scalars(
            select(Instructor)
            .join(PanelAssignment, PanelAssignment.panelist_id == Instructor.id)
            .where(PanelAssignment.group_id == group.id, Instructor.role == AccountRole.panelist)
        ):
            people[account.id] = account
            if account.deactivated_at is None:
                on_panel.add(account.id)
    by_panelist: dict[int, PanelSheet] = {}
    orphans: list[PanelSheet] = []
    for sheet, account in await session.execute(
        select(PanelSheet, Instructor)
        .outerjoin(Instructor, Instructor.id == PanelSheet.panelist_id)
        .where(PanelSheet.check_run_id == check_run.id)
        .order_by(PanelSheet.id)
        .execution_options(populate_existing=True)
    ):
        if account is None:
            orphans.append(sheet)
        else:
            by_panelist[account.id] = sheet
            people[account.id] = account
    seats = [
        Seat(account.id, account.display_name, account.id in on_panel, by_panelist.get(account.id))
        for account in sorted(people.values(), key=lambda a: (a.display_name, a.id))
    ]
    former = panel_wording()["former_panelist"]
    seats += [Seat(None, former, False, sheet) for sheet in orphans]
    sheet_ids = [seat.sheet.id for seat in seats if seat.sheet is not None]
    entries: dict[int, dict[int, PanelSheetEntry]] = {sheet_id: {} for sheet_id in sheet_ids}
    if sheet_ids:
        for entry in await session.scalars(
            select(PanelSheetEntry).where(PanelSheetEntry.sheet_id.in_(sheet_ids))
        ):
            entries[entry.sheet_id][entry.criterion_id] = entry
    parts = await sheet_layout(session, check_run, settings)
    return PanelState(group, parts, seats, entries)


def _section_totals(
    state: PanelState, part: SheetPart
) -> tuple[list[ComparisonTotalOut], dict[int, Fraction]]:
    """Each sheet's points on one rubric, and the totals that count toward
    the panel mean, keyed by sheet id."""
    totals = []
    counted_totals: dict[int, Fraction] = {}
    for seat in state.seats:
        sheet = seat.sheet
        if sheet is None:
            continue
        rows = [state.entries[sheet.id].get(row.criterion.id) for row in part.rows]
        filled = [entry for entry in rows if entry is not None and entry.points is not None]
        total = sum((Fraction(str(entry.points)) for entry in filled), Fraction(0))
        complete = len(filled) == len(part.rows)
        submitted = sheet.status == PanelSheetStatus.submitted
        totals.append(
            ComparisonTotalOut(
                panelist_id=seat.panelist_id,
                sheet_id=sheet.id,
                state=sheet_state(sheet.status, sheet.revision),
                total_points=float(total),
                max_points=float(part.max_points),
                complete=complete,
                meets_pass_mark=reaches(total, part.max_points, part.pass_mark)
                if submitted and complete
                else None,
            )
        )
        if seat.counted:
            counted_totals[sheet.id] = total
    return totals, counted_totals


def _panel_mean(counted_totals: dict[int, Fraction]) -> Fraction | None:
    if not counted_totals:
        return None
    return sum(counted_totals.values(), Fraction(0)) / len(counted_totals)


async def _owned_run(session: AsyncSession, instructor_id: int, check_run_id: int) -> CheckRun:
    run = await session.scalar(
        select(CheckRun)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .where(CheckRun.id == check_run_id, Manuscript.instructor_id == instructor_id)
    )
    if run is None:
        raise NotFoundError(f"No check run with id {check_run_id}.")
    return run


async def panel_comparison(
    session: AsyncSession, instructor_id: int, check_run_id: int, settings: Settings
) -> PanelComparisonOut:
    run = await _owned_run(session, instructor_id, check_run_id)
    return await comparison_for_run(session, run, settings)


async def comparison_for_run(
    session: AsyncSession, run: CheckRun, settings: Settings, *, viewer_id: int | None = None
) -> PanelComparisonOut:
    """The comparison of a check's sheets. With `viewer_id` (the chair), a
    sheet that is not submitted is not shown at all, except the viewer's own:
    the chair reads the others' submitted sheets, never their drafts."""
    from app.panel.chair import chair_of_group, chair_out

    if run.status != CheckRunStatus.done:
        raise ConflictError(panel_wording()["check_not_finished"])
    check_run_id = run.id
    manuscript = await session.get(Manuscript, run.manuscript_id)
    state = await load_panel_state(session, run, manuscript, settings)
    hidden: set[int | None] = set()
    if viewer_id is not None:
        state.seats = [
            seat
            if seat.panelist_id == viewer_id
            or seat.sheet is None
            or seat.sheet.status == PanelSheetStatus.submitted
            else Seat(seat.panelist_id, seat.display_name, seat.on_panel, None)
            for seat in state.seats
        ]
        hidden = {
            seat.panelist_id
            for seat in state.seats
            if seat.sheet is None and seat.panelist_id != viewer_id
        }
    chair = await chair_of_group(session, state.group.id if state.group else None)
    report = await session.scalar(
        select(ReadinessReport).where(ReadinessReport.check_run_id == check_run_id)
    )
    results = await stored_results(session, run.id)
    counted = state.counted()
    decimals = settings.panel_mean_decimals
    # The section totals are the report's: one computation (panel/basis.py)
    # for the mean and for met, below or waiting, snapshot included.
    basis = (await panel_basis_for_runs(session, [run.id]))[run.id]
    sections = []
    for part in state.parts:
        criteria = []
        for row in part.rows:
            result = results.get(row.criterion.id)
            detail = result.detail if result is not None else None
            proposal = (
                ai_proposal(detail, result.outcome.value, row.scale)
                if result is not None and row.criterion.scope == CriterionScope.paper
                else None
            )
            own = instructor_level(detail, row.scale)
            entries = []
            for seat in state.seats:
                sheet = seat.sheet
                entry = state.entries[sheet.id].get(row.criterion.id) if sheet else None
                if sheet is None or entry is None:
                    continue
                entries.append(
                    ComparisonEntryOut(
                        panelist_id=seat.panelist_id,
                        sheet_id=sheet.id,
                        state=sheet_state(sheet.status, sheet.revision),
                        level_name=entry.level_name,
                        points=float(entry.points) if entry.points is not None else None,
                        override_reason=entry.override_reason,
                        confirmed=entry.confirmed_at is not None,
                    )
                )
            summary = summarize(
                [
                    entry.points
                    for sheet in counted
                    if (entry := state.entries[sheet.id].get(row.criterion.id)) is not None
                    and entry.points is not None
                ],
                row.max_points,
                settings.panel_disagreement_spread_fraction,
            )
            criteria.append(
                ComparisonCriterionOut(
                    criterion_id=row.criterion.id,
                    text=row.criterion.text,
                    scope=row.criterion.scope.value,
                    max_points=float(row.max_points),
                    ai_proposal=AiProposalOut(
                        level_name=proposal.level_name,
                        points=float(proposal.points),
                        confidence=proposal.confidence,
                    )
                    if proposal
                    else None,
                    instructor_level=LevelPointsOut(level_name=own.name, points=own.points)
                    if own
                    else None,
                    entries=entries,
                    n_submitted=summary.n,
                    mean_points=rounded(summary.mean, decimals),
                    spread=rounded(summary.spread, decimals),
                    disagreement=summary.disagreement,
                )
            )
        totals, _ = _section_totals(state, part)
        points = rubric_panel_points(part.rubric, basis, part.pass_mark)
        sections.append(
            ComparisonSectionOut(
                rubric_id=part.rubric.id,
                title=part.rubric.title,
                position=part.position,
                pass_mark=float(part.pass_mark),
                max_points=float(part.max_points),
                criteria=criteria,
                totals=totals,
                panel_mean_total=points.mean_rounded(decimals),
                meets_pass_mark_by_panel_mean={"met": True, "below": False}.get(points.state),
                panel_state=points.state,
            )
        )
    return PanelComparisonOut(
        check_run_id=run.id,
        group_id=state.group.id if state.group else None,
        group_name=state.group.name if state.group else None,
        disagreement_spread_fraction=settings.panel_disagreement_spread_fraction,
        panelists=[
            ComparisonPanelistOut(
                panelist_id=seat.panelist_id,
                display_name=seat.display_name,
                on_panel=seat.on_panel,
                sheet_id=seat.sheet.id if seat.sheet else None,
                state=sheet_state(seat.sheet.status, seat.sheet.revision)
                if seat.sheet
                else ("not_submitted" if seat.panelist_id in hidden else "not_started"),
                revision=seat.sheet.revision if seat.sheet else None,
                submitted_at=seat.sheet.submitted_at if seat.sheet else None,
                is_chair=chair is not None and seat.panelist_id == chair.panelist_id,
            )
            for seat in state.seats
        ],
        sections=sections,
        chair=chair_out(chair, viewer_id),
        result=await result_record(session, report, for_panelist=viewer_id is not None),
    )


async def reopen_sheet(
    session: AsyncSession,
    instructor_id: int,
    check_run_id: int,
    sheet_id: int,
    expected_revision: int,
) -> ComparisonPanelistOut:
    """Hand a submitted sheet back to its panelist to correct and submit
    again. Only the instructor who owns the check can, and it is audited."""
    wording = panel_wording()
    await _owned_run(session, instructor_id, check_run_id)
    # A recorded result rests on the submitted sheets as they are. The check
    # is made under the report's lock, the one recording a result takes.
    await lock_open_result(session, check_run_id)
    sheet = await session.scalar(
        select(PanelSheet)
        .where(PanelSheet.id == sheet_id, PanelSheet.check_run_id == check_run_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if sheet is None:
        raise NotFoundError(wording["sheet_not_found"])
    if sheet.revision != expected_revision:
        raise PanelSheetChangedError(wording["sheet_changed"], sheet.revision)
    if sheet.status != PanelSheetStatus.submitted:
        raise ConflictError(wording["sheet_not_submitted"])
    if sheet.panelist_id is None:
        raise ConflictError(wording["sheet_owner_gone"])
    sheet.status = PanelSheetStatus.reopened
    sheet.reopened_at = datetime.now(UTC)
    sheet.submitted_at = None
    sheet.revision += 1
    await write_audit_event(
        session,
        event_type="panel_sheet_reopened",
        check_run_id=check_run_id,
        payload={
            **await actor_stamp(session, instructor_id, "instructor"),
            "sheet_id": sheet.id,
            "panelist_id": sheet.panelist_id,
            "instructor_id": instructor_id,
            "revision": sheet.revision,
        },
    )
    await session.commit()
    account = await session.get(Instructor, sheet.panelist_id)
    on_panel = await session.scalar(
        select(PanelAssignment.id)
        .join(Manuscript, Manuscript.group_id == PanelAssignment.group_id)
        .join(CheckRun, CheckRun.manuscript_id == Manuscript.id)
        .where(CheckRun.id == check_run_id, PanelAssignment.panelist_id == sheet.panelist_id)
    )
    return ComparisonPanelistOut(
        panelist_id=account.id,
        display_name=account.display_name,
        on_panel=on_panel is not None and account.deactivated_at is None,
        sheet_id=sheet.id,
        state=sheet_state(sheet.status, sheet.revision),
        revision=sheet.revision,
        submitted_at=sheet.submitted_at,
    )


async def panel_summary_for_run(
    session: AsyncSession, check_run: CheckRun, manuscript: Manuscript, settings: Settings
) -> PanelSummaryOut | None:
    """The report's line about the panel, or None when the group has no
    panel and no sheet exists for this check."""
    state = await load_panel_state(session, check_run, manuscript, settings)
    basis = (await panel_basis_for_runs(session, [check_run.id]))[check_run.id]
    # While a result is recorded the summary reads the recorded basis alone,
    # so it never mixes the panel as it was with the panel as it is.
    if not state.seats and not basis.from_snapshot:
        return None
    on_panel_sheets = [seat.sheet for seat in state.seats if seat.on_panel and seat.sheet]
    sections = []
    for part in state.parts:
        points = rubric_panel_points(part.rubric, basis, part.pass_mark)
        sections.append(
            PanelSummarySectionOut(
                position=part.position,
                rubric_id=part.rubric.id,
                title=part.rubric.title,
                panel_mean_points=points.mean_rounded(settings.panel_mean_decimals),
                max_points=float(part.max_points),
                pass_mark=float(part.pass_mark),
                meets_pass_mark_by_panel_mean={"met": True, "below": False}.get(points.state),
            )
        )
    if basis.from_snapshot:
        return PanelSummaryOut(
            assigned=basis.assigned,
            submitted=basis.submitted,
            drafts=basis.drafts,
            sections=sections,
        )
    return PanelSummaryOut(
        assigned=sum(1 for seat in state.seats if seat.on_panel),
        submitted=sum(1 for s in on_panel_sheets if s.status == PanelSheetStatus.submitted),
        drafts=sum(
            1 for s in on_panel_sheets if has_started(s) and s.status != PanelSheetStatus.submitted
        ),
        sections=sections,
    )
