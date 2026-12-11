"""GRADING_DECISION_POLICY="suggest_supported": a level the evidence review
rejected, or one where a grading pass was unsure, is left for the panel with
no suggestion; a level quotes can never confirm is suggested only when its
quotes come from enough chapters. Scripted responses only, no model calls."""

import json
from typing import Any

import pytest

from app.checks.consistency import run_semantic_checks_with_consistency
from app.checks.escalation import gate_vote
from app.checks.support import apply_support, decides, withholds_unsure
from app.config import Settings, get_settings
from app.ingest.schemas import ExtractionResult, SectionNode, SectionTree, TextBlock
from app.models.enums import ResultOutcome
from tests.test_checks_consistency import FakeCriterion, FakeSession

REJECTED = "The evidence did not show this level"
UNSURE = "One reading of this criterion was unsure"

SENTENCES = [
    "The first chapter introduces the topic of the study in plain words.",
    "The second chapter reviews the related studies that came before it.",
    "The third chapter describes the method that the team followed.",
    "The fourth chapter reports the results in the order they were obtained.",
]


def scale(proficient: str) -> list[dict]:
    return [
        {"level": 1, "name": "Beginner", "descriptor": "Little is shown.", "points": 1},
        {"level": 2, "name": "Proficient", "descriptor": proficient, "points": 2},
    ]


def extraction(chapter_pages: tuple[int, ...] = (1, 2, 3, 4)) -> ExtractionResult:
    blocks = [
        TextBlock(page=page, text=text, max_font_size=11, bold_ratio=0.0)
        for page, text in enumerate(SENTENCES, start=1)
    ]
    nodes = [SectionNode(title=f"Chapter {page}", level=1, page=page) for page in chapter_pages]
    return ExtractionResult(
        page_count=len(blocks),
        anchor_kind="page",
        image_only=False,
        text_chars=sum(len(b.text) for b in blocks),
        section_tree=SectionTree(source="heuristics", nodes=nodes),
        blocks=blocks,
        images=[],
    )


def verdict(name: str, quotes: list[str]) -> dict[str, Any]:
    return {
        "verdicts": [
            {"index": 0, "verdict": name, "reasoning": "Because.", "evidence_quotes": quotes}
        ]
    }


class Client:
    """Scripted grading answers in order; the evidence review answers `status`
    for every item and keeps count of the items it was asked about."""

    def __init__(self, grading: list[dict], status: str = "supported"):
        self._grading = list(grading)
        self.status = status
        self.reviewed: list[str] = []
        self.passes: list[str | None] = []

    async def complete(self, prompt_type, prompt, *, prompt_version="unversioned", **context):
        if prompt_type != "semantic_support":
            self.passes.append(context.get("consistency_pass"))
            return self._grading.pop(0)
        task = json.loads(prompt.split("--- TASK JSON ---\n", 1)[1])
        self.reviewed += [item["criterion"] for item in task["items"]]
        return {
            "items": [
                {
                    "index": item["index"],
                    "status": self.status,
                    "reason": "Scripted review.",
                    "requirements": [
                        {
                            "key": part["key"],
                            "status": self.status,
                            "evidence_quotes": item["candidate_quotes"]
                            if self.status == "supported"
                            else [],
                        }
                        for part in item["required_obligations"]
                    ],
                }
                for item in task["items"]
            ]
        }


@pytest.fixture(params=["suggest_supported"])
def policy(request, monkeypatch):
    monkeypatch.setenv("GRADING_DECISION_POLICY", request.param)
    get_settings.cache_clear()
    yield request.param
    get_settings.cache_clear()


@pytest.fixture
def decide(monkeypatch):
    monkeypatch.setenv("GRADING_DECISION_POLICY", "decide")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


async def grade(client, descriptor="The topic is stated.", ext=None, text="Intro"):
    criterion = FakeCriterion(id=1, text=text, levels=scale(descriptor))
    results = await run_semantic_checks_with_consistency(
        FakeSession(), 1, [criterion], ext or extraction(), client
    )
    return results[0]


