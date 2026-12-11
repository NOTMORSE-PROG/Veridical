"""V-099 live-DB tests: one check applying several rubrics. Starting the
check (validation, the older single-rubric call, asking twice), the pipeline
(every rubric graded, presentation criteria never sent to the model, cached
grading re-used), the report sections, the public share payload, the PDF
export, and the rubric fields that drive them. Own scratch DB, same
convention as the other live tests.
"""

import math
import os
import time
from decimal import Decimal

import pytest
from sqlalchemy import func, select, text

from app.config import get_settings
from app.errors import (
    ConflictError,
    InvalidPassMarkError,
    NotFoundError,
    RubricLockedError,
    RubricSelectionError,
)
from app.ingest.service import list_manuscripts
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
from app.models.group import Group, Program
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckResult, CheckRun, CheckRunRubric
from app.pipeline.machine import run_check_run
from app.pipeline.service import create_check_run, estimate_rerun_calls
from app.program_links import replace_rubric_programs
from app.report.export import build_report_pdf
from app.report.judgment_schemas import JudgmentRecordIn, JudgmentRevisionIn
from app.report.judgments import record_judgment, revise_judgment
from app.report.service import (
    aggregate_and_score,
    decide_report,
    get_report,
    get_report_export_data,
    list_escalated_for_run,
    resolve_escalation_for_run,
)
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


async def _graded_two_rubric_run(
    session, *, second_levels=(2,), first_pass_mark=None, both_count=False
):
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
    # By default the student outcome rubric is reported only; `both_count`
    # is the instructor overriding that.
    run = await create_check_run(
        session,
        instructor.id,
        manuscript.id,
        rubric_ids=[first.id, second.id],
        rubric_roles={second.id: "counts"} if both_count else None,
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


async def test_automatic_levels_alone_give_suggested_points_and_no_pass_mark_result(
    session_factory,
):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)

        sections = (await get_report(session, run.id, instructor.id)).rubric_sections

        # Official points are the panel's mean; with no panel sheet the
        # automatic levels are only a suggestion and state no result.
        assert [s.rating_basis for s in sections] == ["waiting", "waiting"]
        assert [s.meets_pass_mark for s in sections] == [None, None]
        assert [s.panel_state for s in sections] == ["waiting", "waiting"]
        assert sections[0].rating_basis_label.startswith("Waiting for the panel")


async def test_an_instructors_earlier_decision_keeps_its_recorded_pass_mark_result(
    session_factory,
):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)
        await decide_report(session, run.id, instructor.id, "returned", None, expected_revision=0)

        sections = (await get_report(session, run.id, instructor.id)).rubric_sections

        # Decided by the instructor before panels, with no sheet submitted:
        # the check keeps reading as that recorded result, and says so.
        assert [s.rating_basis for s in sections] == ["recorded", "recorded"]
        assert (
            sections[0].rating_basis_label
            == "Recorded by the instructor before the panel recorded results"
        )
        assert sections[0].pass_mark == 80.0 and sections[0].meets_pass_mark is True
        assert sections[1].pass_mark == 80.0 and sections[1].meets_pass_mark is False
        assert [s.provisional_meets_pass_mark for s in sections] == [None, None]


async def test_a_rubrics_own_pass_mark_replaces_the_configured_default(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session, first_pass_mark=90)
        await decide_report(session, run.id, instructor.id, "returned", None, expected_revision=0)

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


async def test_readiness_counts_each_counting_rubric_equally_and_stays_a_band(session_factory):
    async with session_factory() as session:
        # First rubric: 100 and 75 on equal weights -> 87.5. Second: one
        # criterion at 50. Both count, each once: (87.5 + 50) / 2 = 68.75.
        instructor, run, _, _ = await _graded_two_rubric_run(session, both_count=True)

        report = await get_report(session, run.id, instructor.id)

        assert report.composite_score == 68.75
        assert report.status in {"ready", "conditionally_ready", "not_ready", "needs_review"}
        assert [s.counts_toward_readiness for s in report.rubric_sections] == [True, True]


async def test_a_reported_only_rubric_with_low_points_does_not_move_the_composite_or_band(
    session_factory,
):
    async with session_factory() as session:
        # The outcomes rubric sits at 25 (Beginner). Reported only, it leaves
        # the composite at the paper rubric's own 87.5.
        instructor, run, _, _ = await _graded_two_rubric_run(session, second_levels=(1,))
        report = await get_report(session, run.id, instructor.id)

        # The same paper rubric on its own gives the same number and band.
        alone = await create_check_run(
            session, instructor.id, run.manuscript_id, rubric_ids=[run.rubric_id]
        )
        alone.status = CheckRunStatus.done
        paper_rows = (
            await session.scalars(
                select(Criterion)
                .where(Criterion.rubric_id == run.rubric_id)
                .order_by(Criterion.position)
            )
        ).all()
        session.add_all(
            [_level_result(alone.id, paper_rows[0], 4), _level_result(alone.id, paper_rows[1], 3)]
        )
        await session.commit()
        await aggregate_and_score(session, alone.id, commit=True)
        alone_report = await get_report(session, alone.id, instructor.id)

        assert report.composite_score == alone_report.composite_score == 87.5
        assert report.status == alone_report.status
        # Still a full section, with its own low rating.
        outcomes = report.rubric_sections[1]
        assert outcomes.counts_toward_readiness is False
        assert (outcomes.achieved_points, outcomes.max_points) == (1.0, 4.0)
        assert outcomes.rating_percent == 25.0


