"""Which rubrics a check applies, and in what order (V-099, D-040).

One place answers this so the pipeline, the report and the review actions
never disagree. A check saved without rows in `check_run_rubric` (older
code paths and fixtures create only `CheckRun.rubric_id`) applies its
primary rubric alone.
"""

from collections.abc import Sequence
from typing import Any

from sqlalchemy import ColumnElement, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.enums import CriterionScope
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckRun, CheckRunRubric


async def applied_rubric_ids(session: AsyncSession, check_run: CheckRun) -> list[int]:
    """Rubric ids in the order the instructor chose them, primary first."""
    ids = list(
        await session.scalars(
            select(CheckRunRubric.rubric_id)
            .where(CheckRunRubric.check_run_id == check_run.id)
            .order_by(CheckRunRubric.position, CheckRunRubric.id)
        )
    )
    return ids or [check_run.rubric_id]


async def applied_rubrics(
    session: AsyncSession, check_run: CheckRun, *, with_criteria: bool = False
) -> list[Rubric]:
    ids = await applied_rubric_ids(session, check_run)
    query = select(Rubric).where(Rubric.id.in_(ids))
    if with_criteria:
        query = query.options(selectinload(Rubric.criteria))
    by_id = {rubric.id: rubric for rubric in await session.scalars(query)}
    return [by_id[rubric_id] for rubric_id in ids if rubric_id in by_id]


async def applied_rubrics_by_run(
    session: AsyncSession, check_runs: Sequence[CheckRun]
) -> dict[int, list[Rubric]]:
    """`applied_rubrics` for many checks in two queries, for list views."""
    run_ids = [check_run.id for check_run in check_runs]
    ids_by_run: dict[int, list[int]] = {}
    if run_ids:
        rows = await session.execute(
            select(CheckRunRubric.check_run_id, CheckRunRubric.rubric_id)
            .where(CheckRunRubric.check_run_id.in_(run_ids))
            .order_by(CheckRunRubric.check_run_id, CheckRunRubric.position, CheckRunRubric.id)
        )
        for run_id, rubric_id in rows:
            ids_by_run.setdefault(run_id, []).append(rubric_id)
    for check_run in check_runs:
        ids_by_run.setdefault(check_run.id, [check_run.rubric_id])
    wanted = {rubric_id for ids in ids_by_run.values() for rubric_id in ids}
    by_id: dict[int, Rubric] = {}
    if wanted:
        by_id = {
            rubric.id: rubric
            for rubric in await session.scalars(select(Rubric).where(Rubric.id.in_(wanted)))
        }
    return {
        run_id: [by_id[rubric_id] for rubric_id in ids if rubric_id in by_id]
        for run_id, ids in ids_by_run.items()
    }


def criterion_belongs_to_run() -> ColumnElement[bool]:
    """SQL condition for a query that already selects from `Criterion` and
    `CheckRun`: the criterion's rubric is one this check applies."""
    return or_(
        Criterion.rubric_id == CheckRun.rubric_id,
        exists().where(
            CheckRunRubric.check_run_id == CheckRun.id,
            CheckRunRubric.rubric_id == Criterion.rubric_id,
        ),
    )


def is_presentation(criterion: Any) -> bool:
    """A presentation criterion is graded by people at the defense. The
    system reads only the paper, so it never grades one."""
    return getattr(criterion, "scope", CriterionScope.paper) == CriterionScope.presentation


def paper_criteria(rubric: Rubric) -> list[Criterion]:
    return [criterion for criterion in rubric.criteria if not is_presentation(criterion)]