def test_the_helpers_name_which_policies_decide_and_which_withhold():
    for name, decided, withheld in [
        ("escalate", False, False),
        ("decide", True, False),
        ("suggest_supported", True, True),
    ]:
        settings = Settings(grading_decision_policy=name)
        assert decides(settings) is decided and withholds_unsure(settings) is withheld


def test_suggest_supported_ignores_the_agreement_threshold_like_decide(policy):
    assert gate_vote("pass", 0.5, get_settings())[0] == ResultOutcome.passed


async def test_a_rejected_level_gets_no_suggestion(policy):
    client = Client([verdict("Proficient", [SENTENCES[0]])] * 2, status="unsupported")
    result = await grade(client)
    assert result.outcome == ResultOutcome.escalated
    assert result.detail["reason"].startswith(REJECTED)
    assert result.detail["support_withheld"] is True
    assert "verdict" not in result.detail and "level" not in result.detail
    assert result.detail["proposed_level"]["name"] == "Proficient"


async def test_the_same_rejection_is_kept_with_a_caution_when_deciding(decide):
    client = Client([verdict("Proficient", [SENTENCES[0]])] * 2, status="unsupported")
    result = await grade(client)
    assert result.outcome == ResultOutcome.passed
    assert result.detail["support_caution"]


async def test_a_supported_level_is_still_suggested(policy):
    client = Client([verdict("Proficient", [SENTENCES[0]])] * 2)
    result = await grade(client)
    assert result.outcome == ResultOutcome.passed
    assert result.detail["level"]["name"] == "Proficient"


@pytest.mark.parametrize("unsure_pass", [0, 1])
async def test_a_pass_that_was_unsure_gives_no_suggestion(policy, unsure_pass):
    answers = [verdict("Proficient", [SENTENCES[0]]), verdict("Proficient", [SENTENCES[0]])]
    answers[unsure_pass] = verdict("uncertain", [])
    result = await grade(Client(answers))
    assert result.outcome == ResultOutcome.escalated
    assert result.detail["reason"].startswith(UNSURE)
    assert "verdict" not in result.detail and "level" not in result.detail


async def test_a_pass_that_was_unsure_is_decided_by_the_other_when_deciding(decide):
    answers = [verdict("Proficient", [SENTENCES[0]]), verdict("uncertain", [])]
    result = await grade(Client(answers))
    assert result.outcome == ResultOutcome.passed
    assert result.detail["decision_basis"] == "single_verified_pass"


async def test_an_unsure_tie_break_gives_no_suggestion(policy):
    answers = [
        verdict("Proficient", [SENTENCES[0]]),
        verdict("Beginner", [SENTENCES[0]]),
        verdict("uncertain", []),
    ]
    client = Client(answers)
    result = await grade(client)
    assert client.passes == ["pass_1", "pass_2", "tie_break"]
    assert result.outcome == ResultOutcome.escalated
    assert result.detail["reason"].startswith(UNSURE)


async def test_a_pass_whose_quote_was_not_found_does_not_count_as_unsure(policy):
    answers = [
        verdict("Proficient", [SENTENCES[0]]),
        verdict("Proficient", ["A sentence that is nowhere in the manuscript."]),
        verdict("Proficient", ["Still nowhere in the manuscript at all."]),
    ]
    result = await grade(Client(answers))
    assert result.outcome == ResultOutcome.passed
    assert result.detail["decision_basis"] == "single_verified_pass"


def test_an_outage_or_unfinished_review_is_not_a_rejection():
    detail = {"verdict": "Proficient", "level": {"name": "Proficient"}, "reasoning": "r"}
    for support in (
        {"status": "incomplete", "reason": "The review did not finish."},
        {
            "status": "unsupported",
            "reason": "Whole paper.",
            "scope_guard": "independent_assessment_required",
        },
    ):
        outcome, updated = apply_support(
            ResultOutcome.passed, detail, support, decide=True, rejection_reason=REJECTED
        )
        assert outcome == ResultOutcome.passed and "support_withheld" not in updated


WHOLE_PAPER = "The tone is professional throughout the paper."


