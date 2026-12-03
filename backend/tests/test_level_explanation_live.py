"""V-102 live-DB tests: the explanation step inside a real check (fake
model). Once per batch, presentation and pass/fail rows left out, the
reserve skip, failure isolation, the content-hash reuse on a re-run, the
re-run estimate and the report rows. Own scratch DB, same convention as the
other live tests.
"""

import os
from typing import Any

import pytest
from sqlalchemy import select, text

from app.checks.explanation import PROMPT_TYPE, SKIPPED_FAILED, SKIPPED_QUOTA
from app.config import get_settings
from app.errors import ApiDownError
from app.llm.fake import FakeLLMClient
from app.models.audit import AuditLog
from app.models.enums import CheckRunStatus, CriterionScope, ResultOutcome
from app.models.run import CheckResult, CheckRun
from app.pipeline import machine
from app.pipeline.machine import run_check_run
from app.pipeline.service import create_check_run, estimate_rerun_calls
from app.report.service import get_report
from tests.test_v099_multi_rubric_live import SCALE, _ingested_manuscript, _instructor, _rubric

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = "veridical_v102explaintest"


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


class Counting:
    """The fake model, counting calls by prompt type. `explanation` replaces
    the explanation answer (a value, or an exception to raise)."""

    def __init__(self, explanation: Any = None) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self._explanation = explanation

    async def complete(self, prompt_type, prompt, **context):
        self.calls.append((prompt_type, context))
        if prompt_type == PROMPT_TYPE and self._explanation is not None:
            if isinstance(self._explanation, Exception):
                raise self._explanation
            return self._explanation
        return await FakeLLMClient().complete(prompt_type, prompt, **context)

    def count(self, prompt_type: str) -> int:
        return sum(1 for kind, _ in self.calls if kind == prompt_type)


async def _setup(session, tmp_path, monkeypatch):
    """Two rubrics: a paper rubric with two levelled criteria and a
    presentation criterion, and a rubric with one pass/fail criterion."""
    instructor = await _instructor(session)
    manuscript, settings = await _ingested_manuscript(session, instructor, tmp_path, monkeypatch)
    paper, paper_rows = await _rubric(
        session,
        instructor,
        "Paper rubric",
        [
            {"text": "The Abstract clearly states the purpose", "levels": SCALE},
            {"text": "Chapter 1 clearly states the research problem", "levels": SCALE},
            {
                "text": "Answers the panel with confidence",
                "levels": SCALE,
                "scope": CriterionScope.presentation,
            },
        ],
    )
    plain, plain_rows = await _rubric(
        session, instructor, "Pass fail rubric", [{"text": "The paper states its scope"}]
    )
    return instructor, manuscript, settings, (paper, paper_rows), (plain, plain_rows)


async def _check(session, instructor, manuscript, settings, rubrics, llm) -> CheckRun:
    run = await create_check_run(
        session, instructor.id, manuscript.id, rubric_ids=[r.id for r in rubrics]
    )
    await run_check_run(session, run, settings, llm)
    return run


async def _results(session, run_id) -> dict[int, CheckResult]:
    rows = await session.scalars(select(CheckResult).where(CheckResult.check_run_id == run_id))
    return {row.criterion_id: row for row in rows if row.criterion_id is not None}


