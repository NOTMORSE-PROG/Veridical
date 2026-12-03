"""F6 scoring credits a finding only to the plant it is about, and scores a bare
table the checks are meant to leave alone as its own outcome."""

import math
import random
from types import SimpleNamespace

from tools.accuracy.lanes.f6 import (
    CONTROL_TYPES,
    DECLARED_TYPES,
    ERROR_TYPES,
    PER_TYPE,
    _grim_table,
    _percent_table,
    build_cases,
    declared_control_passed,
    left_unassessed_as_designed,
    match_findings,
    table_assessed,
    unassessed_reason,
)


def _flag(kind, page, excerpt):
    return SimpleNamespace(
        detail={"kind": kind}, page_anchor=f"p. {page}", evidence_excerpt=excerpt, severity="low"
    )


def _plant(kind, page, token):
    return {"type": kind, "page": page, "token": token, "split": "holdout"}


def test_a_false_alarm_on_a_control_is_not_matched_when_an_error_shares_the_copy():
    plants = [_plant("p_nongross", 10, "t(40) = 2.10"), _plant("p_correct", 20, "t(50) = 1.20")]
    fresh = [
        _flag("p_value_mismatch", 10, "t(40) = 2.10, p = .010"),
        _flag("p_value_mismatch", 20, "t(50) = 1.20, p = .235"),
    ]
    records, matched = match_findings(plants, fresh)
    assert matched == {0}
    assert [r["detected"] for r in records] == [True, True]  # the control drew an alarm


def test_a_gross_error_needs_the_decision_error_finding():
    plants = [_plant("p_gross", 10, "r(135) = .15")]
    weaker = [_flag("p_value_mismatch", 10, "r(135) = .15, p = .030")]
    records, matched = match_findings(plants, weaker)
    assert records[0]["detected"] is False
    assert matched == {0}, "the weaker finding still names a real error"
    records, _ = match_findings(plants, [_flag("p_value_decision_error", 10, "r(135) = .15")])
    assert records[0]["detected"] is True


def _table_plant(kind, page, token, index):
    return {**_plant(kind, page, token), "table_index": index}


def test_a_finding_on_an_undeclared_table_is_a_false_alarm_not_a_catch():
    plants = [_table_plant("grim_impossible_undeclared", 10, "M=4.46", 0)]
    fresh = [_flag("grim_inconsistent", 10, "n=31, M=4.46 (Students)")]
    records, matched = match_findings(plants, fresh)
    assert matched == set()
    record = {**records[0], "unassessed_reason": "integer_granularity_unassessed"}
    assert left_unassessed_as_designed(record, "integer_granularity_unassessed") is False


def test_an_undeclared_table_left_unassessed_for_the_expected_reason_is_as_designed():
    plant = _table_plant("percent_sum_off_undeclared", 12, "Strongly agree", 3)
    coverage = {
        "percentage_assessments": [
            {"table_index": 2, "state": "assessed", "reason": None},
            {"table_index": 3, "state": "unassessed", "reason": "distribution_not_established"},
        ]
    }
    records, _ = match_findings([plant], [])
    record = {**records[0], "unassessed_reason": unassessed_reason(plant, coverage)}
    assert record["unassessed_reason"] == "distribution_not_established"
    assert left_unassessed_as_designed(record, "distribution_not_established") is True
    assert left_unassessed_as_designed(record, "integer_granularity_unassessed") is False


def test_an_assessed_or_excluded_table_is_not_counted_as_unassessed():
    plant = _table_plant("grim_possible_undeclared", 8, "M=3.10", 1)
    excluded = {"table_mean_applicability": {1: {"state": "excluded", "reason": "weighted"}}}
    eligible = {"table_mean_applicability": {1: {"state": "eligible", "reason": None}}}
    assert unassessed_reason(plant, excluded) is None
    assert unassessed_reason(plant, eligible) is None
    unassessed = {
        "table_mean_applicability": {
            1: {"state": "unassessed", "reason": "integer_granularity_unassessed"}
        }
    }
    assert unassessed_reason(plant, unassessed) == "integer_granularity_unassessed"


def test_declared_tables_carry_the_configured_declaration_and_bare_ones_do_not():
    grim = {"extra_columns": [["Response unit", "integer"], ["Number of items", "1"]]}
    rows, token = _grim_table(random.Random(1), "grim_impossible", grim)
    assert rows[0][-2:] == ["Response unit", "Number of items"]
    assert all(row[-2:] == ["integer", "1"] for row in rows[1:])
    bare, bare_token = _grim_table(random.Random(1), "grim_impossible")
    assert bare == [row[:3] for row in rows] and bare_token == token

    percent = {"total_row": ["Total", "{total}", "100%"]}
    rows, _ = _percent_table(random.Random(2), "percent_sum_off", percent)
    parts = rows[1:-1]
    assert rows[-1] == ["Total", str(sum(int(r[1]) for r in parts)), "100%"]
    assert sum(int(r[2].rstrip("%")) for r in parts) == 104


def test_declared_plants_leave_the_original_cases_untouched():
    config = {
        "seed": 7,
        "dev_only_hosts": [],
        "declared_plants": {"seed": 11, "per_type": 2},
    }
    ctx = SimpleNamespace(
        seed=7,
        hosts=lambda: {"a": None, "b": None},
        lane_config=lambda lane: config,
    )
    copies = build_cases(ctx)
    original_count = math.ceil((len(ERROR_TYPES) + len(CONTROL_TYPES)) * PER_TYPE / 3)
    original = copies[:original_count]
    planted = [t for c in original for t in c["types"]]
    assert sorted({t for t in planted if t.startswith("p_")}) == [
        "p_correct",
        "p_gross",
        "p_nongross",
    ]
    assert all(t.endswith("_undeclared") for t in planted if t.startswith(("grim", "percent")))
    declared = [t for c in copies[len(original) :] for t in c["types"]]
    assert sorted(declared) == sorted(t for t in DECLARED_TYPES for _ in range(2))
    config["declared_plants"]["seed"] = 12
    assert build_cases(ctx)[: len(original)] == original


def test_a_declared_control_passes_only_when_it_was_assessed_and_stayed_silent():
    plant = _table_plant("grim_possible", 14, "M=3.20", 0)
    eligible = {"table_mean_applicability": {0: {"state": "eligible", "reason": None}}}
    unassessed = {
        "table_mean_applicability": {
            0: {"state": "unassessed", "reason": "integer_granularity_unassessed"}
        }
    }
    records, _ = match_findings([plant], [])
    silent = records[0]
    assert declared_control_passed({**silent, "assessed": table_assessed(plant, eligible)})
    assert not declared_control_passed({**silent, "assessed": table_assessed(plant, unassessed)})
    alarmed, _ = match_findings([plant], [_flag("grim_inconsistent", 14, "n=20, M=3.20")])
    assert not declared_control_passed({**alarmed[0], "assessed": True})

    percent = _table_plant("percent_sum_ok", 20, "Strongly agree", 2)
    coverage = {"percentage_assessments": [{"table_index": 2, "state": "assessed"}]}
    assert table_assessed(percent, coverage) is True
    assert table_assessed(percent, {"percentage_assessments": []}) is False
