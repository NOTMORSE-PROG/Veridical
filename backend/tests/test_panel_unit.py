"""V-103: the panel's arithmetic and what a stored result proposes, without
a database."""

from decimal import Decimal
from fractions import Fraction

from app.panel.comparison import reaches, rounded, summarize
from app.panel.prefill import ai_proposal, instructor_level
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