async def test_a_check_explains_its_decided_levels_in_one_call(
    session_factory, tmp_path, monkeypatch
):
    async with session_factory() as session:
        instructor, manuscript, settings, paper, plain = await _setup(
            session, tmp_path, monkeypatch
        )
        llm = Counting()
        run = await _check(session, instructor, manuscript, settings, [paper[0], plain[0]], llm)

        assert run.status == CheckRunStatus.done
        # One batch of levelled criteria in the paper rubric, none in the other.
        assert llm.count(PROMPT_TYPE) == 1
        results = await _results(session, run.id)
        first, second, presentation = paper[1]
        assert presentation.id not in results
        for row in (results[first.id], results[second.id]):
            assert row.outcome == ResultOutcome.passed
            stored = row.detail["ai_suggestion"]
            assert stored["source"] == PROMPT_TYPE
            assert stored["for_level"] == row.detail["level"]["name"]
        assert "ai_suggestion" not in results[plain[1][0].id].detail
        summary = run.stage_status["stages"]["aggregating"]["explanations"]
        assert (summary["explained"], summary["batches"], summary["code"]) == (2, 1, None)

        report = await get_report(session, run.id, instructor.id)
        rows = {row.criterion_id: row for row in report.results}
        assert rows[first.id].ai_suggestion is not None
        assert rows[first.id].ai_suggestion_skipped_reason is None
        assert rows[plain[1][0].id].ai_suggestion is None


async def test_the_step_makes_one_call_per_batch(session_factory, tmp_path, monkeypatch):
    async with session_factory() as session:
        instructor, manuscript, settings, paper, _plain = await _setup(
            session, tmp_path, monkeypatch
        )
        monkeypatch.setenv("LEVEL_EXPLANATION_BATCH_MAX_CRITERIA", "1")
        get_settings.cache_clear()
        settings = get_settings()
        llm = Counting()
        run = await _check(session, instructor, manuscript, settings, [paper[0]], llm)
        assert llm.count(PROMPT_TYPE) == 2
        assert run.stage_status["stages"]["aggregating"]["explanations"]["batches"] == 2


async def test_below_the_reserve_the_step_is_skipped_and_said_so(
    session_factory, tmp_path, monkeypatch
):
    async with session_factory() as session:
        instructor, manuscript, settings, paper, _plain = await _setup(
            session, tmp_path, monkeypatch
        )
        llm = Counting()
        # Grade first without the step, then run the step as a real
        # (non-fake) check would, with 5 calls left against a reserve of 20.
        disabled = settings.model_copy(update={"level_explanation_enabled": False})
        run = await _check(session, instructor, manuscript, disabled, [paper[0]], llm)

        async def five_left(*_args, **_kwargs):
            return 5, 200

        monkeypatch.setattr("app.pipeline.service.remaining_calls_today", five_left)
        real = settings.model_copy(update={"veridical_fake_llm": False})
        criteria = {row.id: row for row in paper[1][:2]}
        manuscript_row = await session.get(type(manuscript), manuscript.id)

        async def boundary():
            return None

        await machine._explain_levels(session, run, criteria, real, llm, manuscript_row, boundary)
        assert llm.count(PROMPT_TYPE) == 0
        summary = run.stage_status["stages"]["aggregating"]["explanations"]
        assert summary["code"] == SKIPPED_QUOTA and summary["skipped_quota"] == 2
        assert "skipped to save AI calls" in summary["message"]
        report = await get_report(session, run.id, instructor.id)
        reasons = {row.criterion_id: row.ai_suggestion_skipped_reason for row in report.results}
        assert {reasons[c] for c in criteria} == {SKIPPED_QUOTA}


@pytest.mark.parametrize(
    "answer", [{"not": "explanations"}, ApiDownError("down")], ids=["invalid", "outage"]
)
async def test_a_failed_explanation_never_touches_grades_or_the_check(
    session_factory, tmp_path, monkeypatch, answer
):
    async with session_factory() as session:
        instructor, manuscript, settings, paper, _plain = await _setup(
            session, tmp_path, monkeypatch
        )
        control_settings = settings.model_copy(update={"level_explanation_enabled": False})
        control = await _check(
            session, instructor, manuscript, control_settings, [paper[0]], Counting()
        )
        llm = Counting(explanation=answer)
        run = await _check(session, instructor, manuscript, settings, [paper[0]], llm)

        assert run.status == CheckRunStatus.done
        assert llm.count(PROMPT_TYPE) == (2 if isinstance(answer, dict) else 1)
        before, after = await _results(session, control.id), await _results(session, run.id)
        for criterion_id, row in after.items():
            assert (row.outcome, row.score, row.detail.get("level")) == (
                before[criterion_id].outcome,
                before[criterion_id].score,
                before[criterion_id].detail.get("level"),
            )
            assert row.detail.get("ai_suggestion_skipped") == SKIPPED_FAILED
        assert run.stage_status["stages"]["aggregating"]["explanations"]["code"] == "failed"
        assert control.stage_status["stages"].get("aggregating", {}).get("explanations") is None


