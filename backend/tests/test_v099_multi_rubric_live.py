"""V-099 live-DB tests: one check applying several rubrics. Starting the
check (validation, the older single-rubric call, asking twice), the pipeline
(every rubric graded, presentation criteria never sent to the model, cached
grading re-used), the report sections, the public share payload, the PDF
export, and the rubric fields that drive them. Own scratch DB, same
convention as the other live tests.
"""

import os
import time
from decimal import Decimal

import pytest
from sqlalchemy import func, select, text

from app.config import get_settings
from app.errors import ConflictError, NotFoundError, RubricLockedError, RubricSelectionError
from app.llm.client import GeminiLLMClient
from app.llm.fake import FakeLLMClient
from app.llm.pool import ModelSpec
from app.llm.queue import LLMQueue
from app.models.audit import AuditLog
from app.models.enums import (
    CheckKind,
    CheckRunStatus,
    CriterionScope,
    CriterionType,
    IngestStatus,
    ResultOutcome,
    RubricKind,
)
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckResult, CheckRun, CheckRunRubric
from app.pipeline.machine import run_check_run
from app.pipeline.service import create_check_run, estimate_rerun_calls
from app.report.export import build_report_pdf
from app.report.service import aggregate_and_score, get_report, get_report_export_data
from app.rubric.schemas import CriterionIn, UpdateCriteriaRequest
from app.rubric.service import get_rubric, update_criteria
from app.share.service import create_share_link, get_shared_report
from tests.test_ingest_pdf import PdfBuilder

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = "veridical_v099test"

SCALE = [
    {"level": 1, "name": "Beginner", "descriptor": "no clear structure", "points": 1},
    {"level": 2, "name": "Acceptable", "descriptor": "states the topic", "points": 2},
    {"level": 3, "name": "Proficient", "descriptor": "states and previews", "points": 3},
    {"level": 4, "name": "Exemplary", "descriptor": "engaging and complete", "points": 4},
]

PRESENTATION_TEXT = "Answers the panel's questions with confidence at the oral defense"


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
def session_factory(scratch_url):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url

    engine = create_async_engine(sqlalchemy_url(scratch_url))
    yield async_sessionmaker(engine, expire_on_commit=False)


@pytest.fixture(autouse=True)
async def _clean_tables(session_factory):
    async with session_factory() as session:
        await session.execute(
            text(
                "TRUNCATE share_link, llm_quota_counter, llm_response_cache, audit_log, "
                "readiness_report, check_result, check_run_rubric, check_run, criterion, "
                "rubric, citation, manuscript, instructor RESTART IDENTITY CASCADE"
            )
        )
        await session.commit()
    yield


async def _instructor(session) -> Instructor:
    instructor = Instructor(email=f"v099-{time.time_ns()}@test.local", display_name="V099 Test")
    session.add(instructor)
    await session.commit()
    return instructor


async def _manuscript(session, instructor: Instructor) -> Manuscript:
    manuscript = Manuscript(
        instructor_id=instructor.id,
        group_label="Group A",
        file_ref="x.pdf",
        ingest_status=IngestStatus.done,
    )
    session.add(manuscript)
    await session.commit()
    return manuscript


async def _rubric(session, instructor: Instructor, title: str, criteria: list[dict], **fields):
    """`criteria` are keyword dicts for `Criterion`; position follows order."""
    rubric = Rubric(
        instructor_id=instructor.id,
        title=title,
        source_file="r.pdf",
        is_active=fields.pop("is_active", True),
        **fields,
    )
    session.add(rubric)
    await session.commit()
    rows = [
        Criterion(
            rubric_id=rubric.id,
            type=spec.get("type", CriterionType.semantic),
            text=spec["text"],
            evidence=None,
            weight=Decimal(str(spec.get("weight", 1))),
            position=position,
            levels=spec.get("levels"),
            **({"scope": spec["scope"]} if "scope" in spec else {}),
        )
        for position, spec in enumerate(criteria)
    ]
    session.add_all(rows)
    await session.commit()
    for row in rows:
        await session.refresh(row)
    await session.refresh(rubric)
    return rubric, rows


