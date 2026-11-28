"""V-103: the panel's arithmetic and what a stored result proposes, without
a database."""

from decimal import Decimal
from fractions import Fraction

from app.panel.comparison import reaches, rounded, summarize
from app.panel.prefill import ai_proposal, instructor_level, snapshot_confidence
from app.report.schemas import RubricLevelOut

SCALE = [
    RubricLevelOut(level=1, name="Beginning", descriptor="", points=1),
    RubricLevelOut(level=2, name="Developing", descriptor="", points=2),
    RubricLevelOut(level=3, name="Proficient", descriptor="", points=3),
    RubricLevelOut(level=4, name="Exemplary", descriptor="", points=4),
]


def _stored(name: str) -> dict:
    return {"name": name, "ordinal": 0, "points": 0.0, "max_points": 4.0}


def test_summary_of_no_sheets_states_nothing():
    summary = summarize([], Decimal(4), 0.25)
    assert (summary.n, summary.mean, summary.spread, summary.disagreement) == (0, None, None, False)


def test_one_sheet_has_a_mean_and_no_spread():
    summary = summarize([Decimal(3)], Decimal(4), 0.25)
    assert summary.mean == 3 and summary.spread is None and summary.disagreement is False


def test_disagreement_is_a_spread_above_the_share_of_top_points():
    assert summarize([Decimal(3), Decimal(2)], Decimal(4), 0.25).disagreement is False
    assert summarize([Decimal(3), Decimal(1)], Decimal(4), 0.25).disagreement is True
    assert summarize([Decimal(3), Decimal(2)], Decimal(4), 0.2).disagreement is True


def test_mean_is_exact_and_rounded_half_up():
    summary = summarize([Decimal(1), Decimal(2), Decimal(2)], Decimal(4), 0.25)
    assert summary.mean == Fraction(5, 3)
    assert rounded(summary.mean, 2) == 1.67
    assert rounded(Fraction(5, 8), 2) == 0.63
    assert rounded(None, 2) is None


def test_pass_mark_is_compared_in_exact_fractions():
    # 29 of 50 is 58 percent exactly; floating point would make it 57.999...
    assert reaches(Fraction(29), Decimal(50), Decimal(58)) is True
    assert reaches(Fraction(28), Decimal(50), Decimal(58)) is False
    assert reaches(Fraction(0), Decimal(0), Decimal(58)) is None


def test_a_decided_result_proposes_its_level_with_a_snapshot():
    detail = {
        "reasoning": "Why.",
        "evidence": [{"quote": "q", "anchor": "p. 1"}, {"quote": 3}],
        "level": _stored("Proficient"),
        "ai_suggestion": {"anything": ["kept", "as", "is"]},
    }
    proposal = ai_proposal(detail, "passed", SCALE)
    assert (proposal.level_name, proposal.points) == ("Proficient", Decimal(3))
    assert proposal.snapshot["evidence"] == [{"quote": "q", "anchor": "p. 1"}]
    assert proposal.snapshot["ai_suggestion"] == {"anything": ["kept", "as", "is"]}
    assert proposal.snapshot["level"]["ordinal"] == 3


def test_undecided_results_propose_nothing():
    assert ai_proposal({"proposed_level": _stored("Proficient")}, "escalated", SCALE) is None
    assert ai_proposal({"level": _stored("Proficient")}, "not_applicable", SCALE) is None
    assert ai_proposal(None, None, SCALE) is None
    # A stored level that is not on the criterion's scale today.
    assert ai_proposal({"level": _stored("Outstanding")}, "passed", SCALE) is None


def test_after_an_instructor_regrade_the_systems_own_level_is_still_proposed():
    detail = {
        "level": _stored("Exemplary"),
        "original_result": {"outcome": "passed", "level": _stored("Developing")},
        "resolution": {"type": "mark_level"},
    }
    assert ai_proposal(detail, "passed", SCALE).level_name == "Developing"
    assert instructor_level(detail, SCALE).name == "Exemplary"
    escalated_then_set = {
        "level": _stored("Exemplary"),
        "original_result": {"outcome": "escalated", "level": None},
        "resolution": {"type": "mark_level"},
    }
    assert ai_proposal(escalated_then_set, "passed", SCALE) is None
    assert instructor_level({"level": _stored("Exemplary")}, SCALE) is None


def test_a_decided_proposal_is_marked_decided():
    proposal = ai_proposal({"level": _stored("Proficient")}, "passed", SCALE)
    assert proposal.confidence == "decided" and proposal.decided
    assert "confidence" not in proposal.snapshot
    assert snapshot_confidence("Proficient", proposal.snapshot) == "decided"
    # Rows stored before the strength existed read as decided.
    assert snapshot_confidence("Proficient", {"reasoning": "Why."}) == "decided"
    assert snapshot_confidence(None, None) is None