async def test_an_undecided_criterion_of_a_reported_only_rubric_does_not_hold_the_band_back(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        paper, paper_rows = await _rubric(session, instructor, "Paper", [{"text": "Paper item"}])
        outcomes, outcome_rows = await _rubric(
            session, instructor, "Outcomes", [{"text": "Outcome"}], kind=RubricKind.student_outcome
        )

        async def band(roles):
            run = await create_check_run(
                session,
                instructor.id,
                manuscript.id,
                rubric_ids=[paper.id, outcomes.id],
                rubric_roles=roles,
            )
            run.status = CheckRunStatus.done
            session.add_all(
                [
                    _pass_fail_result(run.id, paper_rows[0], ResultOutcome.passed),
                    _pass_fail_result(run.id, outcome_rows[0], ResultOutcome.escalated),
                ]
            )
            await session.commit()
            await aggregate_and_score(session, run.id, commit=True)
            return await get_report(session, run.id, instructor.id)

        reported_only = await band(None)
        counting = await band({outcomes.id: "counts"})

        # Counting, the open item makes the assessment incomplete.
        assert counting.status == "needs_review"
        # Reported only, the band comes from the paper rubric alone; the item
        # is still on the instructor's review list.
        assert reported_only.status != "needs_review"
        assert reported_only.pending_review_count == 1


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
        instructor, run, _, _ = await _graded_two_rubric_run(session)
        await decide_report(session, run.id, instructor.id, "returned", None, expected_revision=0)
        link = await create_share_link(session, run.id, instructor.id, None)

        shared = await get_shared_report(session, link.token)

        sections = shared.report.rubric_sections
        assert [(s.position, s.title, s.kind) for s in sections] == [
            (0, "Paper rubric", "general"),
            (1, "Outcomes rubric", "student_outcome"),
        ]
        # Sections are keyed by position; the internal rubric id stays private.
        assert not hasattr(sections[0], "rubric_id")
        assert (sections[0].achieved_points, sections[0].max_points) == (7.0, 8.0)
        assert sections[0].rating_basis == "recorded"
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
        await decide_report(session, run.id, instructor.id, "returned", None, expected_revision=0)
        data = await get_report_export_data(session, run.id, instructor.id)

        printed = _pdf_text(build_report_pdf(data))

        assert "Recorded by the instructor before the panel recorded results." in printed
        assert "Rubric formula detail, Paper rubric: 7/8 points = 87.5%" in printed
        assert "Rubric formula detail, Outcomes rubric: 2/4 points = 50.0%" in printed
        assert (
            "Pass mark for this rubric: 80 out of 100 (6.4 of 8 points). "
            "The recorded points reach it."
        ) in printed
        assert (
            "Pass mark for this rubric: 80 out of 100 (3.2 of 4 points). "
            "The recorded points are below it."
        ) in printed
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
        assert "Waiting for the panel" in printed
        assert "No result is stated until a panel member submits a score sheet." in printed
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


def _batch_typical(criteria: int) -> int:
    """Typical grading calls for one batch of `criteria` criteria."""
    settings = get_settings()
    return (
        settings.check_run_estimate_grading_passes
        + settings.check_run_estimate_support_calls_per_batch
        + math.ceil(Decimal(str(settings.check_run_estimate_extra_calls_per_criterion)) * criteria)
    )


def _upload_allowance() -> tuple[int, int]:
    """(typical, worst) calls set aside for reading a manuscript's images at
    upload, from the configured median and the preparation caps."""
    settings = get_settings()
    worst = settings.ingest_vision_max_images + 2 * settings.ingest_figure_max_images * int(
        settings.ingest_figure_reading_enabled
    )
    return min(settings.check_run_estimate_upload_image_calls, worst), worst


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
        allowance = get_settings().check_run_estimate_integrity_calls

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
        # The presentation criterion is not priced: two criteria, not three.
        assert [r.predicted_grading_calls for r in estimate.rubrics] == [
            _batch_typical(2),
            _batch_typical(1),
        ]
        # The integrity allowance is added once for the check, not per rubric.
        assert estimate.predicted_calls == _batch_typical(2) + _batch_typical(1) + allowance
        assert estimate.fits_remaining_quota is True


async def test_estimate_says_a_selection_does_not_fit_what_is_left_today(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        first, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        second, _ = await _rubric(session, instructor, "Outcomes", [{"text": "b"}])
        settings = get_settings()
        typical = 2 * _batch_typical(1) + settings.check_run_estimate_integrity_calls

        estimate = await estimate_rerun_calls(
            session,
            instructor.id,
            [manuscript.id],
            rubric_ids=[first.id, second.id],
            calls_remaining=typical - 1,
            daily_limit=20,
        )

        assert estimate.predicted_calls == typical
        assert estimate.calls_remaining == typical - 1
        assert estimate.fits_remaining_quota is False


async def test_estimate_leaves_the_fit_unknown_when_remaining_calls_are_not_given(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])

        estimate = await estimate_rerun_calls(session, instructor.id, [], rubric_ids=[rubric.id])

        assert estimate.fits_remaining_quota is None
        # No manuscript named: its image reading at upload is still ahead.
        assert estimate.predicted_calls == (
            _batch_typical(1)
            + get_settings().check_run_estimate_integrity_calls
            + _upload_allowance()[0]
        )


async def test_estimate_refuses_a_rubric_listed_twice(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])

        with pytest.raises(RubricSelectionError):
            await estimate_rerun_calls(
                session, instructor.id, [], rubric_ids=[rubric.id, rubric.id]
            )


