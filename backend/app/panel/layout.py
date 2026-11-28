"""Which rows a check's score sheets have, in which sections (V-103).

One section per rubric the check applied, in the order it applied them, and
one row per criterion whose levels can be read, paper and presentation
alike. A pass/fail criterion has no points to give, so it is not on the
sheet; neither is a criterion whose saved scale cannot be read.
"""

from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckResult, CheckRun
from app.pipeline.applied_rubrics import applied_rubrics, effective_pass_mark, recorded_pass_marks
from app.report.judgments import criterion_scale
from app.report.schemas import RubricLevelOut


@dataclass(frozen=True)
class SheetRow:
    position: int
    criterion: Criterion
    scale: list[RubricLevelOut]
    max_points: Decimal


@dataclass(frozen=True)
class SheetPart:
    position: int
    rubric: Rubric
    pass_mark: Decimal
    rows: list[SheetRow]

    @property
    def max_points(self) -> Decimal:
        return sum((row.max_points for row in self.rows), Decimal(0))


async def sheet_layout(
    session: AsyncSession, check_run: CheckRun, settings: Settings
) -> list[SheetPart]:
    rubrics = await applied_rubrics(session, check_run, with_criteria=True)
    pass_marks = await recorded_pass_marks(session, check_run)
    parts = []
    for position, rubric in enumerate(rubrics):
        rows = []
        for criterion in rubric.criteria:
            scale = criterion_scale(criterion)
            if scale is None:
                continue
            top = max(Decimal(str(level.points)) for level in scale)
            rows.append(SheetRow(position, criterion, scale, top))
        pass_mark = pass_marks.get(rubric.id)
        if pass_mark is None:
            pass_mark = effective_pass_mark(rubric, settings)
        parts.append(SheetPart(position, rubric, Decimal(str(pass_mark)), rows))
    return parts


async def stored_results(session: AsyncSession, check_run_id: int) -> dict[int, CheckResult]:
    """The check's stored result for each criterion it graded."""
    rows = await session.scalars(
        select(CheckResult).where(
            CheckResult.check_run_id == check_run_id, CheckResult.criterion_id.is_not(None)
        )
    )
    return {result.criterion_id: result for result in rows}
