"""The panel's points on each rubric: the official reading of a check (D-043).

A rubric's points are the mean of the submitted score sheets of the people on
the group's panel now (assigned and switched on). Drafts, and sheets of people
no longer on the panel, are left out. Each sheet's total covers every
levelled criterion of the rubric, paper and presentation alike, which is what
the sheet offers; the pass mark is then read against that mean.

Once the panel's chair records a result, the basis is written down with it
(`snapshot_for_run`) and every reader takes that snapshot while the result
stands, so a later change to the panel or to an account cannot move the
official points. A decision with no snapshot (recorded before the panel
recorded results) rests on the instructor's recorded basis whatever sheets
exist, and reads as that recorded result (`legacy_recorded`); no panel or
account change can move it.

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

from app.config import get_settings
from app.models.enums import AccountRole, PanelSheetStatus
from app.models.group import Group
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.panel import PanelAssignment, PanelSheet, PanelSheetEntry
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckRun, CheckRunRubric, ReadinessReport
from app.pipeline.applied_rubrics import applied_rubrics, effective_pass_mark
from app.report.judgments import criterion_scale

PanelState = Literal["met", "below", "waiting"]


@dataclass(frozen=True)
class PanelBasis:
    """How many people are on a check's panel, and each counted sheet's total
    on each rubric (rubric id -> one total per counted sheet)."""

    assigned: int = 0
    submitted: int = 0
    totals: dict[int, list[Fraction]] = field(default_factory=dict)
    # Set only when read back from a recorded result: the points each rubric
    # offered then, and who had submitted. Live bases work these out.
    max_points: dict[int, Decimal] = field(default_factory=dict)
    submitted_by: list[str] = field(default_factory=list)
    drafts: int = 0
    pass_marks: dict[int, Decimal] = field(default_factory=dict)
    from_snapshot: bool = False
    # A decision with no snapshot: its own recorded points are what the check
    # reads as, and the live panel's sheets are not consulted for them.
    legacy_recorded: bool = False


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
    # A snapshot carries the points on offer and the pass mark it was recorded
    # with; both are read back as stored, even when the stored points are 0.
    max_points = basis.max_points.get(rubric.id)
    return RubricPanelPoints(
        mean=mean,
        max_points=max_points if max_points is not None else sheet_max_points(rubric),
        sheets=len(totals),
        assigned=basis.assigned,
        pass_mark=basis.pass_marks.get(rubric.id, pass_mark),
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
            .outerjoin(
                Group,
                (Group.id == Manuscript.group_id)
                & (Group.instructor_id == Manuscript.instructor_id),
            )
            .outerjoin(on_panel, on_panel.c.group_id == Group.id)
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
    recorded = {
        run_id: (decision, snapshot)
        for run_id, decision, snapshot in await session.execute(
            select(
                ReadinessReport.check_run_id,
                ReadinessReport.decision,
                ReadinessReport.decision_panel_snapshot,
            ).where(ReadinessReport.check_run_id.in_(run_ids))
        )
    }
    bases: dict[int, PanelBasis] = {}
    for run_id in run_ids:
        decision, snapshot = recorded.get(run_id, (None, None))
        if decision is not None and snapshot is not None:
            bases[run_id] = basis_from_snapshot(snapshot)
            continue
        if decision is not None:
            # Decided without a snapshot: the sheets play no part in its points.
            bases[run_id] = PanelBasis(
                assigned=assigned.get(run_id, 0),
                submitted=len(sheets[run_id]),
                legacy_recorded=True,
            )
            continue
        bases[run_id] = PanelBasis(
            assigned=assigned.get(run_id, 0),
            submitted=len(sheets[run_id]),
            totals=totals[run_id],
        )
    return bases


def basis_from_snapshot(snapshot: dict) -> PanelBasis:
    rubrics = snapshot.get("rubrics", {})
    return PanelBasis(
        assigned=int(snapshot.get("assigned", 0)),
        submitted=int(snapshot.get("submitted", 0)),
        totals={
            int(rubric_id): [Fraction(total) for total in item["totals"]]
            for rubric_id, item in rubrics.items()
        },
        max_points={
            int(rubric_id): Decimal(item["max_points"]) for rubric_id, item in rubrics.items()
        },
        pass_marks={
            int(rubric_id): Decimal(item["pass_mark"])
            for rubric_id, item in rubrics.items()
            if item.get("pass_mark") is not None
        },
        submitted_by=list(snapshot.get("submitted_by", [])),
        drafts=int(snapshot.get("drafts", 0)),
        from_snapshot=True,
    )


def panel_pass_state(snapshot: dict) -> str:
    """Where the panel's mean stands against the pass mark over every rubric
    with a scale and at least one submitted sheet: "met" when it reaches it on
    all of them, "below" when it misses it on any, "waiting" when no rubric has
    a mean yet."""
    states = []
    for item in snapshot.get("rubrics", {}).values():
        totals = [Fraction(total) for total in item.get("totals", [])]
        possible = Fraction(str(item.get("max_points", 0)))
        if not totals or possible <= 0 or item.get("pass_mark") is None:
            continue
        mean = sum(totals, Fraction(0)) / len(totals)
        states.append(mean * 100 >= Fraction(str(item["pass_mark"])) * possible)
    if not states:
        return "waiting"
    return "met" if all(states) else "below"


async def snapshot_for_run(
    session: AsyncSession, check_run: CheckRun, submitted_by: list[str], drafts: int = 0
) -> dict:
    """The panel's points on every rubric of the check as they are right now,
    in the form stored with a recorded result: per rubric the mean, the points
    on offer, the sheets counted and each sheet's total (kept as exact
    fractions), and the names of the people who had submitted."""
    basis = (await panel_basis_for_runs(session, [check_run.id]))[check_run.id]
    rubrics: dict[str, dict] = {}
    recorded_marks = dict(
        (
            await session.execute(
                select(CheckRunRubric.rubric_id, CheckRunRubric.pass_mark).where(
                    CheckRunRubric.check_run_id == check_run.id
                )
            )
        ).all()
    )
    settings = get_settings()
    for rubric in await applied_rubrics(session, check_run, with_criteria=True):
        mark = recorded_marks.get(rubric.id)
        if mark is None:
            mark = effective_pass_mark(rubric, settings)
        totals = basis.totals.get(rubric.id, [])
        mean = sum(totals, Fraction(0)) / len(totals) if totals else None
        rubrics[str(rubric.id)] = {
            "points": str(mean) if mean is not None else None,
            "max_points": str(sheet_max_points(rubric)),
            "pass_mark": str(mark),
            "sheets": len(totals),
            "totals": [str(total) for total in totals],
        }
    return {
        "assigned": basis.assigned,
        "submitted": basis.submitted,
        "submitted_by": submitted_by,
        "drafts": drafts,
        "rubrics": rubrics,
    }


async def run_has_chair(session: AsyncSession, check_run_id: int) -> bool:
    """Whether the check's group (the instructor's own) has a panel chair."""
    found = await session.scalar(
        select(PanelAssignment.id)
        .join(Group, Group.id == PanelAssignment.group_id)
        .join(
            Manuscript,
            (Manuscript.group_id == Group.id) & (Manuscript.instructor_id == Group.instructor_id),
        )
        .join(CheckRun, CheckRun.manuscript_id == Manuscript.id)
        .join(Instructor, Instructor.id == PanelAssignment.panelist_id)
        .where(
            CheckRun.id == check_run_id,
            PanelAssignment.is_chair.is_(True),
            Instructor.deactivated_at.is_(None),
        )
    )
    return found is not None
