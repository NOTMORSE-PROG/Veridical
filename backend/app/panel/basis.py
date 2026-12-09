"""The panel's points on each rubric: the official reading of a check (D-043).

A rubric's points are the mean of the submitted score sheets of the people on
the group's panel now (assigned and switched on). Drafts, and sheets of people
no longer on the panel, are left out. Each sheet's total covers every
levelled criterion of the rubric, paper and presentation alike, which is what
the sheet offers; the pass mark is then read against that mean.

The report's rubric sections, the share link, the PDF and the Overview's pass
counts all take their numbers from here, so one manuscript never reads
differently in two places. Worked in exact fractions: in floating point 29 of
50 is 57.99999999999999 percent, which would miss a pass mark of 58 that the
panel's points actually reach.
"""

from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from fractions import Fraction
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import AccountRole, PanelSheetStatus
from app.models.group import Group
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.panel import PanelAssignment, PanelSheet, PanelSheetEntry
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckRun
from app.report.judgments import criterion_scale

PanelState = Literal["met", "below", "waiting"]


@dataclass(frozen=True)
class PanelBasis:
    """How many people are on a check's panel, and each counted sheet's total
    on each rubric (rubric id -> one total per counted sheet)."""

    assigned: int = 0
    submitted: int = 0
    totals: dict[int, list[Fraction]] = field(default_factory=dict)


@dataclass(frozen=True)
class RubricPanelPoints:
    mean: Fraction | None
    max_points: Decimal
    sheets: int
    assigned: int
    pass_mark: Decimal

    @property
    def has_scale(self) -> bool:
        return self.max_points > 0

    @property
    def state(self) -> PanelState:
        """Met or below once one counted sheet is in; waiting before that, and
        for a rubric with no points to reach."""
        if self.mean is None or not self.has_scale:
            return "waiting"
        reached = self.mean * 100 >= Fraction(str(self.pass_mark)) * Fraction(str(self.max_points))
        return "met" if reached else "below"

    def mean_rounded(self, decimals: int) -> float | None:
        if self.mean is None:
            return None
        exact = Decimal(self.mean.numerator) / Decimal(self.mean.denominator)
        return float(exact.quantize(Decimal(1).scaleb(-decimals), rounding=ROUND_HALF_UP))


def sheet_max_points(rubric: Rubric) -> Decimal:
    """Points one sheet offers on this rubric: the top level of every
    criterion whose levels can be read (the rows the sheet is made of)."""
    total = Decimal(0)
    for criterion in rubric.criteria:
        scale = criterion_scale(criterion)
        if scale is None:
            continue
        total += max(Decimal(str(level.points)) for level in scale)
    return total


def rubric_panel_points(rubric: Rubric, basis: PanelBasis, pass_mark: Decimal) -> RubricPanelPoints:
    totals = basis.totals.get(rubric.id, [])
    mean = sum(totals, Fraction(0)) / len(totals) if totals else None
    return RubricPanelPoints(
        mean=mean,
        max_points=sheet_max_points(rubric),
        sheets=len(totals),
        assigned=basis.assigned,
        pass_mark=pass_mark,
    )


async def panel_basis_for_runs(session: AsyncSession, run_ids: list[int]) -> dict[int, PanelBasis]:
    """One panel basis per check run, in two queries however many runs."""
    if not run_ids:
        return {}
    on_panel = (
        select(PanelAssignment.group_id.label("group_id"), PanelAssignment.panelist_id.label("pid"))
        .join(Instructor, Instructor.id == PanelAssignment.panelist_id)
        .where(Instructor.role == AccountRole.panelist, Instructor.deactivated_at.is_(None))
        .subquery("on_panel")
    )
    assigned = {
        run_id: count
        for run_id, count in await session.execute(
            select(CheckRun.id, func.count(on_panel.c.pid))
            .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
            .outerjoin(on_panel, on_panel.c.group_id == Manuscript.group_id)
            .where(CheckRun.id.in_(run_ids))
            .group_by(CheckRun.id)
        )
    }
    # A manuscript filed under another instructor's group never counts that
    # group's panel, the same rule the panelist's own reach uses.
    sheet_totals = (
        select(
            PanelSheet.check_run_id,
            PanelSheet.id,
            Criterion.rubric_id,
            func.sum(PanelSheetEntry.points),
        )
        .join(PanelSheetEntry, PanelSheetEntry.sheet_id == PanelSheet.id)
        .join(Criterion, Criterion.id == PanelSheetEntry.criterion_id)
        .join(CheckRun, CheckRun.id == PanelSheet.check_run_id)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .join(
            Group,
            (Group.id == Manuscript.group_id) & (Group.instructor_id == Manuscript.instructor_id),
        )
        .join(
            on_panel,
            (on_panel.c.group_id == Group.id) & (on_panel.c.pid == PanelSheet.panelist_id),
        )
        .where(
            PanelSheet.check_run_id.in_(run_ids), PanelSheet.status == PanelSheetStatus.submitted
        )
        .group_by(PanelSheet.check_run_id, PanelSheet.id, Criterion.rubric_id)
        .order_by(PanelSheet.check_run_id, PanelSheet.id)
    )
    totals: dict[int, dict[int, list[Fraction]]] = {run_id: {} for run_id in run_ids}
    sheets: dict[int, set[int]] = {run_id: set() for run_id in run_ids}
    for run_id, sheet_id, rubric_id, points in await session.execute(sheet_totals):
        sheets[run_id].add(sheet_id)
        totals[run_id].setdefault(rubric_id, []).append(Fraction(str(points or 0)))
    return {
        run_id: PanelBasis(
            assigned=assigned.get(run_id, 0),
            submitted=len(sheets[run_id]),
            totals=totals[run_id],
        )
        for run_id in run_ids
    }
