"""Overview figures added after V9: the program filter on GET /stats, the
weekly count of finished checks, and rubric pass marks across manuscripts
(D-038: only points a person stands behind state met or not met)."""

import os
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select, text

from app.config import get_settings
from app.dashboard.rubric_pass import get_rubric_pass_overview
from app.dashboard.service import get_dashboard_stats, weekly_finished_checks
from app.groups.service import UNSET_PROGRAM_FILTER
from app.models.enums import (
    CheckKind,
    CheckRunStatus,
    IngestStatus,
    ManuscriptOrigin,
    ReadinessStatus,
    ReportDecision,
    ResultOutcome,
    RubricKind,
)
from app.models.group import Group, Program
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckResult, CheckRun, CheckRunRubric, ReadinessReport

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = "veridical_overviewgapstest"

LEVELS = [
    {"level": 1, "name": "Beginning", "descriptor": "Little of it", "points": 1},
    {"level": 2, "name": "Developing", "descriptor": "Some of it", "points": 2},
    {"level": 3, "name": "Proficient", "descriptor": "Most of it", "points": 3},
    {"level": 4, "name": "Exemplary", "descriptor": "All of it", "points": 4},
]


@pytest.fixture(scope="module")
def scratch_url():
    import asyncio

    from alembic import command
    from tests.test_schema import _admin_execute, _alembic_config, _swap_db

    base = os.environ["DATABASE_URL"]
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}"'))
    asyncio.run(_admin_execute(base, f'CREATE DATABASE "{SCRATCH_DB}"'))
    url = _swap_db(base, SCRATCH_DB)
    command.upgrade(_alembic_config(url), "head")
    yield url
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}" WITH (FORCE)'))


@pytest.fixture()
async def session_factory(scratch_url):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url

    engine = create_async_engine(sqlalchemy_url(scratch_url))
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


@pytest.fixture(autouse=True)
async def _clean_tables(session_factory):
    async with session_factory() as session:
        await session.execute(
            text(
                "TRUNCATE readiness_report, check_result, check_run_rubric, check_run, criterion, "
                "rubric, manuscript_group, manuscript, instructor RESTART IDENTITY CASCADE"
            )
        )
        await session.commit()
    yield


async def _program(session, name):
    program = await session.scalar(select(Program).where(Program.name == name))
    if program is None:
        program = Program(name=name)
        session.add(program)
        await session.flush()
    return program


async def _manuscript(session, owner, label, program=None):
    group = Group(
        instructor_id=owner.id,
        name=label,
        name_normalized=label.lower(),
        program_id=(await _program(session, program)).id if program else None,
    )
    session.add(group)
    await session.flush()
    manuscript = Manuscript(
        instructor_id=owner.id,
        group_id=group.id,
        group_label=label,
        file_ref=f"{label}.pdf",
        origin=ManuscriptOrigin.check_upload,
    )
    session.add(manuscript)
    await session.flush()
    return manuscript


async def _rubric(session, owner, title, *, levelled=True, pass_mark=None, active=True):
    rubric = Rubric(
        instructor_id=owner.id,
        title=title,
        source_file="r.pdf",
        is_active=active,
        kind=RubricKind.general,
        pass_mark=pass_mark,
    )
    session.add(rubric)
    await session.flush()
    criteria = [
        Criterion(
            rubric_id=rubric.id,
            type="semantic",
            text=f"{title} criterion {i}",
            weight=Decimal("10"),
            position=i,
            levels=LEVELS if levelled else None,
        )
        for i in range(2)
    ]
    session.add_all(criteria)
    await session.flush()
    return rubric, criteria


