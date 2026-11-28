"""V-102: the explanation of each automatic level, as its own call after
grading. No database here (the pipeline, the reserve, the cache and the
estimate are in test_level_explanation_live.py).
"""

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest

from app.checks.explanation import (
    PROMPT_TYPE,
    PROMPT_VERSION,
    SKIPPED_FAILED,
    SKIPPED_QUOTA,
    build_prompt,
    explain_batch,
    explanation_item,
    input_hash,
)
from app.checks.semantic import PROMPT_VERSION as GRADING_PROMPT_VERSION
from app.checks.semantic import prompt_file_for
from app.config import get_settings
from app.errors import ApiDownError, QuotaExhaustedError
from app.llm.fake import FakeLLMClient
from app.models.enums import CheckKind, CriterionScope, ResultOutcome
from app.panel.prefill import ai_proposal
from app.report.schemas import RubricLevelOut
from tests import grading_call_record

BASELINE = Path(__file__).parent / "fixtures" / "grading_calls_pre_v102.json"

SCALE = [
    {"name": "Beginner", "level": 1, "points": 1.0, "descriptor": "The topic is not stated."},
    {"name": "Proficient", "level": 2, "points": 2.0, "descriptor": "The topic is stated."},
    {
        "name": "Exemplary",
        "level": 3,
        "points": 3.0,
        "descriptor": "The topic is stated and the structure is previewed.",
    },
]
QUOTE = "This study examines the adoption of mobile payments among tricycle drivers."


@dataclass
class Crit:
    id: int
    text: str = "Introduction states the topic"
    levels: list[dict] | None = field(default_factory=lambda: SCALE)
    scope: CriterionScope = CriterionScope.paper
    rubric_id: int = 1


@dataclass
class Result:
    detail: dict[str, Any]
    kind: CheckKind = CheckKind.semantic
    outcome: ResultOutcome = ResultOutcome.passed
    id: int = 1


def _decided(level: str = "Proficient", **extra) -> dict[str, Any]:
    ordinal = next(lvl["level"] for lvl in SCALE if lvl["name"] == level)
    return {
        "basis": "llm",
        "verdict": level,
        "reasoning": "Stated in chapter 1.",
        "evidence": [{"quote": QUOTE, "anchor": "page 3"}],
        "level": {"name": level, "ordinal": ordinal, "points": float(ordinal), "max_points": 3.0},
        **extra,
    }


def _item(level: str = "Proficient", criterion_id: int = 1, **extra):
    return explanation_item(Result(_decided(level, **extra)), Crit(criterion_id))


class Scripted:
    def __init__(self, *responses: Any) -> None:
        self._responses = list(responses)
        self.calls: list[dict[str, Any]] = []

    async def complete(self, prompt_type, prompt, **context):
        self.calls.append({"prompt_type": prompt_type, "prompt": prompt, **context})
        response = self._responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


EXPLANATION = {
    "level_rationale": "The quoted passages state the topic in the opening chapter.",
    "next_level_gap": "The next level asks for the structure to be previewed, which the "
    "quoted passages do not show.",
    "raise_actions": ["Add a paragraph that previews each chapter."],
}


# --- grading is back to v6, byte for byte ---------------------------------------


def test_grading_uses_prompt_v6_and_v7_is_gone():
    assert GRADING_PROMPT_VERSION == "v6"
    assert not prompt_file_for("v7").exists()
    assert "raise_actions" not in prompt_file_for("v6").read_text(encoding="utf-8")


async def test_grading_makes_exactly_the_calls_it_made_before_v102():
    """Same prompts (by hash), versions and call context as the code before
    V-102, recorded from it (tests/grading_call_record.py). Pass/fail
    criteria: the whole call list. Levelled criteria: the two grading prompts
    (fake answers for levelled criteria changed in V-102, so later calls may
    differ by design)."""
    baseline = json.loads(BASELINE.read_text(encoding="utf-8"))
    now = await grading_call_record.record()
    assert now["pass_fail"] == baseline["pass_fail"]
    assert len(baseline["pass_fail"]) == 3
    assert now["levelled"][:2] == baseline["levelled"][:2]
    grading = [c for c in now["pass_fail"] if c["prompt_type"] == "semantic_grading"]
    assert {c["context"]["prompt_version"] for c in grading} == {"v6"}
    assert all(c["prompt_type"] != PROMPT_TYPE for c in now["pass_fail"] + now["levelled"])