async def _join_rows(session, check_run_id: int) -> list[tuple[int, int]]:
    rows = await session.execute(
        select(CheckRunRubric.rubric_id, CheckRunRubric.position)
        .where(CheckRunRubric.check_run_id == check_run_id)
        .order_by(CheckRunRubric.position)
    )
    return [tuple(row) for row in rows]


# --- starting a check --------------------------------------------------------


async def test_rubric_ids_start_one_check_that_lists_each_rubric_in_the_order_given(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        first, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        second, _ = await _rubric(session, instructor, "Outcomes", [{"text": "b"}])

        run = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[second.id, first.id]
        )

        assert run.rubric_id == second.id
        assert await _join_rows(session, run.id) == [(second.id, 0), (first.id, 1)]


async def test_the_older_single_rubric_id_call_starts_a_one_rubric_check(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])

        run = await create_check_run(session, instructor.id, manuscript.id, rubric.id)

        assert run.rubric_id == rubric.id
        assert await _join_rows(session, run.id) == [(rubric.id, 0)]


async def test_the_same_rubric_listed_twice_is_refused_with_a_typed_error(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])

        with pytest.raises(RubricSelectionError) as refused:
            await create_check_run(
                session, instructor.id, manuscript.id, rubric_ids=[rubric.id, rubric.id]
            )

        assert refused.value.code == "invalid_rubric_selection"
        assert refused.value.details == {"reason": "duplicate_rubric", "rubric_ids": [rubric.id]}
        assert await session.scalar(select(func.count()).select_from(CheckRun)) == 0


async def test_more_rubrics_than_the_configured_limit_is_refused(session_factory, monkeypatch):
    monkeypatch.setenv("CHECK_RUN_MAX_RUBRICS", "1")
    get_settings.cache_clear()
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        first, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        second, _ = await _rubric(session, instructor, "Outcomes", [{"text": "b"}])

        with pytest.raises(RubricSelectionError) as refused:
            await create_check_run(
                session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
            )

        assert refused.value.details["reason"] == "too_many_rubrics"