async def _check(
    session,
    manuscript,
    rubrics,
    points_by_rubric,
    *,
    confirmed=False,
    decision=None,
    finished_at=None,
):
    """A finished check applying `rubrics`, each criterion given the level
    worth the listed points. `confirmed` marks every level as set by the
    instructor; otherwise each level is the system's suggestion."""
    primary = rubrics[0][0]
    run = CheckRun(
        manuscript_id=manuscript.id,
        rubric_id=primary.id,
        status=CheckRunStatus.done,
        finished_at=finished_at or datetime.now(UTC),
    )
    session.add(run)
    await session.flush()
    for position, (rubric, criteria) in enumerate(rubrics):
        session.add(
            CheckRunRubric(
                check_run_id=run.id,
                rubric_id=rubric.id,
                position=position,
                pass_mark=Decimal("75"),
                counts_toward_readiness=True,
            )
        )
        for criterion, points in zip(criteria, points_by_rubric[position], strict=True):
            detail = {}
            if criterion.levels:
                detail["level"] = {"points": points, "max_points": 4, "name": "x", "ordinal": 1}
            if confirmed:
                detail["resolution"] = "mark_level"
            session.add(
                CheckResult(
                    check_run_id=run.id,
                    criterion_id=criterion.id,
                    kind=CheckKind.semantic,
                    outcome=ResultOutcome.passed,
                    detail=detail,
                )
            )
    session.add(
        ReadinessReport(check_run_id=run.id, status=ReadinessStatus.ready, decision=decision)
    )
    await session.flush()
    return run


async def test_stats_program_filter_narrows_every_count(session_factory):
    async with session_factory() as session:
        owner = Instructor(email="prog@demo.local", display_name="Prog")
        session.add(owner)
        await session.flush()
        format_rubric = await _rubric(session, owner, "Format")
        for label, program in [("A", "BSIT"), ("B", "BSIT"), ("C", "BSCS"), ("D", None)]:
            manuscript = await _manuscript(session, owner, label, program)
            await _check(session, manuscript, [format_rubric], [[4, 4]])
        not_checked = await _manuscript(session, owner, "E", "BSIT")
        not_checked.ingest_status = IngestStatus.done
        await session.commit()

        everything = await get_dashboard_stats(session, owner.id)
        assert everything.manuscripts_checked == 4 and everything.program is None
        it = await get_dashboard_stats(session, owner.id, program="BSIT")
        assert it.manuscripts_checked == 2 and it.ready_count == 2
        assert it.not_checked_count == 1 and it.program == "BSIT"
        cs = await get_dashboard_stats(session, owner.id, program="BSCS")
        assert cs.manuscripts_checked == 1 and cs.not_checked_count == 0
        unset = await get_dashboard_stats(session, owner.id, program=UNSET_PROGRAM_FILTER)
        assert unset.manuscripts_checked == 1
        nobody = await get_dashboard_stats(session, owner.id, program="BSEMC")
        assert nobody.manuscripts_checked == 0
        assert sum(week.finished_checks for week in nobody.weekly_finished_checks) == 0
        assert sum(week.finished_checks for week in it.weekly_finished_checks) == 2


async def test_weekly_series_lists_every_week_oldest_first(session_factory):
    settings = get_settings().model_copy(
        update={"overview_activity_weeks": 4, "overview_activity_timezone": "Asia/Manila"}
    )
    today = date(2026, 11, 26)  # a Thursday; that week starts Monday 23 November
    async with session_factory() as session:
        owner = Instructor(email="weekly@demo.local", display_name="Weekly")
        other = Instructor(email="other@demo.local", display_name="Other")
        session.add_all([owner, other])
        await session.flush()
        rubric = await _rubric(session, owner, "Format")
        their_rubric = await _rubric(session, other, "Theirs")
        manuscript = await _manuscript(session, owner, "Team")
        theirs = await _manuscript(session, other, "Their team")
        # Sunday 22 November 23:30 in Manila is still the week of 16 November.
        manila_sunday_late = datetime(2026, 11, 22, 15, 30, tzinfo=UTC)
        for finished in [
            datetime(2026, 11, 24, 2, 0, tzinfo=UTC),
            datetime(2026, 11, 25, 2, 0, tzinfo=UTC),
            manila_sunday_late,
            datetime(2026, 11, 3, 2, 0, tzinfo=UTC),
            # Older than the four weeks shown.
            datetime(2026, 10, 20, 2, 0, tzinfo=UTC),
        ]:
            await _check(session, manuscript, [rubric], [[4, 4]], finished_at=finished)
        await _check(session, theirs, [their_rubric], [[4, 4]], finished_at=manila_sunday_late)
        running = CheckRun(
            manuscript_id=manuscript.id, rubric_id=rubric[0].id, status=CheckRunStatus.semantic
        )
        session.add(running)
        await session.commit()

        weeks = await weekly_finished_checks(session, owner.id, settings, today=today)
        assert [(w.week_start, w.finished_checks) for w in weeks] == [
            (date(2026, 11, 2), 1),
            (date(2026, 11, 9), 0),
            (date(2026, 11, 16), 1),
            (date(2026, 11, 23), 2),
        ]
        assert weeks[-1].week_start == today - timedelta(days=3)


