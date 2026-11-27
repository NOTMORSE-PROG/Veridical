"""V-099 unit tests: scoring a check that applies several rubrics. Pure
function, no DB, hand-computed like `test_report_scoring.py`.
"""

from app.config import get_settings
from app.models.enums import FlagSeverity, ResultOutcome
from app.report.scoring import ScorableFlag, ScorableResult, score_check_run


def _legacy_composite(results: list[ScorableResult]) -> float:
    """The composite exactly as it was computed before a check could apply
    several rubrics, kept here as the reference a one-rubric check must still
    equal to the last bit."""
    counted = [r for r in results if r.score is not None]
    weight_sum = sum(r.weight for r in counted)
    raw = sum(r.weight * r.score / 100.0 for r in counted) / weight_sum * 100.0
    return max(0.0, min(100.0, raw))


GRADED = [
    # Awkward weights and scores on purpose: a change in the order of the
    # arithmetic would show up in the last digits.
    (1, 3.0, ResultOutcome.passed, 100.0),
    (2, 2.5, ResultOutcome.failed, 0.0),
    (3, 11.111, ResultOutcome.passed, 66.67),
    (4, 0.7, ResultOutcome.passed, 33.33),
    (5, 5.0, ResultOutcome.escalated, None),
]


def _results(rubric_id: int | None) -> list[ScorableResult]:
    return [
        ScorableResult(criterion_id=i, weight=w, outcome=o, score=s, rubric_id=rubric_id)
        for i, w, o, s in GRADED
    ]


def test_single_rubric_score_is_identical_to_the_score_before_multi_rubric():
    expected = _legacy_composite(_results(None))

    assert score_check_run(_results(None), [], get_settings()).composite_score == expected
    assert score_check_run(_results(42), [], get_settings()).composite_score == expected


def test_single_rubric_score_matches_the_pinned_golden_value():
    # (3*100 + 2.5*0 + 11.111*66.67 + 0.7*33.33) / 17.311, the value the
    # scoring code returned for these inputs before this change.
    assert score_check_run(_results(42), [], get_settings()).composite_score == (61.46966495292011)


def test_single_rubric_result_is_unchanged_by_the_rubric_tag():
    assert score_check_run(_results(7), [], get_settings()) == score_check_run(
        _results(None), [], get_settings()
    )


def test_two_rubrics_contribute_equally_whatever_their_weights():
    # Rubric 1: one criterion, weight 1, passed -> 100. Rubric 2: nine
    # criteria of weight 10, all failed -> 0. One pooled weighted mean would
    # give 1/91 = 1.1; each rubric counting once gives (100 + 0) / 2 = 50.
    results = [ScorableResult(1, 1.0, ResultOutcome.passed, 100.0, rubric_id=1)] + [
        ScorableResult(10 + i, 10.0, ResultOutcome.failed, 0.0, rubric_id=2) for i in range(9)
    ]
    assert score_check_run(results, [], get_settings()).composite_score == 50.0


def test_a_rubric_with_nothing_decided_is_left_out_of_the_mean_not_counted_as_zero():
    results = [
        ScorableResult(1, 1.0, ResultOutcome.passed, 90.0, rubric_id=1),
        ScorableResult(2, 1.0, ResultOutcome.escalated, None, rubric_id=2),
    ]
    assert score_check_run(results, [], get_settings()).composite_score == 90.0


def test_flag_deduction_applies_once_to_the_balanced_score_of_several_rubrics():
    results = [
        ScorableResult(1, 1.0, ResultOutcome.passed, 100.0, rubric_id=1),
        ScorableResult(2, 1.0, ResultOutcome.passed, 80.0, rubric_id=2),
    ]
    flags = [ScorableFlag(severity=FlagSeverity.low, overridden=False)]
    settings = get_settings()
    scoring = score_check_run(results, flags, settings)
    assert scoring.composite_score == 90.0 - settings.scoring_flag_deduction_low