async def test_an_inactive_rubric_among_several_refuses_the_whole_check(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        active, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        draft, _ = await _rubric(session, instructor, "Draft", [{"text": "b"}], is_active=False)

        with pytest.raises(ConflictError):
            await create_check_run(
                session, instructor.id, manuscript.id, rubric_ids=[active.id, draft.id]
            )
        await session.rollback()

        assert await session.scalar(select(func.count()).select_from(CheckRun)) == 0
        assert await session.scalar(select(func.count()).select_from(CheckRunRubric)) == 0


async def test_another_instructors_rubric_among_several_reads_as_not_found(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        stranger = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        own, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        foreign, _ = await _rubric(session, stranger, "Theirs", [{"text": "b"}])

        with pytest.raises(NotFoundError):
            await create_check_run(
                session, instructor.id, manuscript.id, rubric_ids=[own.id, foreign.id]
            )
        await session.rollback()

        assert await session.scalar(select(func.count()).select_from(CheckRun)) == 0


async def test_asking_again_for_the_same_rubric_set_returns_the_check_already_running(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        first, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        second, _ = await _rubric(session, instructor, "Outcomes", [{"text": "b"}])

        started = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
        )
        again = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[second.id, first.id]
        )

        assert again.id == started.id
        assert await session.scalar(select(func.count()).select_from(CheckRun)) == 1


async def test_a_different_rubric_set_on_the_same_manuscript_starts_a_new_check(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        first, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        second, _ = await _rubric(session, instructor, "Outcomes", [{"text": "b"}])

        one = await create_check_run(session, instructor.id, manuscript.id, rubric_ids=[first.id])
        both = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
        )

        assert both.id != one.id


# --- the pipeline ------------------------------------------------------------


def _manuscript_pdf(tmp_path):
    b = PdfBuilder()
    b.new_page().line("A STUDY OF THINGS", size=16, bold=True)
    b.new_page().line("ABSTRACT", bold=True)
    b.line("This is a test sentence used as evidence.")
    b.new_page().line("CHAPTER 1 INTRODUCTION", bold=True)
    b.line("A different test sentence describes the research problem.")
    return b.save(tmp_path / "two.pdf")


async def _ingested_manuscript(session, instructor, tmp_path, monkeypatch):
    from app.ingest.service import ingest_manuscript

    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    settings = get_settings()
    pdf_path = _manuscript_pdf(tmp_path)
    manuscript = Manuscript(
        instructor_id=instructor.id, group_label="Group A", file_ref=str(pdf_path)
    )
    session.add(manuscript)
    await session.commit()
    await ingest_manuscript(session, manuscript, pdf_path, settings)
    return manuscript, settings


PAPER_A = "The Abstract clearly states the purpose of the study"
PAPER_B = "Chapter 1 clearly states the research problem"


async def _two_rubrics(session, instructor):
    first, first_rows = await _rubric(
        session,
        instructor,
        "Paper rubric",
        [
            {"text": "The manuscript must include an Abstract", "type": CriterionType.structural},
            {"text": PAPER_A},
            {"text": PRESENTATION_TEXT, "levels": SCALE, "scope": CriterionScope.presentation},
        ],
    )
    second, second_rows = await _rubric(
        session, instructor, "Outcomes rubric", [{"text": PAPER_B}], kind=RubricKind.student_outcome
    )
    return first, first_rows, second, second_rows


class RecordingLLM:
    """The fake model, keeping every grading prompt it was sent."""

    def __init__(self) -> None:
        self.prompts: list[str] = []

    async def complete(self, prompt_type, prompt, **kwargs):
        if prompt_type == "semantic_grading":
            self.prompts.append(prompt)
        return await FakeLLMClient().complete(prompt_type, prompt, **kwargs)


async def test_a_two_rubric_check_grades_the_paper_criteria_of_both_rubrics(
    session_factory, tmp_path, monkeypatch
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript, settings = await _ingested_manuscript(
            session, instructor, tmp_path, monkeypatch
        )
        first, first_rows, second, second_rows = await _two_rubrics(session, instructor)
        run = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
        )

        await run_check_run(session, run, settings, RecordingLLM())

        assert run.status == CheckRunStatus.done
        graded = set(
            await session.scalars(
                select(CheckResult.criterion_id).where(
                    CheckResult.check_run_id == run.id, CheckResult.criterion_id.isnot(None)
                )
            )
        )
        assert graded == {first_rows[0].id, first_rows[1].id, second_rows[0].id}


async def test_a_presentation_criterion_is_never_sent_to_the_model_and_gets_no_result(
    session_factory, tmp_path, monkeypatch
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript, settings = await _ingested_manuscript(
            session, instructor, tmp_path, monkeypatch
        )
        first, first_rows, second, _ = await _two_rubrics(session, instructor)
        run = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
        )
        llm = RecordingLLM()

        await run_check_run(session, run, settings, llm)

        assert llm.prompts, "the paper criteria should have been graded"
        assert not any(PRESENTATION_TEXT in prompt for prompt in llm.prompts)
        presentation_results = await session.scalar(
            select(func.count())
            .select_from(CheckResult)
            .where(CheckResult.criterion_id == first_rows[2].id)
        )
        assert presentation_results == 0
        report = await get_report(session, run.id, instructor.id)
        assert first_rows[2].id not in {row.criterion_id for row in report.results}
        assert report.rubric_sections[0].pending_presentation_points == 4.0


async def test_each_rubric_is_graded_in_its_own_batches_never_mixed_with_another(
    session_factory, tmp_path, monkeypatch
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript, settings = await _ingested_manuscript(
            session, instructor, tmp_path, monkeypatch
        )
        first, _, second, _ = await _two_rubrics(session, instructor)
        run = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
        )
        llm = RecordingLLM()

        await run_check_run(session, run, settings, llm)

        assert any(PAPER_A in prompt for prompt in llm.prompts)
        assert any(PAPER_B in prompt for prompt in llm.prompts)
        assert not any(PAPER_A in prompt and PAPER_B in prompt for prompt in llm.prompts)


class RecordingTransport:
    """Stands in for the model behind the real request queue, so the real
    response cache decides which prompts are sent at all."""

    def __init__(self) -> None:
        self.prompts: list[str] = []
        self.prompt_type = "semantic_grading"

    async def generate(self, *, model, prompt, temperature, **context):
        self.prompts.append(prompt)
        return await FakeLLMClient().complete(self.prompt_type, prompt, **context)


class QueuedGradingLLM:
    """Grading goes through the real queue and cache; everything else uses
    the plain fake, as in the other pipeline tests."""

    def __init__(self, session_factory, settings) -> None:
        self.transport = RecordingTransport()
        self._queued = GeminiLLMClient(
            LLMQueue(
                transport=self.transport,
                session_factory=session_factory,
                pool=(ModelSpec(model="test-model", rpm=1000, daily_quota=1000, vision=True),),
                temperature=0,
                max_retries=1,
                retry_base_seconds=0,
                reset_timezone=settings.llm_quota_reset_timezone,
            )
        )

    async def complete(self, prompt_type, prompt, **kwargs):
        if prompt_type not in {"semantic_grading", "semantic_support"}:
            return await FakeLLMClient().complete(prompt_type, prompt, **kwargs)
        self.transport.prompt_type = prompt_type
        return await self._queued.complete(prompt_type, prompt, **kwargs)


async def test_adding_a_second_rubric_reuses_the_cached_grading_of_the_first(
    session_factory, tmp_path, monkeypatch
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript, settings = await _ingested_manuscript(
            session, instructor, tmp_path, monkeypatch
        )
        first, _, second, _ = await _two_rubrics(session, instructor)
        llm = QueuedGradingLLM(session_factory, settings)

        alone = await create_check_run(session, instructor.id, manuscript.id, rubric_ids=[first.id])
        await run_check_run(session, alone, settings, llm)
        assert alone.status == CheckRunStatus.done
        first_run_prompts = list(llm.transport.prompts)
        assert any(PAPER_A in prompt for prompt in first_run_prompts)

        llm.transport.prompts.clear()
        together = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
        )
        await run_check_run(session, together, settings, llm)

        assert together.status == CheckRunStatus.done
        # Nothing about the first rubric reached the model again: the same
        # prompts were asked, and the cache answered them.
        assert not any(PAPER_A in prompt for prompt in llm.transport.prompts)
        assert any(PAPER_B in prompt for prompt in llm.transport.prompts)
        cache_hits = await session.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.check_run_id == together.id, AuditLog.event_type == "llm_cache_hit")
        )
        assert cache_hits >= 1
        graded_again = await session.scalar(
            select(func.count())
            .select_from(CheckResult)
            .where(CheckResult.check_run_id == together.id, CheckResult.kind == CheckKind.semantic)
        )
        assert graded_again == 2