# --- which results get an explanation ------------------------------------------


def test_a_decided_levelled_paper_result_gets_an_explanation_request():
    item = _item()
    assert item is not None
    assert (item.level_name, item.evidence) == (
        "Proficient",
        [{"quote": QUOTE, "anchor": "page 3"}],
    )


@pytest.mark.parametrize(
    "result, criterion",
    [
        (Result(_decided(), outcome=ResultOutcome.escalated), Crit(1)),
        (Result(_decided(support_withheld=True)), Crit(1)),
        (Result(_decided(resolution={"type": "mark_level"})), Crit(1)),
        (Result(_decided(injection_suspected=True)), Crit(1)),
        (Result(_decided()), Crit(1, scope=CriterionScope.presentation)),
        (Result(_decided()), Crit(1, levels=None)),
        (Result({**_decided(), "evidence": []}), Crit(1)),
        (Result(_decided(), kind=CheckKind.structural), Crit(1)),
        (Result(_decided(ai_suggestion={"for_level": "Proficient"})), Crit(1)),
        (Result(_decided(ai_suggestion_skipped="quota")), Crit(1)),
        (Result({**_decided(), "level": {"name": "Good"}}), Crit(1)),
    ],
    ids=[
        "escalated",
        "withheld",
        "instructor-set",
        "injection",
        "presentation",
        "pass-fail",
        "no-quotes",
        "structural",
        "already-explained",
        "already-skipped",
        "off-scale",
    ],
)
def test_results_without_a_decided_ai_level_get_none(result, criterion):
    assert explanation_item(result, criterion) is None


def test_the_input_hash_follows_the_level_and_the_evidence():
    crit = Crit(1)
    evidence = [{"quote": QUOTE, "anchor": "page 3"}]
    same = input_hash(crit, "Proficient", evidence)
    assert same == input_hash(Crit(1), "Proficient", list(evidence))
    assert same != input_hash(crit, "Exemplary", evidence)
    assert same != input_hash(crit, "Proficient", [{"quote": QUOTE, "anchor": "page 4"}])
    changed = Crit(1, levels=[{**SCALE[0], "descriptor": "Other."}, *SCALE[1:]])
    assert same != input_hash(changed, "Proficient", evidence)


# --- the call -------------------------------------------------------------------


def test_the_prompt_carries_descriptors_level_and_quotes_but_no_manuscript():
    prompt = build_prompt([_item()])
    task = json.loads(prompt.split("--- TASK JSON ---\n", 1)[1].split("\n", 1)[1])
    (entry,) = task["items"]
    assert entry["given_level"] == "Proficient"
    assert [lvl["descriptor"] for lvl in entry["levels"]] == [s["descriptor"] for s in SCALE]
    assert entry["evidence"] == [{"quote": QUOTE, "location": "page 3"}]
    assert "<manuscript_text>" not in prompt
    assert "{max_raise_actions}" not in prompt and "{task_json}" not in prompt
    assert "—" not in prompt and "–" not in prompt


async def test_one_call_explains_a_whole_batch():
    items = [_item("Proficient", 1), _item("Exemplary", 2)]
    llm = Scripted({"explanations": [{"index": 0, **EXPLANATION}, {"index": 1, **EXPLANATION}]})
    outcomes = await explain_batch(items, llm, check_run_id=7)
    assert len(llm.calls) == 1
    call = llm.calls[0]
    assert (call["prompt_type"], call["prompt_version"], call["validation_attempt"]) == (
        PROMPT_TYPE,
        PROMPT_VERSION,
        0,
    )
    first, top = (o.suggestion for o in outcomes)
    assert first["for_level"] == "Proficient" and first["raise_actions"]
    assert first["input_hash"] == items[0].input_hash
    # The highest level has nothing to raise.
    assert (top["next_level_gap"], top["raise_actions"]) == (None, [])


