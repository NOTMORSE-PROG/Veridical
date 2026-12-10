"""Rubric pass marks across manuscripts, for the Overview (D-038, V-110).

For each of the instructor's active rubrics: of the manuscripts whose latest
finished check applied it, how many met its pass mark, how many did not,
and how many have no stated result yet. It reads the same latest finished
check per manuscript as the readiness counts, and decides each check with
the same rules as that check's own report section
(`app/report/rubric_sections.py`), so the Overview and the report never
disagree about one manuscript.

The official points are the mean of the panel's submitted score sheets
(D-043, `app/panel/basis.py`). A check with no submitted sheet yet is "waiting
for the panel" (`not_stated`), never "met": the system's own suggested points
state no result.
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
from app.models.run import CheckResult, CheckRun, CheckRunRubric
from app.panel.basis import PanelBasis, panel_basis_for_runs, rubric_panel_points
from app.pipeline.applied_rubrics import effective_pass_mark, paper_criteria
from app.report.rating import compute_levelled_rating
from app.report.rubric_sections import reaches_pass_mark

PassState = Literal["met", "not_met", "not_stated", "no_points_scale"]


def pass_state(
    rubric: Rubric,
    panel: PanelBasis,
    pass_mark: Decimal,
    results_by_criterion_id: dict[int, Any] | None = None,
) -> PassState:
    """One check's result on one rubric, as its report section states it:
    the panel's mean points against the pass mark, or waiting for the panel.
    A check an instructor decided before panels (`legacy_recorded`) keeps the
    result of that recorded decision."""
    if panel.legacy_recorded:
        paper = paper_criteria(rubric)
        results = results_by_criterion_id or {}
        if compute_levelled_rating(paper, results) is None:
            return "no_points_scale"
        reached = reaches_pass_mark(paper, results, pass_mark)
        if reached is None:
            return "not_stated"
        return "met" if reached else "not_met"
    points = rubric_panel_points(rubric, panel, pass_mark)
    if not points.has_scale:
        return "no_points_scale"
    return {"met": "met", "below": "not_met", "waiting": "not_stated"}[points.state]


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
            select(CheckRun.id, CheckRun.rubric_id).join(
                latest_runs, latest_runs.c.run_id == CheckRun.id
            )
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
    panels = await panel_basis_for_runs(session, counted_runs)
    legacy_runs = [run_id for run_id in counted_runs if panels[run_id].legacy_recorded]
    results: dict[int, dict[int, Any]] = defaultdict(dict)
    if legacy_runs:
        for result in await session.scalars(
            select(CheckResult).where(
                CheckResult.check_run_id.in_(legacy_runs), CheckResult.criterion_id.is_not(None)
            )
        ):
            results[result.check_run_id][result.criterion_id] = result

    tallies: dict[Any, dict[PassState, int]] = {
        family: dict.fromkeys(("met", "not_met", "not_stated", "no_points_scale"), 0)
        for family in families
    }
    for run_id, ids in applied.items():
        for rubric_id, recorded_mark in ids.items():
            rubric = rubrics.get(rubric_id)
            if rubric is None:
                continue
            mark = recorded_mark
            if mark is None:
                mark = effective_pass_mark(rubric, settings)
            state = pass_state(rubric, panels[run_id], Decimal(str(mark)), results[run_id])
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
                waiting_for_panel=tallies[family]["not_stated"],
                no_points_scale=tallies[family]["no_points_scale"],
            )
            for family, rubric in families.items()
        ],
    )
