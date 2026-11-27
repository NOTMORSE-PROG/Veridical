"""V-105: correcting a misread statistic and rechecking it, without a database.

The known answers are not authored here. GRIM and GRIMMER cases are the
rsprite2 test-suite vectors already used in test_checks_forensics_grim.py;
the p-values are the two-tailed t distribution (t(28) = 2.20 gives p = .036,
t(28) = 0.68 gives p = .502); the sums are plain arithmetic.
"""

import math

import pytest

from app.checks.forensics.correction import recheck
from app.checks.forensics.correction_inputs import (
    NOTHING_CHANGED_MESSAGE,
    SET_ASIDE_REASON,
    correctable_fields,
    load_correction_policy,
    original_restored,
    validate_correction,
    values_as_read,
)
from app.checks.forensics.extract import ReportedStat
from app.checks.forensics.sanity import evaluate_group_counts, evaluate_percentage_sums
from app.config import get_settings
from app.errors import StatCorrectionInvalidError

GRIM = {"kind": "grim_inconsistent", "n": 28, "mean": 5.19, "mean_precision": 2}
GRIMMER = {
    "kind": "grimmer_inconsistent",
    "n": 18,
    "mean": 3.44,
    "sd": 2.47,
    "mean_precision": 2,
    "sd_precision": 2,
}
P_VALUE = {
    "kind": "p_value_decision_error",
    "reported_p": 0.5,
    "computed_p": 0.0362,
    "reported_p_display": "= 0.500",
    "computed_p_display": "≈ 0.036",
    "test_type": "t",
    "test_value_display": "2.20",
    "df1": None,
    "df2": 28.0,
    "one_tailed_in_text": False,
}
PERCENT = {"kind": "percentage_sum_off", "total": 95.0, "tolerance": 1.0}
PERCENT_EXCERPT = "Male: 45%, Female: 50%"
GROUPS = {"kind": "group_count_exceeds_total", "group_sum": 70.0, "total": 60.0}
GROUPS_EXCERPT = "Control: 30, Treatment: 40; Total: 60"


def _values(detail, excerpt="", **changed):
    fields = correctable_fields(detail, excerpt)
    return validate_correction(fields, changed, values_as_read(fields))


def _keys(detail, excerpt=""):
    return [field.key for field in correctable_fields(detail, excerpt)]


def test_each_kind_offers_the_values_its_check_used():
    assert _keys(GRIM) == ["n", "mean", "mean_precision"]
    assert _keys(GRIMMER) == ["n", "mean", "mean_precision", "sd", "sd_precision"]
    # A t test has one degrees-of-freedom value; only what was stored is offered.
    assert _keys(P_VALUE) == [
        "test_value",
        "test_value_precision",
        "df2",
        "p_value",
        "p_value_precision",
    ]
    assert _keys(PERCENT, PERCENT_EXCERPT) == ["part_1", "part_2"]
    assert _keys(GROUPS, GROUPS_EXCERPT) == ["group_1", "group_2", "total"]


def test_fields_carry_the_reading_a_plain_label_and_the_range():
    n, mean, places = correctable_fields(GRIM, "")
    assert (n.label, n.value, n.value_type) == ("Sample size (n)", 28, "integer")
    assert (n.minimum, n.maximum) == (1, get_settings().forensics_grimmer_max_observations)
    assert (mean.value, mean.value_type) == (5.19, "number")
    assert (places.value, places.minimum, places.maximum) == (2, 0, 6)
    # An SD needs two observations.
    assert correctable_fields(GRIMMER, "")[0].minimum == 2
    p_fields = {field.key: field for field in correctable_fields(P_VALUE, "")}
    assert (p_fields["test_value"].value, p_fields["test_value_precision"].value) == (2.2, 2)
    assert (p_fields["p_value"].value, p_fields["p_value_precision"].value) == (0.5, 3)
    assert (p_fields["p_value"].minimum, p_fields["p_value"].maximum) == (0, 1)
    assert p_fields["df2"].exclusive_minimum is True
    part = correctable_fields(PERCENT, PERCENT_EXCERPT)[0]
    assert (part.label, part.value, part.maximum) == ("Percentage for Male", 45.0, 100.0)
    total = correctable_fields(GROUPS, GROUPS_EXCERPT)[-1]
    assert (total.label, total.value, total.value_type) == ("Stated total", 60, "integer")