# --- the report --------------------------------------------------------------


def _level_result(run_id: int, criterion: Criterion, ordinal: int) -> CheckResult:
    level = SCALE[ordinal - 1]
    return CheckResult(
        check_run_id=run_id,
        criterion_id=criterion.id,
        kind=CheckKind.semantic,
        outcome=ResultOutcome.passed,
        score=Decimal(str(level["points"] / 4 * 100)),
        detail={
            "basis": "llm",
            "verdict": level["name"],
            "level": {
                "name": level["name"],
                "ordinal": ordinal,
                "points": level["points"],
                "max_points": 4,
            },
        },
    )


async def _graded_two_rubric_run(session, *, second_levels=(2,), first_pass_mark=None):
    """A finished check on two levelled rubrics with recorded levels: the
    first rubric gets Exemplary and Proficient (7 of 8 points) and has a
    presentation criterion worth 4 points; the second gets `second_levels`."""
    instructor = await _instructor(session)
    manuscript = await _manuscript(session, instructor)
    first, first_rows = await _rubric(
        session,
        instructor,
        "Paper rubric",
        [
            {"text": "Introduction states the topic", "levels": SCALE},
            {"text": "Method is described", "levels": SCALE},
            {"text": PRESENTATION_TEXT, "levels": SCALE, "scope": CriterionScope.presentation},
        ],
        **({"pass_mark": Decimal(str(first_pass_mark))} if first_pass_mark is not None else {}),
    )
    second, second_rows = await _rubric(
        session,
        instructor,
        "Outcomes rubric",
        [{"text": f"Outcome {i}", "levels": SCALE} for i in range(len(second_levels))],
        kind=RubricKind.student_outcome,
    )
    run = await create_check_run(
        session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
    )
    run.status = CheckRunStatus.done
    session.add_all(
        [_level_result(run.id, first_rows[0], 4), _level_result(run.id, first_rows[1], 3)]
        + [
            _level_result(run.id, row, ordinal)
            for row, ordinal in zip(second_rows, second_levels, strict=True)
        ]
    )
    await session.commit()
    await aggregate_and_score(session, run.id, commit=True)
    return instructor, run, first, second