# --- nothing final from automatic grades alone -------------------------------


async def test_public_share_of_automatic_points_states_no_pass_mark_result(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)
        link = await create_share_link(session, run.id, instructor.id, None)

        sections = (await get_shared_report(session, link.token)).report.rubric_sections

        assert [s.rating_basis for s in sections] == ["waiting", "waiting"]
        assert [s.meets_pass_mark for s in sections] == [None, None]
        assert sections[0].rating_basis_label.startswith("Waiting for the panel")
        # Not even the suggested result is published.
        assert not hasattr(sections[0], "provisional_meets_pass_mark")


async def test_pdf_of_automatic_points_never_prints_met_or_not_met(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)
        data = await get_report_export_data(session, run.id, instructor.id)

        printed = _pdf_text(build_report_pdf(data))

        assert "Waiting for the panel" in printed
        assert "No result is stated until a panel member submits a score sheet" in printed
        assert "The panel's mean reaches it" not in printed
        assert "The panel's mean is below it" not in printed


# --- the pass mark a check was started with ----------------------------------


async def test_check_writes_down_each_rubrics_pass_mark_when_it_starts(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        own, _ = await _rubric(session, instructor, "A", [{"text": "a"}], pass_mark=Decimal("62.5"))
        default, _ = await _rubric(session, instructor, "B", [{"text": "b"}])

        run = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[own.id, default.id]
        )

        recorded = await session.execute(
            select(CheckRunRubric.rubric_id, CheckRunRubric.pass_mark)
            .where(CheckRunRubric.check_run_id == run.id)
            .order_by(CheckRunRubric.position)
        )
        assert [tuple(row) for row in recorded] == [
            (own.id, Decimal("62.50")),
            (default.id, Decimal("80.00")),
        ]


async def test_changing_the_default_or_the_rubric_later_does_not_rewrite_an_old_report(
    session_factory, monkeypatch
):
    async with session_factory() as session:
        instructor, run, first, _ = await _graded_two_rubric_run(session)
        await decide_report(session, run.id, instructor.id, "returned", None, expected_revision=0)

        monkeypatch.setenv("SCORING_RUBRIC_PASS_MARK_DEFAULT", "95")
        get_settings.cache_clear()
        first.pass_mark = Decimal("99")
        await session.commit()

        sections = (await get_report(session, run.id, instructor.id)).rubric_sections

        assert [s.pass_mark for s in sections] == [80.0, 80.0]
        assert sections[0].meets_pass_mark is True


async def test_a_pass_mark_with_more_than_two_decimal_places_is_refused_not_rounded(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}], is_active=False)

        rubric_id, criterion = rubric.id, _criterion_in(rows[0])

        with pytest.raises(InvalidPassMarkError) as refused:
            await update_criteria(
                session,
                rubric_id,
                UpdateCriteriaRequest(criteria=[criterion], pass_mark=Decimal("79.995")),
                instructor.id,
            )
        await session.rollback()

        assert refused.value.code == "invalid_pass_mark"
        assert (await session.get(Rubric, rubric_id, populate_existing=True)).pass_mark is None


# --- reviewing a criterion of the second rubric ------------------------------


def _pass_fail_result(run_id: int, criterion: Criterion, outcome: ResultOutcome) -> CheckResult:
    decided = outcome in (ResultOutcome.passed, ResultOutcome.failed)
    return CheckResult(
        check_run_id=run_id,
        criterion_id=criterion.id,
        kind=CheckKind.semantic,
        outcome=outcome,
        score=(Decimal("100") if outcome == ResultOutcome.passed else Decimal("0"))
        if decided
        else None,
        detail={
            "basis": "llm",
            "agreement": 1.0 if decided else 0.5,
            "votes": ["pass", "pass"] if decided else ["pass", "fail"],
            "verdict": "pass",
            "reasoning": "The passes read the same passage.",
            "evidence": [{"quote": "A sentence.", "anchor": "page 1"}],
        },
    )


async def _run_with_second_rubric_result(session, outcome: ResultOutcome):
    """A finished two-rubric check whose second rubric holds one pass/fail
    criterion with `outcome`; returns what a review action needs."""
    instructor = await _instructor(session)
    manuscript = await _manuscript(session, instructor)
    first, first_rows = await _rubric(session, instructor, "Paper", [{"text": "First rubric item"}])
    second, second_rows = await _rubric(
        session, instructor, "Outcomes", [{"text": "Second rubric item"}]
    )
    run = await create_check_run(
        session, instructor.id, manuscript.id, rubric_ids=[first.id, second.id]
    )
    run.status = CheckRunStatus.done
    result = _pass_fail_result(run.id, second_rows[0], outcome)
    session.add_all([_pass_fail_result(run.id, first_rows[0], ResultOutcome.passed), result])
    await session.commit()
    await aggregate_and_score(session, run.id, commit=True)
    return instructor, run, second_rows[0], result


REASON = "I read the passage myself and it does not address the outcome."


async def test_instructor_can_record_a_judgment_on_a_criterion_of_the_second_rubric(
    session_factory,
):
    async with session_factory() as session:
        instructor, run, criterion, _ = await _run_with_second_rubric_result(
            session, ResultOutcome.passed
        )

        ack = await record_judgment(
            session,
            run.id,
            criterion.id,
            instructor.id,
            JudgmentRecordIn(expected_revision=0, resolution="mark_fail", reason=REASON),
        )

        row = next(r for r in ack.report.results if r.criterion_id == criterion.id)
        assert row.outcome == "failed" and row.resolution is not None
        # First rubric 100, second now 0, each counting once.
        assert ack.report.composite_score == 50.0