async def test_rubric_pass_counts_state_only_recorded_points(session_factory):
    async with session_factory() as session:
        owner = Instructor(email="pass@demo.local", display_name="Pass")
        other = Instructor(email="otherpass@demo.local", display_name="Other")
        session.add_all([owner, other])
        await session.flush()
        general = await _rubric(session, owner, "Capstone rubric", pass_mark=Decimal("70"))
        outcomes = await _rubric(session, owner, "Outcomes rubric")
        no_scale = await _rubric(session, owner, "Checklist", levelled=False)
        await _rubric(session, owner, "Never used")
        retired = await _rubric(session, owner, "Retired", active=False)
        await _rubric(session, other, "Their rubric")

        # 8 of 8 points, confirmed by the instructor: met (75 needed).
        met = await _manuscript(session, owner, "Met", "BSIT")
        await _check(session, met, [general, outcomes], [[4, 4], [4, 4]], confirmed=True)
        # 5 of 8 is 62.5, below the recorded 75: not met, confirmed.
        below = await _manuscript(session, owner, "Below", "BSIT")
        await _check(session, below, [general], [[3, 2]], confirmed=True)
        # High points, but only the system's suggestion: not stated yet.
        suggested = await _manuscript(session, owner, "Suggested", "BSCS")
        await _check(session, suggested, [general, no_scale], [[4, 4], [0, 0]])
        # A recorded final decision makes the levels a person's grade.
        decided = await _manuscript(session, owner, "Decided", None)
        await _check(session, decided, [outcomes], [[1, 1]], decision=ReportDecision.returned)
        # An older check of a manuscript is replaced by its latest one.
        replaced = await _manuscript(session, owner, "Replaced", "BSIT")
        await _check(session, replaced, [general], [[4, 4]], confirmed=True)
        await _check(session, replaced, [retired], [[4, 4]], confirmed=True)
        await session.commit()

        overview = await get_rubric_pass_overview(session, owner.id)
        by_title = {row.title: row for row in overview.rubrics}
        assert list(by_title) == ["Capstone rubric", "Checklist", "Never used", "Outcomes rubric"]
        capstone = by_title["Capstone rubric"]
        # Replaced's latest check applied only the retired rubric, so it drops out.
        # Official points are the panel's mean of submitted sheets; no panel
        # sheet exists here, so every check is waiting for the panel.
        assert (capstone.checks, capstone.met, capstone.not_met, capstone.not_stated) == (
            3,
            0,
            0,
            3,
        )
        assert capstone.pass_mark == 70.0
        assert by_title["Checklist"].no_points_scale == 1 and by_title["Checklist"].checks == 1
        assert by_title["Never used"].checks == 0
        # "Decided" was returned by the instructor before panels, with no sheet
        # submitted, so it keeps reading as that recorded result (1 of 1 points
        # is below the pass mark).
        assert (by_title["Outcomes rubric"].met, by_title["Outcomes rubric"].not_met) == (0, 1)
        assert (
            by_title["Outcomes rubric"].pass_mark == get_settings().scoring_rubric_pass_mark_default
        )

        bsit = await get_rubric_pass_overview(session, owner.id, "BSIT")
        assert {row.title: row.not_stated for row in bsit.rubrics}["Capstone rubric"] == 2
        assert {row.title: row.checks for row in bsit.rubrics}["Outcomes rubric"] == 1
        nothing = await get_rubric_pass_overview(session, other.id, "BSIT")
        assert [row.checks for row in nothing.rubrics] == [0]


async def test_panel_overview_takes_the_same_program_filter(session_factory):
    from app.panel.assignment import panel_overview

    async with session_factory() as session:
        owner = Instructor(email="panelprog@demo.local", display_name="Panel prog")
        session.add(owner)
        await session.flush()
        for label, program in [("A", "BSIT"), ("B", "BSCS"), ("C", None)]:
            await _manuscript(session, owner, label, program)
        await session.commit()

        async def names(program):
            page = await panel_overview(session, owner.id, page=1, page_size=10, program=program)
            return [item.group_name for item in page.items], page.total

        assert await names(None) == (["A", "B", "C"], 3)
        assert await names("BSIT") == (["A"], 1)
        assert await names(UNSET_PROGRAM_FILTER) == (["C"], 1)