async def test_a_rerun_with_unchanged_evidence_reuses_the_explanations(
    session_factory, tmp_path, monkeypatch
):
    async with session_factory() as session:
        instructor, manuscript, settings, paper, _plain = await _setup(
            session, tmp_path, monkeypatch
        )
        first_llm, second_llm = Counting(), Counting()
        first = await _check(session, instructor, manuscript, settings, [paper[0]], first_llm)
        second = await _check(session, instructor, manuscript, settings, [paper[0]], second_llm)

        assert first_llm.count(PROMPT_TYPE) == 1
        assert second_llm.count(PROMPT_TYPE) == 0
        summary = second.stage_status["stages"]["aggregating"]["explanations"]
        assert (summary["reused"], summary["batches"]) == (2, 0)
        old, new = await _results(session, first.id), await _results(session, second.id)
        for criterion_id, row in new.items():
            assert row.detail["ai_suggestion"] == old[criterion_id].detail["ai_suggestion"]


async def test_the_rerun_estimate_prices_the_explanation_step(
    session_factory, tmp_path, monkeypatch
):
    async with session_factory() as session:
        instructor, manuscript, settings, paper, plain = await _setup(
            session, tmp_path, monkeypatch
        )
        modelled = await estimate_rerun_calls(
            session, instructor.id, [], rubric_ids=[paper[0].id, plain[0].id]
        )
        by_rubric = {e.rubric_id: e for e in modelled.rubrics}
        assert (
            by_rubric[paper[0].id].predicted_explanation_calls,
            by_rubric[paper[0].id].predicted_explanation_calls_worst_case,
        ) == (1, 2)
        assert by_rubric[plain[0].id].predicted_explanation_calls == 0
        grading = sum(e.predicted_grading_calls for e in modelled.rubrics)
        grading_worst = sum(e.predicted_grading_calls_worst_case for e in modelled.rubrics)
        # No manuscript named: the one priced has no earlier check and its
        # images are still to be read, so the integrity and upload allowances
        # are in both figures as well.
        allowance = modelled.integrity_calls_allowance
        assert allowance == get_settings().check_run_estimate_integrity_calls
        upload = modelled.upload_image_calls_allowance
        assert modelled.predicted_calls_typical == grading + 1 + allowance + upload
        allowance_worst = modelled.integrity_calls_allowance_worst_case
        assert allowance_worst == get_settings().check_run_estimate_integrity_calls_worst_case
        upload_worst = modelled.upload_image_calls_allowance_worst_case
        assert upload_worst >= upload
        assert modelled.predicted_calls_worst_case == (
            grading_worst + 2 + allowance_worst + upload_worst
        )

        run = await _check(session, instructor, manuscript, settings, [paper[0]], Counting())
        # A measured run: five grading calls and one explanation call audited.
        for prompt_type in ["semantic_grading"] * 5 + [PROMPT_TYPE]:
            session.add(
                AuditLog(
                    event_type="llm_call",
                    check_run_id=run.id,
                    prompt_version="v",
                    payload={"prompt_type": prompt_type},
                )
            )
        await session.commit()
        measured = await estimate_rerun_calls(
            session, instructor.id, [manuscript.id], rubric_ids=[paper[0].id]
        )
        (item,) = measured.items
        # The explanation call is priced once, on its own, never counted twice.
        assert item.estimated_calls == 5
        assert item.predicted_calls_typical == 5 + 1