@pytest.mark.parametrize(
    "detail",
    [
        None,
        {},
        {"kind": "sprite_no_distribution"},
        {"kind": "agreement_unmet"},
        # Saved without what the check needs: never a guess at a missing input.
        {"kind": "grim_inconsistent", "n": 28, "mean": 5.19},
        {"kind": "grim_inconsistent", "n": 0, "mean": 5.19, "mean_precision": 2},
        {"kind": "grimmer_inconsistent", "n": 18, "mean": 3.44, "mean_precision": 2},
        {**P_VALUE, "test_value_display": None},
        {**P_VALUE, "reported_p_display": "about .5"},
        {"kind": "percentage_sum_off", "total": 95.0},
    ],
)
def test_a_finding_without_recheckable_inputs_offers_nothing(detail):
    assert correctable_fields(detail, "n=28, M=5.19") is None


def test_an_older_sum_finding_is_read_from_its_excerpt_only_when_it_adds_up():
    assert _keys(PERCENT, PERCENT_EXCERPT) == ["part_1", "part_2"]
    # A label with its own comma and colon splits wrongly; the parts no longer
    # add up to the stored total, so the finding is left uncorrectable.
    assert correctable_fields(PERCENT, "Male, aged 18: 20: 45%, Female: 50%") is None
    assert correctable_fields({**PERCENT, "total": 96.0}, PERCENT_EXCERPT) is None
    assert correctable_fields(GROUPS, "Control: 30, Treatment: 40; Total: 61") is None
    assert correctable_fields({**GROUPS, "group_sum": 71.0}, GROUPS_EXCERPT) is None


def _stat(name, value, label, raw):
    return ReportedStat(
        kind="descriptive",
        anchor="p. 4",
        page=4,
        paragraph=None,
        source="table",
        raw_text=raw,
        table_index=0,
        stat_name=name,
        value=value,
        group_label=label,
    )


def test_new_sum_findings_keep_their_parts_for_a_later_correction():
    counts = [
        _stat("n", 30, "Control, site A: morning", "30"),
        _stat("n", 40, "Treatment", "40"),
        _stat("n", 60, "Total", "60"),
    ]
    [flag] = evaluate_group_counts(counts)
    assert flag.detail["groups"] == [
        {"label": "Control, site A: morning", "value": 30},
        {"label": "Treatment", "value": 40},
    ]
    # The stored parts are used, so a label the excerpt could not be split on
    # is still correctable.
    fields = correctable_fields(flag.detail, flag.evidence_excerpt)
    assert [field.label for field in fields] == [
        "Group size for Control, site A: morning",
        "Group size for Treatment",
        "Stated total",
    ]
    shares = [
        _stat("percentage", 45.0, "Male", "45%"),
        _stat("percentage", 50.0, "Female", "50%"),
        _stat("percentage", 100.0, "Total", "100%"),
    ]
    [flag] = evaluate_percentage_sums(shares)
    assert flag.detail["parts"] == [
        {"label": "Male", "value": 45.0},
        {"label": "Female", "value": 50.0},
    ]
    assert _keys(flag.detail, "not the excerpt") == ["part_1", "part_2"]


def test_grim_known_answers():
    # rsprite2: a mean of 5.19 cannot come from 28 integer responses; 5.21 can.
    still = recheck(GRIM, _values(GRIM, n=25))
    assert (still["state"], still["kind"]) == ("still_inconsistent", "grim_inconsistent")
    assert still["arithmetic"] == {"n": 25, "mean": 5.19, "mean_precision": 2}
    assert "n = 25" in still["summary"] and "possible rounding error or typo" in still["summary"]
    fixed = recheck(GRIM, _values(GRIM, mean=5.21))
    assert (fixed["state"], fixed["kind"]) == ("consistent", None)
    assert fixed["arithmetic"] == {"n": 28, "mean": 5.21, "mean_precision": 2}
    assert "5.21" in fixed["summary"] and "n = 28" in fixed["summary"]


def test_grim_judges_at_the_corrected_number_of_decimal_places():
    # 5.2 at one decimal is reachable with 28 responses (146/28 = 5.214...).
    assert recheck(GRIM, _values(GRIM, mean=5.2, mean_precision=1))["state"] == "consistent"