async def test_instructor_can_revise_a_judgment_on_a_criterion_of_the_second_rubric(
    session_factory,
):
    async with session_factory() as session:
        instructor, run, criterion, _ = await _run_with_second_rubric_result(
            session, ResultOutcome.passed
        )
        await record_judgment(
            session,
            run.id,
            criterion.id,
            instructor.id,
            JudgmentRecordIn(expected_revision=0, resolution="mark_fail", reason=REASON),
        )

        revised = await revise_judgment(
            session,
            run.id,
            criterion.id,
            instructor.id,
            JudgmentRevisionIn(
                expected_revision=1,
                expected_judgment_revision=1,
                resolution="mark_pass",
                reason="On a second reading the passage does address the outcome.",
            ),
        )

        row = next(r for r in revised.report.results if r.criterion_id == criterion.id)
        assert row.outcome == "passed"
        assert revised.report.composite_score == 100.0


async def test_instructor_can_resolve_an_escalated_criterion_of_the_second_rubric(
    session_factory,
):
    async with session_factory() as session:
        instructor, run, criterion, result = await _run_with_second_rubric_result(
            session, ResultOutcome.escalated
        )
        panel = await list_escalated_for_run(session, run.id, instructor.id)
        assert [item.criterion_id for item in panel] == [criterion.id]

        out = await resolve_escalation_for_run(
            session, run.id, result.id, instructor.id, "mark_pass", REASON, expected_revision=0
        )

        assert out.outcome == "passed"
        assert await list_escalated_for_run(session, run.id, instructor.id) == []