async def test_an_unusable_answer_gets_one_retry_then_no_explanation():
    llm = Scripted({"nope": 1}, {"explanations": "not a list"})
    (outcome,) = await explain_batch([_item()], llm, check_run_id=None)
    assert [c["validation_attempt"] for c in llm.calls] == [0, 1]
    assert (outcome.suggestion, outcome.skipped) == (None, SKIPPED_FAILED)


async def test_a_retry_that_answers_is_used():
    llm = Scripted([{"index": 5}], {"explanations": [{"index": 0, **EXPLANATION}]})
    (outcome,) = await explain_batch([_item()], llm, check_run_id=None)
    assert len(llm.calls) == 2 and outcome.suggestion is not None


@pytest.mark.parametrize(
    "error, skipped",
    [(QuotaExhaustedError("spent"), SKIPPED_QUOTA), (ApiDownError("down"), SKIPPED_FAILED)],
)
async def test_model_failures_are_recorded_never_raised(error, skipped):
    llm = Scripted(error)
    outcomes = await explain_batch([_item(), _item("Beginner", 2)], llm, check_run_id=None)
    assert [o.skipped for o in outcomes] == [skipped, skipped]
    assert len(llm.calls) == 1


async def test_a_missing_entry_is_a_failure_for_that_criterion_only():
    llm = Scripted({"explanations": [{"index": 1, **EXPLANATION}]})
    first, second = await explain_batch(
        [_item("Proficient", 1), _item("Beginner", 2)], llm, check_run_id=None
    )
    assert first.skipped == SKIPPED_FAILED
    assert second.suggestion["for_level"] == "Beginner"


async def test_count_and_absence_sentences_from_the_model_are_dropped():
    llm = Scripted(
        {
            "explanations": [
                {
                    "index": 0,
                    "level_rationale": "The quoted passages state the topic. The paper cites "
                    "four major references.",
                    "next_level_gap": "The manuscript lacks a preview of its chapters.",
                    "raise_actions": ["Add a paragraph that previews each chapter."],
                }
            ]
        }
    )
    (outcome,) = await explain_batch([_item()], llm, check_run_id=None)
    stored = outcome.suggestion
    assert stored["level_rationale"] == "The quoted passages state the topic."
    assert stored["next_level_gap"] is None
    assert stored["raise_actions"] == ["Add a paragraph that previews each chapter."]
    assert stored["n_sentences_dropped"] == 2


async def test_copying_a_quote_drops_the_field():
    llm = Scripted(
        {"explanations": [{"index": 0, **EXPLANATION, "level_rationale": f"It says that {QUOTE}"}]}
    )
    (outcome,) = await explain_batch([_item()], llm, check_run_id=None)
    assert outcome.suggestion["level_rationale"] is None


async def test_fake_mode_answers_each_item_and_one_fixture_omits_the_fields():
    items = [_item("Proficient", 1), _item("Beginner", 2), _item("Proficient", 3)]
    outcomes = await explain_batch(items, FakeLLMClient(), check_run_id=None)
    assert outcomes[0].suggestion is not None and outcomes[1].suggestion is not None
    # The third fixture entry has no fields: nothing to show, nothing failed.
    assert (outcomes[2].suggestion, outcomes[2].skipped) == (None, None)


def test_the_action_limit_in_the_prompt_comes_from_configuration(monkeypatch):
    monkeypatch.setenv("SEMANTIC_SUGGESTION_MAX_RAISE_ACTIONS", "2")
    get_settings.cache_clear()
    assert "at most 2 short, concrete changes" in build_prompt([_item()])


# --- panel score sheets ------------------------------------------------------------


def test_the_panel_sheet_proposal_copies_the_explanation():
    stored = {**EXPLANATION, "for_level": "Proficient", "source": PROMPT_TYPE}
    scale = [
        RubricLevelOut(
            level=s["level"], name=s["name"], points=s["points"], descriptor=s["descriptor"]
        )
        for s in SCALE
    ]
    proposal = ai_proposal(_decided(ai_suggestion=stored), "passed", scale)
    assert proposal.snapshot["ai_suggestion"] == stored