async def test_report_has_one_section_per_rubric_with_that_rubrics_points(session_factory):
    async with session_factory() as session:
        instructor, run, first, second = await _graded_two_rubric_run(session)

        report = await get_report(session, run.id, instructor.id)

        sections = report.rubric_sections
        assert [(s.rubric_id, s.title, s.kind, s.position) for s in sections] == [
            (first.id, "Paper rubric", "general", 0),
            (second.id, "Outcomes rubric", "student_outcome", 1),
        ]
        assert (sections[0].achieved_points, sections[0].max_points) == (7.0, 8.0)
        assert sections[0].rating_percent == 87.5
        assert (sections[0].n_decided, sections[0].n_levelled) == (2, 2)
        assert (sections[1].achieved_points, sections[1].max_points) == (2.0, 4.0)
        assert sections[1].rating_percent == 50.0


async def test_report_sections_say_whether_each_rubric_reaches_its_pass_mark(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)

        sections = (await get_report(session, run.id, instructor.id)).rubric_sections

        assert sections[0].pass_mark == 80.0 and sections[0].meets_pass_mark is True
        assert sections[1].pass_mark == 80.0 and sections[1].meets_pass_mark is False


async def test_a_rubrics_own_pass_mark_replaces_the_configured_default(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session, first_pass_mark=90)

        section = (await get_report(session, run.id, instructor.id)).rubric_sections[0]

        assert section.pass_mark == 90.0
        assert section.meets_pass_mark is False


async def test_report_reports_presentation_points_as_pending_not_as_unassessed(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)

        report = await get_report(session, run.id, instructor.id)

        assert report.rubric_sections[0].pending_presentation_points == 4.0
        assert report.rubric_sections[0].n_presentation_criteria == 1
        assert report.rubric_sections[1].pending_presentation_points == 0.0
        # The presentation criterion is nobody's open review item and does
        # not hold the automatic check back.
        assert report.pending_review_count == 0
        assert PRESENTATION_TEXT not in {row.text for row in report.results}


async def test_report_keeps_the_flat_results_and_the_primary_rubrics_rating(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)

        report = await get_report(session, run.id, instructor.id)

        assert report.rubric_title == "Paper rubric"
        assert [row.text for row in report.results] == [
            "Introduction states the topic",
            "Method is described",
            "Outcome 0",
        ]
        assert report.results == [row for s in report.rubric_sections for row in s.criteria]
        assert (report.levelled_rating.achieved_points, report.levelled_rating.max_points) == (
            7.0,
            8.0,
        )


async def test_readiness_counts_each_rubric_equally_and_stays_a_band(session_factory):
    async with session_factory() as session:
        # First rubric: 100 and 75 on equal weights -> 87.5. Second: one
        # criterion at 50. Each rubric counts once: (87.5 + 50) / 2 = 68.75.
        instructor, run, _, _ = await _graded_two_rubric_run(session)

        report = await get_report(session, run.id, instructor.id)

        assert report.composite_score == 68.75
        assert report.status in {"ready", "conditionally_ready", "not_ready", "needs_review"}