async def test_a_whole_paper_level_skips_the_review_and_is_labelled(policy):
    quotes = SENTENCES[:3]
    client = Client([verdict("Proficient", quotes)] * 2, status="unsupported")
    result = await grade(client, descriptor=WHOLE_PAPER, text="Tone")
    assert client.reviewed == []
    assert result.outcome == ResultOutcome.passed
    assert result.detail["support_check"]["review_skipped"] is True
    assert "Quotes cannot confirm" in result.detail["support_caution"]


async def test_a_whole_paper_level_needs_quotes_from_three_chapters(policy):
    client = Client([verdict("Proficient", SENTENCES[:2])] * 2)
    result = await grade(client, descriptor=WHOLE_PAPER, text="Tone")
    assert result.outcome == ResultOutcome.escalated
    assert "fewer than 3 chapters" in result.detail["reason"]
    assert "level" not in result.detail and "verdict" not in result.detail


async def test_the_chapter_minimum_is_a_setting(policy, monkeypatch):
    monkeypatch.setenv("SEMANTIC_WHOLE_PAPER_MIN_CHAPTERS", "2")
    get_settings.cache_clear()
    client = Client([verdict("Proficient", SENTENCES[:2])] * 2)
    result = await grade(client, descriptor=WHOLE_PAPER, text="Tone")
    assert result.outcome == ResultOutcome.passed


async def test_the_same_chapter_quoted_twice_counts_once(policy):
    # Both sentences lie before the second chapter starts.
    ext = extraction(chapter_pages=(1, 4))
    client = Client([verdict("Proficient", SENTENCES[:3])] * 2)
    result = await grade(client, descriptor=WHOLE_PAPER, text="Tone", ext=ext)
    assert result.outcome == ResultOutcome.escalated


async def test_unknown_chapters_give_no_suggestion_for_a_whole_paper_level(policy):
    client = Client([verdict("Proficient", SENTENCES[:3])] * 2)
    result = await grade(
        client, descriptor=WHOLE_PAPER, text="Tone", ext=extraction(chapter_pages=())
    )
    assert result.outcome == ResultOutcome.escalated
    assert "could not be told apart" in result.detail["reason"]


async def test_a_level_needing_outside_facts_is_still_reviewed(policy):
    rejected = Client([verdict("Proficient", [SENTENCES[0]])] * 2, status="unsupported")
    result = await grade(rejected, descriptor="The sources are peer-reviewed.", text="Sources")
    assert rejected.reviewed == ["Sources"]
    assert result.outcome == ResultOutcome.escalated
    assert result.detail["reason"].startswith(REJECTED)
    supported = Client([verdict("Proficient", [SENTENCES[0]])] * 2)
    result = await grade(supported, descriptor="The sources are peer-reviewed.", text="Sources")
    assert result.outcome == ResultOutcome.passed and result.detail["support_caution"]


async def test_a_criterion_about_one_section_does_not_get_the_chapter_rule(policy):
    client = Client([verdict("Proficient", [SENTENCES[0]])] * 2)
    text = "Bibliography: sources are listed consistently"
    ext = extraction()
    nodes = [*ext.section_tree.nodes, SectionNode(title="References", level=1, page=4)]
    ext = ext.model_copy(update={"section_tree": SectionTree(source="heuristics", nodes=nodes)})
    result = await grade(client, descriptor=WHOLE_PAPER, text=text, ext=ext)
    assert client.reviewed == [text]
    assert "chapters" not in result.detail.get("reason", "")


async def test_front_and_back_matter_are_not_chapters(policy):
    quotes = SENTENCES[:3]
    nodes = [
        SectionNode(title="Abstract", level=1, page=1),
        SectionNode(title="Chapter 1 Introduction", level=1, page=2),
        SectionNode(title="Chapter 2 Method", level=1, page=3),
        SectionNode(title="References", level=1, page=4),
    ]
    ext = extraction()
    ext = ext.model_copy(update={"section_tree": SectionTree(source="heuristics", nodes=nodes)})
    result = await grade(
        Client([verdict("Proficient", quotes)] * 2), descriptor=WHOLE_PAPER, text="Tone", ext=ext
    )
    # Page 1 is the abstract, so only two chapters are quoted.
    assert result.outcome == ResultOutcome.escalated
    assert "fewer than 3 chapters" in result.detail["reason"]


