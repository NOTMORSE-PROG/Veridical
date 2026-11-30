"""Rubric pass marks across manuscripts, for the Overview (D-038, V-110).

For each of the instructor's active rubrics: of the manuscripts whose latest
finished check applied it, how many met its pass mark, how many did not,
and how many have no stated result yet. It reads the same latest finished
check per manuscript as the readiness counts, and decides each check with
the same rules as that check's own report section
(`app/report/rubric_sections.py`), so the Overview and the report never
disagree about one manuscript.

Only points a person stands behind state a result. Points that are still
the system's suggestion are "not stated yet", never "met".
"""

from collections import defaultdict
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import Settings, get_settings
from app.dashboard.schemas import RubricPassCounts, RubricPassOverview
from app.dashboard.service import program_condition
from app.models.enums import CheckRunStatus
from app.models.manuscript import Manuscript
from app.models.rubric import Rubric
from app.models.run import CheckResult, CheckRun, CheckRunRubric, ReadinessReport
from app.pipeline.applied_rubrics import effective_pass_mark, paper_criteria
from app.report.rating import compute_levelled_rating
from app.report.rubric_sections import rating_basis, reaches_pass_mark

PassState = Literal["met", "not_met", "not_stated", "no_points_scale"]


def pass_state(
    rubric: Rubric,
    results_by_criterion_id: dict[int, Any],
    pass_mark: Decimal,
    *,
    decision_recorded: bool,
) -> PassState:
    """One check's result on one rubric, as its report section states it."""
    paper = paper_criteria(rubric)
    if compute_levelled_rating(paper, results_by_criterion_id) is None:
        return "no_points_scale"
    basis = rating_basis(paper, results_by_criterion_id, decision_recorded=decision_recorded)
    reached = reaches_pass_mark(paper, results_by_criterion_id, pass_mark)
    if basis != "recorded" or reached is None:
        return "not_stated"
    return "met" if reached else "not_met"


async def get_rubric_pass_overview(
    session: AsyncSession,
    instructor_id: int,
    program: str | None = None,
    settings: Settings | None = None,
) -> RubricPassOverview:
    settings = settings or get_settings()
    active = list(
        await session.scalars(
            select(Rubric)
            .where(Rubric.instructor_id == instructor_id, Rubric.is_active.is_(True))
            .order_by(Rubric.title, Rubric.id)
        )
    )
    # One active version per family is the rule; the newest wins if not.
    families: dict[Any, Rubric] = {}
    for rubric in active:
        current = families.get(rubric.rubric_family_id)
        if current is None or rubric.version > current.version:
            families[rubric.rubric_family_id] = rubric
    if not families:
        return RubricPassOverview(program=program, rubrics=[])

    latest_runs = (
        select(func.max(CheckRun.id).label("run_id"))
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .where(
            Manuscript.instructor_id == instructor_id,
            CheckRun.status == CheckRunStatus.done,
            program_condition(program),
        )
        .group_by(CheckRun.manuscript_id)
    ).subquery("latest_runs")
    runs = (
        await session.execute(
            select(CheckRun.id, CheckRun.rubric_id, ReadinessReport.decision)
            .join(latest_runs, latest_runs.c.run_id == CheckRun.id)
            .outerjoin(ReadinessReport, ReadinessReport.check_run_id == CheckRun.id)
        )
    ).all()
    run_ids = [run.id for run in runs]
    applied: dict[int, dict[int, Decimal | None]] = {run.id: {} for run in runs}
    if run_ids:
        for run_id, rubric_id, pass_mark in await session.execute(
            select(
                CheckRunRubric.check_run_id, CheckRunRubric.rubric_id, CheckRunRubric.pass_mark
            ).where(CheckRunRubric.check_run_id.in_(run_ids))
        ):
            applied[run_id][rubric_id] = pass_mark
    for run in runs:
        # A check saved before check_run_rubric existed applied its primary rubric alone.
        if not applied[run.id]:
            applied[run.id][run.rubric_id] = None

    wanted_ids = {rubric_id for ids in applied.values() for rubric_id in ids}
    rubrics: dict[int, Rubric] = {}
    if wanted_ids:
        rubrics = {
            rubric.id: rubric
            for rubric in await session.scalars(
                select(Rubric)
                .where(
                    Rubric.id.in_(wanted_ids),
                    Rubric.instructor_id == instructor_id,
                    Rubric.rubric_family_id.in_(list(families)),
                )
                .options(selectinload(Rubric.criteria))
            )
        }
    counted_runs = [run_id for run_id, ids in applied.items() if any(i in rubrics for i in ids)]
    results: dict[int, dict[int, Any]] = defaultdict(dict)
    if counted_runs:
        for result in await session.scalars(
            select(CheckResult).where(
                CheckResult.check_run_id.in_(counted_runs), CheckResult.criterion_id.is_not(None)
            )
        ):
            results[result.check_run_id][result.criterion_id] = result

    tallies: dict[Any, dict[PassState, int]] = {
        family: dict.fromkeys(("met", "not_met", "not_stated", "no_points_scale"), 0)
        for family in families
    }
    decided = {run.id: run.decision is not None for run in runs}
    for run_id, ids in applied.items():
        for rubric_id, recorded_mark in ids.items():
            rubric = rubrics.get(rubric_id)
            if rubric is None:
                continue
            mark = recorded_mark
            if mark is None:
                mark = effective_pass_mark(rubric, settings)
            state = pass_state(
                rubric, results[run_id], Decimal(str(mark)), decision_recorded=decided[run_id]
            )
            tallies[rubric.rubric_family_id][state] += 1

    return RubricPassOverview(
        program=program,
        rubrics=[
            RubricPassCounts(
                rubric_family_id=str(family),
                title=rubric.title,
                kind=rubric.kind.value,
                pass_mark=float(effective_pass_mark(rubric, settings)),
                checks=sum(tallies[family].values()),
                met=tallies[family]["met"],
                not_met=tallies[family]["not_met"],
                not_stated=tallies[family]["not_stated"],
                no_points_scale=tallies[family]["no_points_scale"],
            )
            for family, rubric in families.items()
        ],
    )