def test_an_escalated_result_with_an_agreed_level_is_an_unsure_reference():
    detail = {"verdict": "Developing", "reasoning": "Some of it.", "evidence": []}
    proposal = ai_proposal(detail, "escalated", SCALE)
    assert (proposal.level_name, proposal.points) == ("Developing", Decimal(2))
    assert proposal.confidence == "unsure" and not proposal.decided
    assert proposal.snapshot["confidence"] == "unsure"
    assert proposal.snapshot["reasoning"] == "Some of it."
    assert snapshot_confidence("Developing", proposal.snapshot) == "unsure"
    # A stored name split by extraction spacing still matches, as in the
    # instructor's accept action; anything else does not.
    assert ai_proposal({"verdict": "Devel oping"}, "escalated", SCALE).level_name == "Developing"
    assert ai_proposal({"verdict": "developing"}, "escalated", SCALE) is None


def test_unusable_verdicts_give_no_reference():
    base = {"verdict": "Developing"}
    assert ai_proposal({**base, "verdict_unrecognized": True}, "escalated", SCALE) is None
    assert ai_proposal({**base, "support_withheld": True}, "escalated", SCALE) is None
    assert ai_proposal({"verdict": "Outstanding"}, "escalated", SCALE) is None
    # Never graded at all: nothing to show.
    assert ai_proposal(base, "quota_exhausted", SCALE) is None
    assert ai_proposal(base, "api_down", SCALE) is None


def test_text_addressed_to_the_grader_is_named_beside_the_reference():
    # The instructor's screen still offers this verdict, with a warning; the
    # sheet shows it as unsure and says why.
    detail = {"verdict": "Developing", "injection_suspected": True}
    proposal = ai_proposal(detail, "escalated", SCALE)
    assert proposal.confidence == "unsure"
    assert proposal.snapshot["unsure_reason"] == "injection_suspected"
    plain = ai_proposal({"verdict": "Developing"}, "escalated", SCALE)
    assert "unsure_reason" not in plain.snapshot


def test_an_escalated_result_the_instructor_resolved_keeps_its_unsure_reference():
    detail = {
        "verdict": "Proficient",
        "level": _stored("Exemplary"),
        "original_result": {"outcome": "escalated", "score": None, "level": None},
        "resolution": {"type": "mark_level", "ai_majority_verdict": "Proficient"},
    }
    proposal = ai_proposal(detail, "passed", SCALE)
    assert (proposal.level_name, proposal.confidence) == ("Proficient", "unsure")


def _tip_scale() -> list[RubricLevelOut]:
    from tests.test_checks_consistency import TIP_SCALE

    return [RubricLevelOut(**level) for level in TIP_SCALE]


async def _grade_disagreement():
    from tests.test_checks_consistency import _verdict_response
    from tests.test_grading_decision_policy import _grade

    result, _ = await _grade(
        [
            _verdict_response("Proficient"),
            _verdict_response("Acceptable"),
            _verdict_response("Proficient"),
        ]
    )
    return result


async def test_escalate_policy_disagreement_reaches_the_sheet_as_unsure(monkeypatch):
    from app.config import get_settings

    monkeypatch.setenv("GRADING_DECISION_POLICY", "escalate")
    get_settings.cache_clear()
    try:
        result = await _grade_disagreement()
    finally:
        get_settings.cache_clear()
    assert result.outcome.value == "escalated"
    proposal = ai_proposal(result.detail, result.outcome.value, _tip_scale())
    assert (proposal.level_name, proposal.confidence) == ("Proficient", "unsure")


async def test_decide_policy_disagreement_reaches_the_sheet_as_decided(monkeypatch):
    from app.config import get_settings

    monkeypatch.setenv("GRADING_DECISION_POLICY", "decide")
    get_settings.cache_clear()
    try:
        result = await _grade_disagreement()
    finally:
        get_settings.cache_clear()
    assert result.outcome.value == "passed"
    proposal = ai_proposal(result.detail, result.outcome.value, _tip_scale())
    assert (proposal.level_name, proposal.confidence) == ("Proficient", "decided")


def test_evidence_callers_must_name_the_audience_and_a_link_only_gets_public():
    import inspect

    import pytest

    from app.report import evidence_service

    for builder in (evidence_service.get_evidence_manifest, evidence_service.get_evidence_page):
        assert inspect.signature(builder).parameters["audience"].default is inspect.Parameter.empty
    with pytest.raises(ValueError):
        evidence_service._check_audience("link-token", "private")
    evidence_service._check_audience("link-token", "public")
    evidence_service._check_audience(None, "private")
