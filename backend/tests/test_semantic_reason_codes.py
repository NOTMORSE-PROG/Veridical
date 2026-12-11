"""A criterion left ungraded says why with a stable code. Rows saved when a quote
used for another criterion was refused still read as such."""

from app.checks.consistency import run_semantic_checks_with_consistency
from app.models.enums import ResultOutcome
from tests.test_checks_consistency import FakeCriterion, FakeSession, ScriptedLLM, _extraction

SENTENCE = "The methodology is described in detail."


def _verdicts(*items):
    return {
        "verdicts": [
            {"index": index, "verdict": "pass", "reasoning": "r", "evidence_quotes": [quote]}
            for index, quote in items
        ]
    }


def _single(quote):
    return _verdicts((0, quote))


async def test_a_quote_shared_by_two_criteria_is_not_an_escalation():
    criteria = [FakeCriterion(id=1, text="Methods"), FakeCriterion(id=2, text="Design")]
    llm = ScriptedLLM([_verdicts((0, SENTENCE), (1, SENTENCE))] * 2)
    results = await run_semantic_checks_with_consistency(
        FakeSession(), 1, criteria, _extraction(), llm
    )
    assert [result.outcome for result in results] == [ResultOutcome.passed] * 2


async def test_a_quote_missing_from_the_source_is_coded_as_not_located():
    missing = "A sentence that never appears in this manuscript at all."
    llm = ScriptedLLM([_single(missing), _single(missing), _single(missing), _single(missing)])
    [result] = await run_semantic_checks_with_consistency(
        FakeSession(), 1, [FakeCriterion(id=1, text="Methods")], _extraction(), llm
    )
    assert result.outcome == ResultOutcome.escalated
    assert result.detail["reason_codes"] == ["evidence_not_located"]


def test_the_escalated_criterion_card_carries_the_codes():
    from app.checks.escalation import EscalatedItem
    from app.report.service import _to_escalated_out

    item = EscalatedItem(
        check_result_id=1,
        criterion_id=2,
        criterion_text="Design",
        weight=1.0,
        agreement=0.0,
        votes=[None, None],
        reason="Every quoted piece of evidence for this criterion was already used.",
        detail={"reason_codes": ["evidence_already_used"]},
        review_reason="low_confidence",
    )
    assert _to_escalated_out(item).reason_codes == ["evidence_already_used"]
    older = EscalatedItem(**{**item.__dict__, "detail": {}})
    assert _to_escalated_out(older).reason_codes is None