async def test_a_criterion_of_a_rubric_the_check_did_not_apply_cannot_be_judged(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _run_with_second_rubric_result(session, ResultOutcome.passed)
        _, other_rows = await _rubric(session, instructor, "Unrelated", [{"text": "Elsewhere"}])

        with pytest.raises(NotFoundError):
            await record_judgment(
                session,
                run.id,
                other_rows[0].id,
                instructor.id,
                JudgmentRecordIn(expected_revision=0, resolution="mark_fail", reason=REASON),
            )


# --- program match on every rubric -------------------------------------------


async def test_a_second_rubric_for_another_program_refuses_the_check(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        cs_id = await session.scalar(select(Program.id).where(Program.name == "CS"))
        it_id = await session.scalar(select(Program.id).where(Program.name == "IT"))
        group = Group(
            instructor_id=instructor.id, name="Team 1", name_normalized="team 1", program_id=cs_id
        )
        session.add(group)
        await session.commit()
        manuscript = await _manuscript(session, instructor)
        manuscript.group_id = group.id
        await session.commit()
        matching, _ = await _rubric(session, instructor, "CS paper", [{"text": "a"}])
        await replace_rubric_programs(session, [matching.id], [cs_id])
        other, _ = await _rubric(session, instructor, "IT outcomes", [{"text": "b"}])
        await replace_rubric_programs(session, [other.id], [it_id])
        await session.commit()

        with pytest.raises(ConflictError) as refused:
            await create_check_run(
                session, instructor.id, manuscript.id, rubric_ids=[matching.id, other.id]
            )
        await session.rollback()

        assert "program" in str(refused.value)
        assert await session.scalar(select(func.count()).select_from(CheckRun)) == 0


# --- a rubric with nothing the system can grade ------------------------------


async def test_a_check_on_a_rubric_of_only_presentation_criteria_finishes_with_pending_points(
    session_factory, tmp_path, monkeypatch
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript, settings = await _ingested_manuscript(
            session, instructor, tmp_path, monkeypatch
        )
        rubric, rows = await _rubric(
            session,
            instructor,
            "Oral defense",
            [
                {"text": PRESENTATION_TEXT, "levels": SCALE, "scope": CriterionScope.presentation},
                {
                    "text": "Slides are readable",
                    "levels": SCALE,
                    "scope": CriterionScope.presentation,
                },
            ],
        )
        run = await create_check_run(session, instructor.id, manuscript.id, rubric_ids=[rubric.id])
        llm = RecordingLLM()

        await run_check_run(session, run, settings, llm)

        assert run.status == CheckRunStatus.done
        assert llm.prompts == []
        graded = await session.scalar(
            select(func.count())
            .select_from(CheckResult)
            .where(CheckResult.check_run_id == run.id, CheckResult.criterion_id.isnot(None))
        )
        assert graded == 0
        report = await get_report(session, run.id, instructor.id)
        section = report.rubric_sections[0]
        assert section.rating_percent is None and section.meets_pass_mark is None
        assert section.pending_presentation_points == 8.0
        assert section.criteria == [] and report.results == []
        # Nothing was scored, and the report says so instead of inventing a band.
        assert report.composite_score is None and report.status == "needs_review"


# --- the audit record --------------------------------------------------------


async def test_verdict_audit_record_carries_the_rubrics_and_each_ones_own_score(session_factory):
    async with session_factory() as session:
        instructor, run, first, second = await _graded_two_rubric_run(session)

        payload = await session.scalar(
            select(AuditLog.payload)
            .where(AuditLog.check_run_id == run.id, AuditLog.event_type == "verdict_computed")
            .order_by(AuditLog.id.desc())
            .limit(1)
        )

        assert payload["rubric_weighting"] == "equal_per_rubric"
        assert payload["rubrics"] == [
            {
                "rubric_id": first.id,
                "rubric_family_id": str(first.rubric_family_id),
                "version": 1,
                "position": 0,
                "role": "counts",
                "score": 87.5,
            },
            {
                "rubric_id": second.id,
                "rubric_family_id": str(second.rubric_family_id),
                "version": 1,
                "position": 1,
                "role": "reported_only",
                "score": 50.0,
            },
        ]
        # The composite follows from the record alone: the counting rubrics'
        # scores, weighted equally, less the deduction.
        scores = [e["score"] for e in payload["rubrics"] if e["role"] == "counts"]
        assert payload["composite_score"] == sum(scores) / len(scores) - payload["flag_deduction"]
        assert payload["composite_score"] == 87.5


async def test_verdict_audit_record_of_two_counting_rubrics_averages_both(session_factory):
    async with session_factory() as session:
        _, run, _, _ = await _graded_two_rubric_run(session, both_count=True)

        payload = await session.scalar(
            select(AuditLog.payload)
            .where(AuditLog.check_run_id == run.id, AuditLog.event_type == "verdict_computed")
            .order_by(AuditLog.id.desc())
            .limit(1)
        )

        assert [(e["role"], e["score"]) for e in payload["rubrics"]] == [
            ("counts", 87.5),
            ("counts", 50.0),
        ]
        assert payload["composite_score"] == 68.75


async def test_scoring_again_with_nothing_changed_writes_no_second_verdict_record(
    session_factory,
):
    async with session_factory() as session:
        _, run, _, _ = await _graded_two_rubric_run(session)

        await aggregate_and_score(session, run.id, commit=True)

        records = await session.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.check_run_id == run.id, AuditLog.event_type == "verdict_computed")
        )
        assert records == 1


# --- comparing with an earlier check -----------------------------------------


async def _finished_check(session, instructor, manuscript, rubrics_and_rows, ordinal: int):
    """A finished check on the given rubrics, every criterion at `ordinal`."""
    run = await create_check_run(
        session,
        instructor.id,
        manuscript.id,
        rubric_ids=[rubric.id for rubric, _ in rubrics_and_rows],
    )
    run.status = CheckRunStatus.done
    session.add_all(
        [_level_result(run.id, row, ordinal) for _, rows in rubrics_and_rows for row in rows]
    )
    await session.commit()
    await aggregate_and_score(session, run.id, commit=True)
    return run


async def test_comparison_uses_an_earlier_check_that_applied_the_same_rubric_set(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        paper = await _rubric(session, instructor, "Paper", [{"text": "a", "levels": SCALE}])
        outcomes = await _rubric(session, instructor, "Outcomes", [{"text": "b", "levels": SCALE}])
        earlier = await _finished_check(session, instructor, manuscript, [paper, outcomes], 2)
        later = await _finished_check(session, instructor, manuscript, [outcomes, paper], 4)

        report = await get_report(session, later.id, instructor.id)

        assert earlier.id != later.id
        assert report.previous_composite_score == 50.0
        assert report.previous_status is not None


async def test_comparison_is_left_out_when_the_earlier_check_applied_other_rubrics(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        paper = await _rubric(session, instructor, "Paper", [{"text": "a", "levels": SCALE}])
        outcomes = await _rubric(session, instructor, "Outcomes", [{"text": "b", "levels": SCALE}])
        await _finished_check(session, instructor, manuscript, [paper], 2)
        later = await _finished_check(session, instructor, manuscript, [paper, outcomes], 4)

        report = await get_report(session, later.id, instructor.id)

        # Same primary rubric, but the earlier check measured less.
        assert report.previous_status is None
        assert report.previous_composite_score is None


# --- pricing with history from a several-rubric check ------------------------


async def _logged_calls(session, run_id: int, count: int) -> None:
    session.add_all(
        [AuditLog(event_type="llm_call", check_run_id=run_id, payload={}) for _ in range(count)]
    )
    await session.commit()


async def test_estimate_does_not_price_again_a_rubric_the_measured_check_already_applied(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        paper = await _rubric(session, instructor, "Paper", [{"text": "a", "levels": SCALE}])
        outcomes = await _rubric(session, instructor, "Outcomes", [{"text": "b", "levels": SCALE}])
        extra = await _rubric(session, instructor, "Extra", [{"text": "c", "levels": SCALE}])
        history = await _finished_check(session, instructor, manuscript, [paper, outcomes], 3)
        await _logged_calls(session, history.id, 9)

        same = await estimate_rerun_calls(
            session, instructor.id, [manuscript.id], rubric_ids=[paper[0].id, outcomes[0].id]
        )
        more = await estimate_rerun_calls(
            session,
            instructor.id,
            [manuscript.id],
            rubric_ids=[paper[0].id, outcomes[0].id, extra[0].id],
        )

        # The 9 measured calls already cover both rubrics' grading. Each check
        # also explains its automatic levels, priced per rubric (V-102).
        explain = [e.predicted_explanation_calls for e in more.rubrics]
        assert explain == [1, 1, 1]
        assert same.predicted_calls_typical == same.predicted_calls == 9 + 2
        assert same.items[0].estimate_basis == "measured"
        assert same.items[0].integrity_checks_included is True
        assert same.integrity_checks_included is True
        # Only the grading of the rubric that check did not apply is added;
        # the measured calls already hold that check's integrity calls.
        assert more.predicted_calls_typical == 9 + _batch_typical(1) + 3
        assert more.integrity_calls_allowance == same.integrity_calls_allowance == 0
        assert more.integrity_calls_allowance_worst_case == 0


async def test_estimate_gives_a_manuscript_without_history_the_integrity_allowance(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        settings = get_settings().model_copy(
            update={
                "check_run_estimate_integrity_calls": 3,
                "check_run_estimate_integrity_calls_worst_case": 8,
            }
        )

        estimate = await estimate_rerun_calls(
            session, instructor.id, [manuscript.id], rubric_ids=[rubric.id], settings=settings
        )

        (item,) = estimate.items
        (grading,) = estimate.rubrics
        assert item.estimate_basis == "modelled"
        assert item.integrity_checks_included is True
        assert item.integrity_calls_allowance == 3
        assert item.integrity_calls_allowance_worst_case == 8
        # Typical takes the usual count; the worst case, which gates the
        # start, takes the highest seen.
        assert item.predicted_calls_typical == grading.predicted_grading_calls + 3
        assert item.predicted_calls_worst_case == grading.predicted_grading_calls_worst_case + 8
        assert estimate.predicted_calls_worst_case == item.predicted_calls_worst_case
        assert estimate.integrity_checks_included is True
        assert estimate.integrity_calls_allowance == 3
        assert estimate.integrity_calls_allowance_worst_case == 8
        assert estimate.manuscripts_without_integrity_calls == 0


async def test_estimate_with_no_integrity_allowance_says_those_calls_are_left_out(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        settings = get_settings().model_copy(
            update={
                "check_run_estimate_integrity_calls": 0,
                "check_run_estimate_integrity_calls_worst_case": 0,
            }
        )

        named = await estimate_rerun_calls(
            session, instructor.id, [manuscript.id], rubric_ids=[rubric.id], settings=settings
        )
        unnamed = await estimate_rerun_calls(
            session, instructor.id, [], rubric_ids=[rubric.id], settings=settings
        )

        assert named.items[0].integrity_checks_included is False
        assert named.integrity_checks_included is False
        assert named.manuscripts_without_integrity_calls == 1
        assert unnamed.integrity_checks_included is False
        assert unnamed.manuscripts_without_integrity_calls == 1
        assert named.integrity_calls_allowance == unnamed.integrity_calls_allowance == 0
        assert named.integrity_calls_allowance_worst_case == 0


async def test_estimate_worst_case_counts_every_call_the_grading_code_allows(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}, {"text": "b"}])
        settings = get_settings()
        upload, upload_worst = _upload_allowance()
        typical = _batch_typical(2) + settings.check_run_estimate_integrity_calls + upload

        estimate = await estimate_rerun_calls(
            session, instructor.id, [], rubric_ids=[rubric.id], calls_remaining=typical
        )

        # One batch of two criteria: each pass may spend its validation
        # attempts and a repair per criterion; then a tie-break per criterion
        # and the support call and its re-ask. No manuscript is named, so the
        # one priced has no earlier check and its images are still to be read:
        # it gets the integrity and upload allowances as well.
        allowance_worst = settings.check_run_estimate_integrity_calls_worst_case
        expected = (
            settings.check_run_estimate_grading_passes
            * (settings.semantic_batch_validation_attempts + 2)
            + 2
            + settings.check_run_estimate_support_calls_per_batch
            + settings.semantic_support_reask_max_calls
        )
        assert expected == 12
        assert estimate.predicted_calls_worst_case == expected + allowance_worst + upload_worst
        assert estimate.predicted_calls_typical == typical
        # Exactly the typical number is left: it fits, the worst case does
        # not, and the worst case decides.
        assert estimate.fits_typical is True
        assert estimate.fits_remaining_quota is False


async def test_estimate_adds_image_reading_only_before_a_manuscript_is_prepared(
    session_factory,
):
    """A first check of one rubric of nine criteria, with every estimate
    setting pinned to its measured default."""
    async with session_factory() as session:
        instructor = await _instructor(session)
        prepared = await _manuscript(session, instructor)
        preparing = await _manuscript(session, instructor)
        preparing.ingest_status = IngestStatus.processing
        waiting = await _manuscript(session, instructor)
        waiting.ingest_status = IngestStatus.pending
        failed = await _manuscript(session, instructor)
        failed.ingest_status = IngestStatus.failed
        await session.commit()
        rubric, _ = await _rubric(
            session,
            instructor,
            "Paper",
            [{"text": f"criterion {i}", "levels": SCALE} for i in range(9)],
        )
        settings = get_settings().model_copy(
            update={
                "check_run_estimate_grading_passes": 2,
                "check_run_estimate_support_calls_per_batch": 1,
                "check_run_estimate_extra_calls_per_criterion": 0.45,
                "semantic_batch_max_criteria": 20,
                "semantic_batch_validation_attempts": 2,
                "semantic_item_recovery_max_criteria": 20,
                "semantic_support_reask_max_calls": 1,
                "level_explanation_enabled": True,
                "level_explanation_batch_max_criteria": 20,
                "level_explanation_validation_attempts": 2,
                "check_run_estimate_integrity_calls": 3,
                "check_run_estimate_integrity_calls_worst_case": 8,
                "check_run_estimate_upload_image_calls": 12,
                "ingest_vision_max_images": 12,
                "ingest_figure_max_images": 2,
                "ingest_figure_reading_enabled": True,
            }
        )

        async def price(manuscript_ids):
            return await estimate_rerun_calls(
                session, instructor.id, manuscript_ids, rubric_ids=[rubric.id], settings=settings
            )

        unnamed = await price([])
        named = await price([prepared.id])
        still_preparing = await price([preparing.id])
        not_started = await price([waiting.id])
        not_prepared = await price([failed.id])

        # Grading 8 (worst 33, with one evidence re-ask), explanation 1 (2),
        # integrity 3 (8); before an upload, image reading 12 (12 + 2 x 2).
        assert (unnamed.predicted_calls_typical, unnamed.predicted_calls_worst_case) == (24, 59)
        assert (
            unnamed.upload_image_calls_allowance,
            unnamed.upload_image_calls_allowance_worst_case,
        ) == (12, 16)
        # Prepared already: its images were read at upload and are not counted.
        assert (named.predicted_calls_typical, named.predicted_calls_worst_case) == (12, 43)
        assert named.upload_image_calls_allowance == 0
        assert named.upload_image_calls_allowance_worst_case == 0
        assert named.items[0].upload_image_calls_allowance == 0
        # Named but still being prepared: priced like the upload not yet made.
        assert (
            still_preparing.predicted_calls_typical,
            still_preparing.predicted_calls_worst_case,
        ) == (24, 59)
        (item,) = still_preparing.items
        assert (
            item.upload_image_calls_allowance,
            item.upload_image_calls_allowance_worst_case,
        ) == (12, 16)
        assert still_preparing.upload_image_calls_allowance_worst_case == 16
        # Queued for preparation but not started yet: the same.
        assert (
            not_started.predicted_calls_typical,
            not_started.predicted_calls_worst_case,
        ) == (24, 59)
        assert not_started.items[0].upload_image_calls_allowance_worst_case == 16
        # Preparation failed: no image reading is still ahead of it.
        assert not_prepared.upload_image_calls_allowance_worst_case == 0
        assert not_prepared.predicted_calls_worst_case == 43


# --- the re-run picker -------------------------------------------------------


async def test_manuscript_list_carries_every_rubric_of_the_latest_finished_check(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        paper = await _rubric(session, instructor, "Paper", [{"text": "a", "levels": SCALE}])
        outcomes = await _rubric(session, instructor, "Outcomes", [{"text": "b", "levels": SCALE}])
        await _finished_check(session, instructor, manuscript, [outcomes, paper], 3)

        page = await list_manuscripts(session, instructor.id)

        row = next(item for item in page.items if item.id == manuscript.id)
        assert row.latest_done_rubric_ids == [outcomes[0].id, paper[0].id]
        assert row.latest_done_rubric_family_ids == [
            str(outcomes[0].rubric_family_id),
            str(paper[0].rubric_family_id),
        ]
        assert row.latest_done_rubric_family_id == str(outcomes[0].rubric_family_id)


# --- which rubrics count toward readiness ------------------------------------


async def _roles(session, check_run_id: int) -> list[tuple[int, bool]]:
    rows = await session.execute(
        select(CheckRunRubric.rubric_id, CheckRunRubric.counts_toward_readiness)
        .where(CheckRunRubric.check_run_id == check_run_id)
        .order_by(CheckRunRubric.position)
    )
    return [tuple(row) for row in rows]


async def _paper_and_outcomes(session):
    instructor = await _instructor(session)
    manuscript = await _manuscript(session, instructor)
    paper, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
    outcomes, _ = await _rubric(
        session, instructor, "Outcomes", [{"text": "b"}], kind=RubricKind.student_outcome
    )
    return instructor, manuscript, paper, outcomes


async def test_by_default_a_general_rubric_counts_and_a_student_outcome_rubric_is_reported_only(
    session_factory,
):
    async with session_factory() as session:
        instructor, manuscript, paper, outcomes = await _paper_and_outcomes(session)

        run = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[paper.id, outcomes.id]
        )

        assert await _roles(session, run.id) == [(paper.id, True), (outcomes.id, False)]


async def test_default_roles_come_from_configuration_not_from_code(session_factory, monkeypatch):
    monkeypatch.setenv("CHECK_RUN_REPORTED_ONLY_RUBRIC_KINDS", "[]")
    get_settings.cache_clear()
    async with session_factory() as session:
        instructor, manuscript, paper, outcomes = await _paper_and_outcomes(session)

        run = await create_check_run(
            session, instructor.id, manuscript.id, rubric_ids=[paper.id, outcomes.id]
        )

        assert await _roles(session, run.id) == [(paper.id, True), (outcomes.id, True)]


async def test_instructor_can_make_a_student_outcome_rubric_count(session_factory):
    async with session_factory() as session:
        instructor, manuscript, paper, outcomes = await _paper_and_outcomes(session)

        run = await create_check_run(
            session,
            instructor.id,
            manuscript.id,
            rubric_ids=[paper.id, outcomes.id],
            rubric_roles={outcomes.id: "counts"},
        )

        assert await _roles(session, run.id) == [(paper.id, True), (outcomes.id, True)]


async def test_instructor_can_make_a_general_rubric_reported_only(session_factory):
    async with session_factory() as session:
        instructor, manuscript, paper, outcomes = await _paper_and_outcomes(session)

        run = await create_check_run(
            session,
            instructor.id,
            manuscript.id,
            rubric_ids=[paper.id, outcomes.id],
            rubric_roles={paper.id: "reported_only", outcomes.id: "counts"},
        )

        assert await _roles(session, run.id) == [(paper.id, False), (outcomes.id, True)]


async def test_a_selection_in_which_no_rubric_counts_is_refused(session_factory):
    async with session_factory() as session:
        instructor, manuscript, paper, outcomes = await _paper_and_outcomes(session)

        with pytest.raises(RubricSelectionError) as refused:
            await create_check_run(
                session,
                instructor.id,
                manuscript.id,
                rubric_ids=[paper.id, outcomes.id],
                rubric_roles={paper.id: "reported_only"},
            )
        await session.rollback()

        assert refused.value.details["reason"] == "no_counting_rubric"
        assert "At least one rubric must count" in str(refused.value)
        assert await session.scalar(select(func.count()).select_from(CheckRun)) == 0


async def test_two_student_outcome_rubrics_with_no_override_are_refused(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        one, _ = await _rubric(
            session, instructor, "SO a", [{"text": "a"}], kind=RubricKind.student_outcome
        )
        two, _ = await _rubric(
            session, instructor, "SO b", [{"text": "b"}], kind=RubricKind.student_outcome
        )

        with pytest.raises(RubricSelectionError) as refused:
            await create_check_run(
                session, instructor.id, manuscript.id, rubric_ids=[one.id, two.id]
            )

        assert refused.value.details["reason"] == "no_counting_rubric"


async def test_a_student_outcome_rubric_checked_on_its_own_counts(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        only, _ = await _rubric(
            session, instructor, "SO", [{"text": "a"}], kind=RubricKind.student_outcome
        )

        run = await create_check_run(session, instructor.id, manuscript.id, only.id)

        assert await _roles(session, run.id) == [(only.id, True)]


async def test_a_role_for_a_rubric_outside_the_check_is_refused(session_factory):
    async with session_factory() as session:
        instructor, manuscript, paper, outcomes = await _paper_and_outcomes(session)

        with pytest.raises(RubricSelectionError) as refused:
            await create_check_run(
                session,
                instructor.id,
                manuscript.id,
                rubric_ids=[paper.id],
                rubric_roles={outcomes.id: "counts"},
            )

        assert refused.value.details == {
            "reason": "role_for_unselected_rubric",
            "rubric_ids": [outcomes.id],
        }


async def test_the_role_is_fixed_at_the_start_and_not_reread_from_the_rubric(session_factory):
    async with session_factory() as session:
        instructor, run, _, second = await _graded_two_rubric_run(session)
        before = await get_report(session, run.id, instructor.id)

        # The rubric's kind changes after the check; the report does not.
        second.kind = RubricKind.general
        await session.commit()
        await aggregate_and_score(session, run.id, commit=True)
        after = await get_report(session, run.id, instructor.id)

        assert [s.counts_toward_readiness for s in after.rubric_sections] == [True, False]
        assert after.composite_score == before.composite_score == 87.5


async def test_report_states_which_rubrics_the_readiness_band_is_based_on(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)

        report = await get_report(session, run.id, instructor.id)

        assert report.readiness_basis == (
            "The readiness band is based on: Paper rubric. "
            "Reported only, not part of the readiness band: Outcomes rubric."
        )


async def test_share_payload_and_pdf_carry_the_readiness_basis_statement(session_factory):
    async with session_factory() as session:
        instructor, run, _, _ = await _graded_two_rubric_run(session)
        link = await create_share_link(session, run.id, instructor.id, None)

        shared = await get_shared_report(session, link.token)
        printed = _pdf_text(
            build_report_pdf(await get_report_export_data(session, run.id, instructor.id))
        )

        assert shared.report.readiness_basis.startswith("The readiness band is based on: Paper")
        assert [s.counts_toward_readiness for s in shared.report.rubric_sections] == [True, False]
        assert "The readiness band is based on: Paper rubric." in printed
        assert "Reported only, not part of the readiness band: Outcomes rubric." in printed


async def test_a_one_rubric_report_has_no_readiness_basis_statement(session_factory):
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

        report = await get_report(session, run.id, instructor.id)

        assert report.readiness_basis is None
        assert report.rubric_sections[0].counts_toward_readiness is True


async def test_roles_survive_a_re_run_through_the_manuscript_list(session_factory):
    async with session_factory() as session:
        instructor, run, first, second = await _graded_two_rubric_run(session, both_count=True)
        page = await list_manuscripts(session, instructor.id)
        row = next(item for item in page.items if item.id == run.manuscript_id)
        assert row.latest_done_rubric_roles == {first.id: "counts", second.id: "counts"}

        # The re-run sends back exactly what the list carried.
        rerun = await create_check_run(
            session,
            instructor.id,
            run.manuscript_id,
            rubric_ids=row.latest_done_rubric_ids,
            rubric_roles=row.latest_done_rubric_roles,
        )

        assert rerun.id != run.id
        assert await _roles(session, rerun.id) == await _roles(session, run.id)


async def test_estimate_carries_each_rubrics_role_for_the_check_being_priced(session_factory):
    async with session_factory() as session:
        instructor, _, paper, outcomes = await _paper_and_outcomes(session)

        default = await estimate_rerun_calls(
            session, instructor.id, [], rubric_ids=[paper.id, outcomes.id]
        )
        overridden = await estimate_rerun_calls(
            session,
            instructor.id,
            [],
            rubric_ids=[paper.id, outcomes.id],
            rubric_roles={outcomes.id: "counts"},
        )

        assert [r.counts_toward_readiness for r in default.rubrics] == [True, False]
        assert [r.counts_toward_readiness for r in overridden.rubrics] == [True, True]
        # A reported-only rubric is still graded, so it is still priced.
        assert default.predicted_calls == overridden.predicted_calls