def test_grimmer_known_answers():
    # rsprite2: GRIMMER_test(3.44, 2.47, 18) is false; (5.21, 1.6, 28) is true.
    still = recheck(GRIMMER, _values(GRIMMER, sd=2.46))
    assert (still["state"], still["kind"]) == ("still_inconsistent", "grimmer_inconsistent")
    assert still["arithmetic"]["sd"] == 2.46
    fixed = recheck(GRIMMER, _values(GRIMMER, n=28, mean=5.21, sd=1.6, sd_precision=1))
    assert (fixed["state"], fixed["kind"]) == ("consistent", None)
    assert fixed["arithmetic"] == {
        "n": 28,
        "mean": 5.21,
        "mean_precision": 2,
        "sd": 1.6,
        "sd_precision": 1,
    }


def test_a_corrected_sd_row_whose_mean_is_unreachable_reports_the_mean():
    result = recheck(GRIMMER, _values(GRIMMER, n=28, mean=5.19))
    assert (result["state"], result["kind"]) == ("still_inconsistent", "grim_inconsistent")


def test_an_sd_recheck_beyond_the_work_limit_is_not_called_consistent(monkeypatch):
    monkeypatch.setenv("FORENSICS_GRIMMER_MAX_OBSERVATIONS", "20")
    get_settings.cache_clear()
    values = {"n": 28, "mean": 5.21, "mean_precision": 2, "sd": 1.6, "sd_precision": 1}
    result = recheck(GRIMMER, values)
    assert result["state"] == "not_rechecked"
    assert result["arithmetic"]["unassessed_reason"] == "observation_work_limit"


def test_p_value_known_answers():
    fixed = recheck(P_VALUE, _values(P_VALUE, p_value=0.036))
    assert (fixed["state"], fixed["kind"]) == ("consistent", None)
    assert math.isclose(fixed["arithmetic"]["computed_p"], 0.0362, abs_tol=5e-5)
    assert fixed["arithmetic"]["reported_p_display"] == "= 0.036"
    # Still off, but no longer across the significance line.
    still = recheck(P_VALUE, _values(P_VALUE, p_value=0.05, p_value_precision=2))
    assert (still["state"], still["kind"]) == ("still_inconsistent", "p_value_mismatch")
    assert still["arithmetic"]["reported_p_display"] == "= 0.05"
    assert still["arithmetic"]["computed_p_display"] == "≈ 0.04"
    assert "Possible rounding error or typo" in still["summary"]
    worse = recheck(P_VALUE, _values(P_VALUE, p_value=0.06, p_value_precision=2))
    assert (worse["state"], worse["kind"]) == ("still_inconsistent", "p_value_decision_error")
    # The statistic was the misread value: t(28) = 0.68 does give p = .500.
    statistic = recheck(P_VALUE, _values(P_VALUE, test_value=0.68))
    assert statistic["state"] == "consistent"
    assert math.isclose(statistic["arithmetic"]["computed_p"], 0.502, abs_tol=5e-4)


def test_a_test_that_cannot_be_recalculated_is_not_called_consistent():
    detail = {**P_VALUE, "test_type": "U"}
    result = recheck(detail, _values(detail, p_value=0.036))
    assert result["state"] == "not_rechecked"


def test_percentage_sum_known_answers():
    fixed = recheck(PERCENT, _values(PERCENT, PERCENT_EXCERPT, part_2=55))
    assert (fixed["state"], fixed["kind"]) == ("consistent", None)
    assert fixed["arithmetic"] == {"total": 100.0, "tolerance": 1.0}
    still = recheck(PERCENT, _values(PERCENT, PERCENT_EXCERPT, part_2=60.5))
    assert (still["state"], still["kind"]) == ("still_inconsistent", "percentage_sum_off")
    assert still["arithmetic"] == {"total": 105.5, "tolerance": 1.0}
    assert "105.5%" in still["summary"]


def test_group_count_known_answers():
    fixed = recheck(GROUPS, _values(GROUPS, GROUPS_EXCERPT, total=70))
    assert (fixed["state"], fixed["kind"]) == ("consistent", None)
    assert fixed["arithmetic"] == {"group_sum": 70, "total": 70}
    still = recheck(GROUPS, _values(GROUPS, GROUPS_EXCERPT, group_1=35))
    assert (still["state"], still["kind"]) == ("still_inconsistent", "group_count_exceeds_total")
    assert still["arithmetic"] == {"group_sum": 75, "total": 60}


def test_the_recheck_is_reproducible():
    for detail, excerpt, change in (
        (GRIM, "", {"n": 25}),
        (GRIMMER, "", {"sd": 2.46}),
        (P_VALUE, "", {"p_value": 0.036}),
        (PERCENT, PERCENT_EXCERPT, {"part_1": 50}),
        (GROUPS, GROUPS_EXCERPT, {"total": 70}),
    ):
        values = _values(detail, excerpt, **change)
        assert recheck(detail, values) == recheck(detail, dict(values))