async def test_a_one_rubric_check_made_without_join_rows_still_reports_one_section(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        rubric, rows = await _rubric(
            session, instructor, "Paper rubric", [{"text": "Introduction", "levels": SCALE}]
        )
        run = CheckRun(manuscript_id=manuscript.id, rubric_id=rubric.id, status=CheckRunStatus.done)
        session.add(run)
        await session.commit()
        session.add(_level_result(run.id, rows[0], 3))
        await session.commit()
        await aggregate_and_score(session, run.id, commit=True)

        report = await get_report(session, run.id, instructor.id)

        assert [s.rubric_id for s in report.rubric_sections] == [rubric.id]
        assert report.rubric_sections[0].rating_percent == report.levelled_rating.rating_percent
        assert report.composite_score == 75.0


# --- share link and PDF ------------------------------------------------------


async def test_public_share_payload_carries_the_rubric_sections(session_factory):
    async with session_factory() as session:
        instructor, run, first, second = await _graded_two_rubric_run(session)
        link = await create_share_link(session, run.id, instructor.id, None)

        shared = await get_shared_report(session, link.token)

        sections = shared.report.rubric_sections
        assert [(s.rubric_id, s.kind) for s in sections] == [
            (first.id, "general"),
            (second.id, "student_outcome"),
        ]
        assert (sections[0].achieved_points, sections[0].max_points) == (7.0, 8.0)
        assert sections[0].meets_pass_mark is True
        assert sections[0].pending_presentation_points == 4.0
        assert [row.text for row in sections[1].criteria] == ["Outcome 0"]
        # Public rows only: the instructor's private resolution is not a field.
        assert not hasattr(sections[0].criteria[0], "resolution")


def _pdf_text(pdf_bytes: bytes) -> str:
    import fitz

    with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
        return " ".join(" ".join(page.get_text().split()) for page in doc)


async def test_pdf_export_prints_each_rubrics_points_and_pass_mark(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)
        data = await get_report_export_data(session, run.id, instructor.id)

        printed = _pdf_text(build_report_pdf(data))

        assert "Rubric formula detail, Paper rubric: 7/8 points = 87.5%" in printed
        assert "Rubric formula detail, Outcomes rubric: 2/4 points = 50.0%" in printed
        assert "Pass mark for this rubric: 80%. The recorded rating reaches it." in printed
        assert "Pass mark for this rubric: 80%. The recorded rating is below it." in printed
        assert "4 points are still pending and are not part of this rating." in printed
        assert "Rubric: Outcomes rubric" in printed


async def test_pdf_export_of_a_one_rubric_check_keeps_its_line_and_adds_the_pass_mark(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        rubric, rows = await _rubric(
            session, instructor, "Paper rubric", [{"text": "Introduction", "levels": SCALE}]
        )
        run = await create_check_run(session, instructor.id, manuscript.id, rubric.id)
        run.status = CheckRunStatus.done
        session.add(_level_result(run.id, rows[0], 3))
        await session.commit()
        await aggregate_and_score(session, run.id, commit=True)
        data = await get_report_export_data(session, run.id, instructor.id)

        printed = _pdf_text(build_report_pdf(data))

        # The line a one-rubric report has always printed, word for word.
        assert (
            "Rubric formula detail: 3/4 points = 75.0% (1 of 1 levelled criteria with "
            "recorded grades). This is the rubric's formula, not the VERIDICAL readiness verdict."
        ) in printed
        assert "Pass mark for this rubric: 80%. The recorded rating is below it." in printed
        assert "Rubric: Paper rubric" not in printed


# --- rubric fields -----------------------------------------------------------


def _criterion_in(row: Criterion, **changes) -> CriterionIn:
    return CriterionIn(
        id=row.id,
        type=row.type.value,
        text=row.text,
        evidence=row.evidence,
        weight=float(row.weight),
        levels=row.levels,
        **changes,
    )


async def test_rubric_read_exposes_kind_pass_mark_and_each_criterions_scope(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, _ = await _rubric(
            session,
            instructor,
            "Outcomes",
            [{"text": "a"}, {"text": "b", "scope": CriterionScope.presentation}],
            kind=RubricKind.student_outcome,
            pass_mark=Decimal("75"),
        )

        loaded = await get_rubric(session, rubric.id, instructor.id)

        assert loaded.kind == RubricKind.student_outcome
        assert float(loaded.pass_mark) == 75.0
        assert loaded.effective_pass_mark == 75.0
        assert [c.scope for c in loaded.criteria] == [
            CriterionScope.paper,
            CriterionScope.presentation,
        ]


async def test_saving_criteria_sets_kind_pass_mark_and_scope(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, rows = await _rubric(
            session, instructor, "Paper", [{"text": "a"}, {"text": "b"}], is_active=False
        )

        saved = await update_criteria(
            session,
            rubric.id,
            UpdateCriteriaRequest(
                criteria=[_criterion_in(rows[0]), _criterion_in(rows[1], scope="presentation")],
                kind="student_outcome",
                pass_mark=85,
            ),
            instructor.id,
        )

        assert saved.kind == RubricKind.student_outcome
        assert float(saved.pass_mark) == 85.0
        assert [c.scope for c in saved.criteria] == [
            CriterionScope.paper,
            CriterionScope.presentation,
        ]


async def test_a_save_that_does_not_mention_scope_or_pass_mark_keeps_them(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, rows = await _rubric(
            session,
            instructor,
            "Paper",
            [{"text": "a"}, {"text": "b", "scope": CriterionScope.presentation}],
            is_active=False,
            kind=RubricKind.student_outcome,
            pass_mark=Decimal("70"),
        )

        # An older client: it rewrites the criteria and knows none of the new fields.
        saved = await update_criteria(
            session,
            rubric.id,
            UpdateCriteriaRequest(criteria=[_criterion_in(rows[1]), _criterion_in(rows[0])]),
            instructor.id,
        )

        assert [(c.text, c.scope) for c in saved.criteria] == [
            ("b", CriterionScope.presentation),
            ("a", CriterionScope.paper),
        ]
        assert saved.kind == RubricKind.student_outcome
        assert float(saved.pass_mark) == 70.0


async def test_sending_a_null_pass_mark_returns_the_rubric_to_the_default(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, rows = await _rubric(
            session, instructor, "Paper", [{"text": "a"}], is_active=False, pass_mark=Decimal("70")
        )

        saved = await update_criteria(
            session,
            rubric.id,
            UpdateCriteriaRequest(criteria=[_criterion_in(rows[0])], pass_mark=None),
            instructor.id,
        )

        assert saved.pass_mark is None
        assert saved.effective_pass_mark == 80.0


async def test_a_rubric_applied_as_a_second_rubric_can_no_longer_be_edited(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        first, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        second, second_rows = await _rubric(session, instructor, "Outcomes", [{"text": "b"}])
        await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
        )

        with pytest.raises(RubricLockedError):
            await update_criteria(
                session,
                second.id,
                UpdateCriteriaRequest(criteria=[_criterion_in(second_rows[0])]),
                instructor.id,
            )


# --- pricing a selection -----------------------------------------------------


async def test_estimate_prices_each_rubric_and_leaves_presentation_criteria_out(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        first, _ = await _rubric(
            session,
            instructor,
            "Paper",
            [{"text": "a"}, {"text": "b"}, {"text": "c", "scope": CriterionScope.presentation}],
        )
        second, _ = await _rubric(session, instructor, "Outcomes", [{"text": "d"}])
        settings = get_settings()
        per_batch = settings.check_run_estimate_calls_per_batch

        estimate = await estimate_rerun_calls(
            session,
            instructor.id,
            [manuscript.id],
            rubric_ids=[first.id, second.id],
            calls_remaining=100,
            daily_limit=100,
        )

        assert [
            (r.rubric_id, r.ai_graded_criteria, r.presentation_criteria) for r in estimate.rubrics
        ] == [(first.id, 2, 1), (second.id, 1, 0)]
        assert [r.predicted_grading_calls for r in estimate.rubrics] == [per_batch, per_batch]
        assert estimate.predicted_calls == 2 * per_batch
        assert estimate.fits_remaining_quota is True


async def test_estimate_says_a_selection_does_not_fit_what_is_left_today(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        first, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        second, _ = await _rubric(session, instructor, "Outcomes", [{"text": "b"}])
        per_batch = get_settings().check_run_estimate_calls_per_batch

        estimate = await estimate_rerun_calls(
            session,
            instructor.id,
            [manuscript.id],
            rubric_ids=[first.id, second.id],
            calls_remaining=2 * per_batch - 1,
            daily_limit=20,
        )

        assert estimate.predicted_calls == 2 * per_batch
        assert estimate.calls_remaining == 2 * per_batch - 1
        assert estimate.fits_remaining_quota is False


async def test_estimate_leaves_the_fit_unknown_when_remaining_calls_are_not_given(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])

        estimate = await estimate_rerun_calls(session, instructor.id, [], rubric_ids=[rubric.id])

        assert estimate.fits_remaining_quota is None
        assert estimate.predicted_calls == get_settings().check_run_estimate_calls_per_batch


async def test_estimate_refuses_a_rubric_listed_twice(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])

        with pytest.raises(RubricSelectionError):
            await estimate_rerun_calls(
                session, instructor.id, [], rubric_ids=[rubric.id, rubric.id]
            )