async def test_a_skipped_review_is_stored_as_not_reviewed(policy):
    client = Client([verdict("Proficient", SENTENCES[:2])] * 2)
    result = await grade(client, descriptor=WHOLE_PAPER, text="Tone")
    assert result.detail["support_check"]["status"] == "not_reviewed"
    assert result.detail["no_suggestion"] is True


async def test_an_unsure_pass_keeps_its_reasoning_and_an_outage_wins_over_it(policy):
    answers = [verdict("Proficient", [SENTENCES[0]]), verdict("uncertain", [])]
    answers[1]["verdicts"][0]["reasoning"] = "The source does not settle it."
    result = await grade(Client(answers))
    assert "The source does not settle it." in result.detail["proposed_reasoning"]


async def test_deciding_still_sends_a_whole_paper_level_to_the_review(decide):
    client = Client([verdict("Proficient", [SENTENCES[0]])] * 2)
    await grade(client, descriptor=WHOLE_PAPER, text="Tone")
    assert client.reviewed == ["Tone"]


TWO = [
    FakeCriterion(id=1, text="First", levels=scale("The topic is stated.")),
    FakeCriterion(id=2, text="Second", levels=scale("The method is described.")),
]


class PickyClient(Client):
    """Rejects the criterion named in `rejected`, supports the rest."""

    def __init__(self, grading, rejected):
        super().__init__(grading)
        self.rejected = rejected

    async def complete(self, prompt_type, prompt, *, prompt_version="unversioned", **context):
        response = await super().complete(
            prompt_type, prompt, prompt_version=prompt_version, **context
        )
        if prompt_type != "semantic_support":
            return response
        task = json.loads(prompt.split("--- TASK JSON ---\n", 1)[1])
        for item, answer in zip(task["items"], response["items"], strict=True):
            if item["criterion"] == self.rejected:
                answer["status"] = "unsupported"
                for part in answer["requirements"]:
                    part["status"] = "unsupported"
                    part["evidence_quotes"] = []
        return response


async def grade_two(rejected, monkeypatch, name):
    monkeypatch.setenv("GRADING_DECISION_POLICY", name)
    get_settings.cache_clear()
    shared = {
        "verdicts": [
            {
                "index": i,
                "verdict": "Proficient",
                "reasoning": "r",
                "evidence_quotes": [SENTENCES[0]],
            }
            for i in (0, 1)
        ]
    }
    llm = PickyClient([shared, shared], rejected)
    results = await run_semantic_checks_with_consistency(FakeSession(), 1, TWO, extraction(), llm)
    get_settings.cache_clear()
    return {r.criterion_id: r for r in results}


@pytest.mark.parametrize("name", ["decide", "suggest_supported"])
async def test_a_shared_quote_the_review_rejects_is_never_kept_with_a_caution(monkeypatch, name):
    by_id = await grade_two("Second", monkeypatch, name)
    assert by_id[1].outcome == ResultOutcome.passed
    assert by_id[2].outcome == ResultOutcome.escalated
    assert "also used for another criterion" in by_id[2].detail["reason"]
    assert "level" not in by_id[2].detail and "support_caution" not in by_id[2].detail


async def test_an_unshared_rejection_is_still_kept_with_a_caution_when_deciding(monkeypatch):
    monkeypatch.setenv("GRADING_DECISION_POLICY", "decide")
    get_settings.cache_clear()
    first = verdict("Proficient", [SENTENCES[0]])
    first["verdicts"].append(
        {"index": 1, "verdict": "Proficient", "reasoning": "r", "evidence_quotes": [SENTENCES[1]]}
    )
    llm = PickyClient([first, first], "Second")
    results = await run_semantic_checks_with_consistency(FakeSession(), 1, TWO, extraction(), llm)
    get_settings.cache_clear()
    assert [r.outcome for r in results] == [ResultOutcome.passed] * 2
    assert results[1].detail["support_caution"]