def test_values_left_out_keep_the_original_reading():
    assert _values(GRIM, n=25) == {"n": 25, "mean": 5.19, "mean_precision": 2}
    # A whole number sent as 25.0 is the integer 25.
    assert _values(GRIM, n=25.0)["n"] == 25


def _rejected(detail, excerpt="", **changed):
    with pytest.raises(StatCorrectionInvalidError) as caught:
        _values(detail, excerpt, **changed)
    assert caught.value.code == "stat_correction_invalid"
    return {entry["field"]: entry["message"] for entry in caught.value.details["fields"]}


@pytest.mark.parametrize(
    ("detail", "excerpt", "changed", "field"),
    [
        (GRIM, "", {"n": -5}, "n"),
        (GRIM, "", {"n": 0}, "n"),
        (GRIM, "", {"n": 27.5}, "n"),
        (GRIM, "", {"n": 10**400}, "n"),
        (GRIM, "", {"mean": float("nan")}, "mean"),
        (GRIM, "", {"mean": float("inf")}, "mean"),
        (GRIM, "", {"mean": 10**400}, "mean"),
        (GRIM, "", {"mean_precision": 40}, "mean_precision"),
        (GRIM, "", {"mean": True}, "mean"),
        (GRIM, "", {"mean": "5.21"}, "mean"),
        (GRIM, "", {"sd": 1.2}, "sd"),
        (GRIMMER, "", {"n": 1}, "n"),
        (GRIMMER, "", {"sd": -0.1}, "sd"),
        (P_VALUE, "", {"p_value": 1.5}, "p_value"),
        (P_VALUE, "", {"p_value": -0.01}, "p_value"),
        (P_VALUE, "", {"df2": 0}, "df2"),
        (PERCENT, PERCENT_EXCERPT, {"part_1": 120}, "part_1"),
        (PERCENT, PERCENT_EXCERPT, {"part_3": 5}, "part_3"),
        (GROUPS, GROUPS_EXCERPT, {"group_1": -1}, "group_1"),
    ],
)
def test_an_unusable_value_is_refused_and_named(detail, excerpt, changed, field):
    assert field in _rejected(detail, excerpt, **changed)


def test_every_rejected_value_is_named_at_once():
    assert set(_rejected(GRIM, n=-1, mean=float("nan"))) == {"n", "mean"}


def test_a_value_with_more_decimals_than_stated_is_refused():
    # 5.214 cannot be a mean printed with two decimals; the places must be
    # corrected with it, or GRIM would judge a number nobody printed.
    assert "mean" in _rejected(GRIM, mean=5.214)
    assert _values(GRIM, mean=5.214, mean_precision=3)["mean_precision"] == 3
    assert "p_value" in _rejected(P_VALUE, p_value=0.0362)


def test_submitting_the_values_already_in_force_is_refused():
    assert _rejected(GRIM, n=28) == {"values": NOTHING_CHANGED_MESSAGE}
    # After a correction, the original reading is a change again (a revert).
    fields = correctable_fields(GRIM, "")
    reverted = validate_correction(fields, {}, {"n": 25, "mean": 5.19, "mean_precision": 2})
    assert reverted == values_as_read(fields)


def test_restoring_the_original_reading_repeats_the_original_finding():
    result = original_restored({**GRIM, "reason": "The original wording."})
    assert (result["state"], result["kind"]) == ("original_restored", "grim_inconsistent")
    assert result["summary"].endswith("The original wording.")
    assert result["arithmetic"] == {}


def test_wording_stays_a_possible_inconsistency_not_an_accusation():
    policy = load_correction_policy()
    texts = [SET_ASIDE_REASON, *(rule.label for rule in policy.fields.values())]
    for detail, excerpt, change in (
        (GRIM, "", {"n": 25}),
        (GRIM, "", {"mean": 5.21}),
        (GRIMMER, "", {"sd": 2.46}),
        (P_VALUE, "", {"p_value": 0.06, "p_value_precision": 2}),
        (PERCENT, PERCENT_EXCERPT, {"part_2": 60}),
        (GROUPS, GROUPS_EXCERPT, {"group_1": 35}),
    ):
        texts.append(recheck(detail, _values(detail, excerpt, **change))["summary"])
    for text in texts:
        lowered = text.casefold()
        assert not any(word in lowered for word in ("fabricat", "fake", "fraud", "falsif"))
        assert "—" not in text and "–" not in text
