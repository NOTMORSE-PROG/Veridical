"""V-033 tests: sanity checks — percentages summing to ~100% and group
counts not exceeding a stated total (ticket AC #4: "Percent-sum violation
beyond tolerance → low-severity flag"; boundary tests at 99.9%/100.4%)."""

from app.checks.forensics.extract import ReportedStat, extract_descriptive_stats
from app.checks.forensics.keywords import load_keywords
from app.checks.forensics.sanity import (
    GROUP_COUNT_EXCEEDS_TOTAL_WORDING,
    PERCENT_SUM_WORDING,
    evaluate_group_counts,
    evaluate_percentage_sums,
)
from app.ingest.schemas import TableBlock
from app.models.enums import FlagSeverity


def _pct(value, raw, *, anchor="p. 10", group_label="A", table_index=None):
    return ReportedStat(
        table_index=table_index,
        kind="descriptive",
        anchor=anchor,
        page=10,
        paragraph=None,
        source="table",
        raw_text=raw,
        stat_name="percentage",
        value=value,
        group_label=group_label,
    )


def _n(value, raw, *, anchor="p. 10", group_label="A"):
    return ReportedStat(
        kind="descriptive",
        anchor=anchor,
        page=10,
        paragraph=None,
        source="table",
        raw_text=raw,
        stat_name="n",
        value=value,
        group_label=group_label,
    )


# --- percentage sums ---------------------------------------------------------


def test_percentages_summing_to_exactly_100_no_flag():
    stats = [_pct(40.0, "40", group_label="A"), _pct(60.0, "60", group_label="B")]
    assert evaluate_percentage_sums(stats) == []


def test_percentages_within_tolerance_no_flag():
    """Boundary: 99.9% and 100.4% (ticket's own named boundary values)
    both sit inside the default 1.0pt tolerance."""
    assert evaluate_percentage_sums([_pct(49.9, "49.9"), _pct(50.0, "50.0")]) == []  # 99.9%
    assert evaluate_percentage_sums([_pct(50.2, "50.2"), _pct(50.2, "50.2")]) == []  # 100.4%


def test_percentages_beyond_tolerance_flagged_low_severity():
    stats = [
        _pct(40.0, "40", group_label="A"),
        _pct(55.0, "55", group_label="B"),
        _pct(100.0, "100", group_label="Total"),
    ]
    flags = evaluate_percentage_sums(stats)
    assert len(flags) == 1
    assert flags[0].severity == FlagSeverity.low
    assert flags[0].detail["kind"] == "percentage_sum_off"
    assert flags[0].detail["total"] == 95.0
    # Two whole-percent shares allow one point; a Total of 100 adds nothing.
    assert flags[0].detail["tolerance"] == 1.0
    expected = PERCENT_SUM_WORDING.format(total=95.0, whole=100.0, tolerance=1.0)
    assert flags[0].detail["reason"] == expected
    assert "not 100% (rounding can explain a difference of up to 1 pt)" in expected


def test_single_percentage_alone_not_flagged():
    """One percentage says nothing about 'sums to 100' — never a false
    positive from an incomplete table read."""
    assert evaluate_percentage_sums([_pct(45.0, "45")]) == []


def test_low_confidence_percentages_excluded():
    stats = [
        ReportedStat(
            kind="descriptive",
            anchor="p. 1",
            page=1,
            paragraph=None,
            source="image_table",
            raw_text="40",
            stat_name="percentage",
            value=40.0,
            low_confidence=True,
            group_label="A",
        ),
        ReportedStat(
            kind="descriptive",
            anchor="p. 1",
            page=1,
            paragraph=None,
            source="image_table",
            raw_text="50",
            stat_name="percentage",
            value=50.0,
            low_confidence=True,
            group_label="B",
        ),
    ]
    assert evaluate_percentage_sums(stats) == []


def test_different_tables_evaluated_independently():
    stats = [
        _pct(40.0, "40", anchor="p. 1", group_label="A"),
        _pct(60.0, "60", anchor="p. 1", group_label="B"),  # sums to 100, fine
        _pct(40.0, "40", anchor="p. 2", group_label="C"),
        _pct(55.0, "55", anchor="p. 2", group_label="D"),  # sums to 95, off
        _pct(100.0, "100", anchor="p. 2", group_label="Total"),
    ]
    flags = evaluate_percentage_sums(stats)
    assert len(flags) == 1
    assert flags[0].page_anchor == "p. 2"


def test_two_tables_on_one_page_are_not_summed_together():
    stats = [
        _pct(60.0, "60", group_label="A", table_index=0),
        _pct(40.0, "40", group_label="B", table_index=0),
        _pct(70.0, "70", group_label="C", table_index=1),
        _pct(30.0, "30", group_label="D", table_index=1),
    ]
    assert evaluate_percentage_sums(stats) == []


_COMPLETE = "Respondents (complete distribution, mutually exclusive)"


def _table_stats(rows, *, caption=None):
    table = TableBlock(page=31, rows=rows, caption=caption)
    return table, extract_descriptive_stats([table])


def test_independent_rates_over_100_are_not_a_distribution():
    # Penetration per 100 people: a mobile rate above 100% is ordinary.
    table, stats = _table_stats(
        [["Indicator", "%"], ["Telephones", "16%"], ["Mobile", "195 %"], ["Internet Users", "44%"]]
    )
    assert evaluate_percentage_sums(stats, tables=[table]) == []


def test_rates_that_stay_under_100_without_a_cue_are_not_summed():
    table, stats = _table_stats([["Programme", "%"], ["BSIT", "35%"], ["BSCS", "20%"]])
    assert evaluate_percentage_sums(stats, tables=[table]) == []


def test_rate_header_blocks_the_check_even_near_100():
    table, stats = _table_stats([["Pass rate by programme", "%"], ["BSIT", "55%"], ["BSCS", "40%"]])
    assert evaluate_percentage_sums(stats, tables=[table]) == []


def test_distribution_with_frequencies_summing_to_104_is_flagged():
    table, stats = _table_stats(
        [
            ["Response", "f", "%"],
            ["Strongly agree", "10", "29%"],
            ["Agree", "10", "25%"],
            ["Disagree", "10", "25%"],
            ["Strongly disagree", "10", "25%"],
            ["Total", "40", "100%"],
        ]
    )
    flags = evaluate_percentage_sums(stats, tables=[table])
    assert len(flags) == 1 and flags[0].detail["total"] == 104.0


def test_frequencies_alone_cannot_establish_an_exhaustive_distribution():
    table, stats = _table_stats(
        [
            ["Year level", "f", "%"],
            ["First", "10", "10%"],
            ["Second", "20", "20%"],
            ["Third", "30", "30%"],
            ["Fourth", "40", "30%"],
        ]
    )
    # Matching most frequencies does not establish that no category was omitted.
    records = []
    flags = evaluate_percentage_sums(stats, tables=[table], assessment_records=records)
    assert not flags and records[0]["state"] == "unassessed"


def test_independent_rates_stay_silent_in_the_reviewed_shapes():
    cases = [
        # no cue, sum 150, an Overall row holding an average rate
        [["Programme", "%"], ["BSIT", "60%"], ["BSCS", "50%"], ["Overall", "40%"]],
        # plural cue word
        [["Pass rates by programme", "%"], ["BSIT", "55%"], ["BSCS", "40%"]],
        # per-section totals are not one distribution
        [["Item", "%"], ["A", "60%"], ["Total", "100%"], ["B", "70%"], ["Total", "100%"]],
        # a coincidence on one row of an N table
        [["Group", "N", "%"], ["X", "50", "50%"], ["Y", "50", "95%"]],
    ]
    for rows in cases:
        table, stats = _table_stats(rows)
        assert evaluate_percentage_sums(stats, tables=[table]) == [], rows


def test_a_decorated_total_label_still_counts_as_a_total_row():
    table, stats = _table_stats(
        [["Sex", "%"], ["Male", "30%"], ["Female", "50%"], ["Total (n=120):", "100%"]]
    )
    assert len(evaluate_percentage_sums(stats, tables=[table])) == 1


def test_a_total_row_makes_the_sum_checkable_and_is_not_counted_twice():
    table, stats = _table_stats(
        [["Sex", "%"], ["Male", "30%"], ["Female", "50%"], ["Total", "100%"]]
    )
    flags = evaluate_percentage_sums(stats, tables=[table])
    assert len(flags) == 1 and flags[0].detail["total"] == 80.0
    correct, ok = _table_stats(
        [["Sex", "%"], ["Male", "40%"], ["Female", "60%"], ["Total", "100%"]]
    )
    assert evaluate_percentage_sums(ok, tables=[correct]) == []


# --- group counts vs stated total -------------------------------------------


def test_group_counts_matching_total_no_flag():
    keywords = load_keywords()
    stats = [
        _n(30.0, "30", group_label="Control"),
        _n(30.0, "30", group_label="Treatment"),
        _n(60.0, "60", group_label="Total"),
    ]
    assert evaluate_group_counts(stats, keywords) == []


def test_group_counts_exceeding_total_flagged_low_severity():
    keywords = load_keywords()
    stats = [
        _n(40.0, "40", group_label="Control"),
        _n(40.0, "40", group_label="Treatment"),
        _n(60.0, "60", group_label="Total"),
    ]
    flags = evaluate_group_counts(stats, keywords)
    assert len(flags) == 1
    assert flags[0].severity == FlagSeverity.low
    assert flags[0].detail["kind"] == "group_count_exceeds_total"
    expected = GROUP_COUNT_EXCEEDS_TOTAL_WORDING.format(group_sum=80, total=60)
    assert flags[0].detail["reason"] == expected


def test_no_total_row_no_flag():
    """No stated total to compare against — never guessed."""
    stats = [_n(30.0, "30", group_label="Control"), _n(30.0, "30", group_label="Treatment")]
    assert evaluate_group_counts(stats, load_keywords()) == []


def test_single_group_with_total_not_flagged():
    """Only one real group plus a total isn't a 'do groups sum to total'
    scenario worth checking."""
    stats = [_n(30.0, "30", group_label="Control"), _n(30.0, "30", group_label="Total")]
    assert evaluate_group_counts(stats, load_keywords()) == []


def test_wording_never_uses_accusatory_language():
    for wording in (
        PERCENT_SUM_WORDING.format(total=90, whole=100, tolerance=1.0),
        GROUP_COUNT_EXCEEDS_TOTAL_WORDING.format(group_sum=1, total=1),
    ):
        lowered = wording.lower()
        assert "fake" not in lowered
        assert "fabricat" not in lowered
        assert "cheat" not in lowered


# --- rounding allowance and the table's own whole ----------------------------


def _round_half_up(value: float, places: int) -> float:
    from decimal import ROUND_HALF_UP, Decimal

    step = Decimal(1).scaleb(-places)
    return float(Decimal(repr(value)).quantize(step, rounding=ROUND_HALF_UP))


def _distribution_table(
    counts, places, *, half_up, total_row=True, shift_first=0.0, exact_sum=False
):
    n = sum(counts)
    shares = [
        _round_half_up(100 * c / n, places) if half_up else round(100 * c / n, places)
        for c in counts
    ]
    if exact_sum:
        # As if the author forced the column to 100 on the last row.
        shares[-1] = round(shares[-1] + 100 - sum(shares), places)
    shares[0] += shift_first
    rows = [["Response", "f", "%"]]
    rows += [
        [f"Option {i}", str(c), f"{s:.{places}f}%"]
        for i, (c, s) in enumerate(zip(counts, shares, strict=True))
    ]
    if total_row:
        rows.append(["Total", str(n), "100%" if places == 0 else f"{100:.{places}f}%"])
    return _table_stats(rows), sum(shares)


def test_rounding_allowance_grows_with_categories_and_coarser_precision():
    from app.checks.forensics.percentage_policy import load_percentage_policy
    from app.checks.forensics.sanity import rounding_allowance

    policy = load_percentage_policy()
    assert rounding_allowance(["25%"] * 4, None, policy) == 2.0
    assert rounding_allowance(["10%"] * 7, "100%", policy) == 3.5
    # A printed Total below 100 is itself rounded, so it adds its half unit.
    assert rounding_allowance(["10.0"] * 30, "93.5", policy) == 1.55
    # One-decimal shares stay at the old 1-point floor: the rule never narrows it.
    assert rounding_allowance(["12.5"] * 6, "100.0", policy) == 1.0
    assert rounding_allowance(["12.5", "30"], None, policy) == 1.0


def test_correctly_rounded_distributions_never_flag_from_rounding_alone():
    import random

    rng = random.Random(20261203)
    old_rule_flags = 0
    for _ in range(3000):
        k = rng.randint(2, 10)
        n = rng.randint(k + 5, 400)
        cuts = sorted(rng.sample(range(1, n), k - 1))
        counts = [b - a for a, b in zip([0, *cuts], [*cuts, n], strict=True)]
        places = rng.choice((0, 0, 1))
        half_up = rng.random() < 0.5
        (table, stats), printed_sum = _distribution_table(counts, places, half_up=half_up)
        assert evaluate_percentage_sums(stats, tables=[table]) == [], table.rows
        old_rule_flags += abs(printed_sum - 100) > 1.0
    # The draw does reach sums the old flat 1-point tolerance would have flagged.
    assert old_rule_flags > 0


def test_a_distribution_off_by_four_points_is_still_flagged():
    import random

    rng = random.Random(4)
    for k in range(3, 8):
        n = rng.randint(40, 200)
        cuts = sorted(rng.sample(range(1, n), k - 1))
        counts = [b - a for a, b in zip([0, *cuts], [*cuts, n], strict=True)]
        for shift in (4.0, -4.0):
            (table, stats), _ = _distribution_table(
                counts, 0, half_up=True, shift_first=shift, exact_sum=True
            )
            flags = evaluate_percentage_sums(stats, tables=[table])
            assert len(flags) == 1, (k, shift, table.rows)
            assert abs(flags[0].detail["total"] - 100) == 4
            assert flags[0].detail["tolerance"] == 0.5 * k


def test_a_total_row_below_100_alone_does_not_become_the_whole():
    # Shares of 48, 48 and 0 under a printed Total of 96 still miss 100: the
    # Total row does not excuse them unless a Missing row makes up the rest.
    table, stats = _table_stats(
        [
            ["Response", "f", "%"],
            ["A", "48", "48"],
            ["B", "48", "48"],
            ["C", "4", "0"],
            ["Total", "100", "96"],
        ]
    )
    [flag] = evaluate_percentage_sums(stats, tables=[table])
    assert (flag.detail["total"], flag.detail["whole"]) == (96.0, 100.0)
    assert "sum to 96.0%, not 100%" in flag.detail["reason"]


# A valid subtotal followed by its Missing row, with the overall Total line
# cut off (a page break), in the layout statistics packages print.
_SUBTOTAL_THEN_MISSING = [
    ["", "", "Frequency", "Percent"],
    ["Valid", "Agree", "15", "45.5"],
    ["", "Disagree", "15", "45.5"],
    ["", "Total", "30", "90.9"],
    ["Missing", "System", "3", "9.1"],
]


def test_answered_shares_are_compared_with_a_valid_subtotal_its_missing_row_accounts_for():
    table, stats = _table_stats(_SUBTOTAL_THEN_MISSING, caption=_COMPLETE)
    records = []
    assert evaluate_percentage_sums(stats, tables=[table], assessment_records=records) == []
    assert records[0]["state"] == "assessed"
    assert (records[0]["whole"], records[0]["whole_basis"]) == (90.9, "valid_subtotal")

    rows = [row[:] for row in _SUBTOTAL_THEN_MISSING]
    rows[1][3] = "49.5"
    table, stats = _table_stats(rows, caption=_COMPLETE)
    [flag] = evaluate_percentage_sums(stats, tables=[table])
    assert (flag.detail["total"], flag.detail["whole"]) == (95.0, 90.9)
    reason = flag.detail["reason"]
    assert "not the 90.9% the table itself gives as its valid subtotal" in reason
    assert "Missing row" in reason and "possible rounding error" in reason.lower()


def test_a_subtotal_the_missing_row_does_not_make_up_to_100_is_not_used():
    rows = [row[:] for row in _SUBTOTAL_THEN_MISSING]
    rows[4][3] = "2.0"  # 90.9 + 2.0 leaves 7.1 unaccounted for
    table, stats = _table_stats(rows, caption=_COMPLETE)
    [flag] = evaluate_percentage_sums(stats, tables=[table])
    assert flag.detail["whole"] == 100.0 and flag.detail["whole_basis"] == "total_row"


def test_subtotal_then_missing_raises_no_group_size_finding():
    table, stats = _table_stats(_SUBTOTAL_THEN_MISSING)
    # The Missing row is not a group, so 15 + 15 is held to the subtotal of 30.
    assert evaluate_group_counts(stats, tables=[table]) == []


def test_group_sizes_with_several_total_rows_are_left_unassessed():
    rows = [
        ["", "", "Frequency", "Percent"],
        ["Valid", "Agree", "15", "45.5"],
        ["", "Disagree", "15", "45.5"],
        ["", "Total", "30", "90.9"],
        ["Missing", "System", "3", "9.1"],
        ["Total", "", "33", "100.0"],
    ]
    table, stats = _table_stats(rows)
    records = []
    assert evaluate_group_counts(stats, tables=[table], assessment_records=records) == []
    assert records == [
        {"table_index": 0, "anchor": "p. 31", "state": "unassessed", "reason": "multiple_totals"}
    ]


def test_group_sizes_of_two_tables_on_one_page_are_not_added_together():
    first = TableBlock(page=7, rows=[["Group", "n"], ["A", "10"], ["B", "20"], ["Total", "30"]])
    second = TableBlock(page=7, rows=[["Group", "n"], ["C", "5"], ["D", "5"], ["Total", "10"]])
    stats = extract_descriptive_stats([first, second])
    assert evaluate_group_counts(stats, tables=[first, second]) == []
    over = TableBlock(page=7, rows=[["Group", "n"], ["C", "8"], ["D", "5"], ["Total", "10"]])
    stats = extract_descriptive_stats([first, over])
    [flag] = evaluate_group_counts(stats, tables=[first, over])
    assert flag.detail["group_sum"] == 13 and flag.detail["total"] == 10


def test_twenty_whole_percent_rows_summing_to_92_are_flagged():
    rows = [["Response", "f", "%"], *[[f"R{i}", "1", "5"] for i in range(18)]]
    rows += [["R18", "1", "2"], ["R19", "1", "0"], ["Total", "20", "100"]]
    table, stats = _table_stats(rows)
    [flag] = evaluate_percentage_sums(stats, tables=[table])
    assert flag.detail["total"] == 92.0 and flag.detail["tolerance"] == 7.5


def test_an_override_policy_file_without_the_newer_keys_still_loads(tmp_path):
    import json

    from app.checks.forensics.percentage_policy import _DEFAULT_FILE, load_percentage_policy

    raw = json.loads(_DEFAULT_FILE.read_text(encoding="utf-8"))
    for key in (
        "rounding_unit_fraction",
        "minimum_allowance_points",
        "maximum_allowance_points",
        "missing_row_labels",
    ):
        raw.pop(key)
    path = tmp_path / "policy.json"
    path.write_text(json.dumps(raw), encoding="utf-8")
    policy = load_percentage_policy(path)
    assert (policy.rounding_unit_fraction, policy.minimum_allowance_points) == (0.5, 1.0)
    assert policy.missing_row_labels == frozenset()


def test_a_recheck_holds_corrected_parts_to_the_recorded_whole():
    from app.checks.forensics.correction import recheck

    detail = {
        "kind": "percentage_sum_off",
        "total": 97.5,
        "whole": 93.5,
        "tolerance": 1.0,
        "whole_basis": "valid_subtotal",
    }
    fixed = recheck(detail, {"part_1": 40.5, "part_2": 28.8, "part_3": 24.2})
    assert fixed["state"] == "consistent"
    # The allowance is in points, the whole is the table's own subtotal.
    assert "within 1 pt of the 93.5% the table gives as its valid subtotal" in fixed["summary"]
    still = recheck(detail, {"part_1": 44.5, "part_2": 28.8, "part_3": 24.2})
    assert "not the 93.5% the table itself gives as its valid subtotal" in still["summary"]


# --- frequency tables with a title line above the header ----------------------
# Statistics-package frequency output: the question as a title line, the
# header on the next row with a second header line under it, the category
# label in the second column, and Valid/Missing in the first. Invented values.

_FREQUENCY_WITH_MISSING = [
    ["How long has the office used the system?", "", "", "", "", "", ""],
    ["", "", "Frequency", "Percent", "Valid Percent", "Cumulative", ""],
    ["", "", "", "", "", "Percent", ""],
    ["", "Less than a year", "12", "30.0", "34.3", "34.3", ""],
    ["Valid", "1-3 years", "15", "37.5", "42.9", "77.1", ""],
    ["", "More than 3 years", "8", "20.0", "22.9", "100.0", ""],
    ["", "Total", "35", "87.5", "100.0", "", ""],
    ["Missing", "System", "5", "12.5", "", "", ""],
    ["Total", "", "40", "100.0", "", "", ""],
]
_FREQUENCY_COMPLETE = [
    ["Do you use the mobile app?", "", "", "", "", ""],
    ["", "", "Frequency", "Percent", "Valid Percent", "Cumulative"],
    ["", "", "", "", "", "Percent"],
    ["", "no", "14", "35.0", "35.0", "35.0"],
    ["Valid", "yes", "26", "65.0", "65.0", "100.0"],
    ["", "Total", "40", "100.0", "100.0", ""],
]


def test_one_title_line_is_allowed_by_the_packaged_keywords():
    # One line is what a statistics-package frequency table needs; more would
    # only widen the room for mistaking a caption or a data row for a title.
    assert load_keywords().max_title_rows_above_header == 1


def test_title_line_frequency_tables_are_not_read_with_the_switch_off():
    import dataclasses

    keywords = dataclasses.replace(load_keywords(), max_title_rows_above_header=0)
    table = TableBlock(page=40, rows=_FREQUENCY_COMPLETE)
    assert extract_descriptive_stats([table], keywords) == []


def test_title_line_frequency_table_is_read_with_its_own_labels():
    table = TableBlock(page=40, rows=_FREQUENCY_COMPLETE)
    stats = extract_descriptive_stats([table])
    shares = [(s.stub_label, s.raw_text) for s in stats if s.stat_name == "percentage"]
    assert shares == [("no", "35.0"), ("Valid", "65.0"), ("Total", "100.0")]
    records = []
    flags = evaluate_percentage_sums(stats, tables=[table], assessment_records=records)
    assert flags == [] and records[0]["state"] == "assessed"
    counts = []
    assert evaluate_group_counts(stats, tables=[table], assessment_records=counts) == []
    assert counts[0]["state"] == "assessed"


def test_title_line_frequency_table_with_missing_answers_stays_quiet():
    table = TableBlock(page=41, rows=_FREQUENCY_WITH_MISSING)
    stats = extract_descriptive_stats([table])
    records = []
    flags = evaluate_percentage_sums(stats, tables=[table], assessment_records=records)
    # The answered Total (87.5) and the overall Total (100.0) are nested
    # wholes; the check does not guess which parts belong to which.
    assert flags == []
    assert records[0]["reason"] == "multiple_totals"
    counts = []
    assert evaluate_group_counts(stats, tables=[table], assessment_records=counts) == []
    assert counts[0]["reason"] == "multiple_totals"


def test_title_line_frequency_table_that_does_not_add_up_is_still_flagged():
    rows = [list(row) for row in _FREQUENCY_COMPLETE]
    rows[3] = ["", "no", "18", "45.0", "45.0", "45.0"]
    table = TableBlock(page=42, rows=rows)
    stats = extract_descriptive_stats([table])
    [share_flag] = evaluate_percentage_sums(stats, tables=[table])
    assert "sum to 110.0%" in share_flag.detail["reason"]
    [count_flag] = evaluate_group_counts(stats, tables=[table])
    assert "sum to 44 but the stated total is 40" in count_flag.detail["reason"]


def test_title_line_merged_across_the_grid_counts_as_one_title():
    # A merged title cell can come out repeated in every column it spans.
    rows = [list(row) for row in _FREQUENCY_COMPLETE]
    rows[0] = ["Do you use the mobile app?"] * 6
    stats = extract_descriptive_stats([TableBlock(page=40, rows=rows)])
    assert [s.raw_text for s in stats if s.stat_name == "n"] == ["14", "26", "40"]


def test_caption_with_a_number_above_the_header_is_not_taken_as_a_title():
    rows = [list(row) for row in _FREQUENCY_COMPLETE]
    rows[0] = ["Table 4.2 Respondents by age", "", "", "", "", ""]
    assert extract_descriptive_stats([TableBlock(page=40, rows=rows)]) == []


def test_title_line_must_be_followed_by_the_header_itself():
    # A data row between the title and the header: nothing is read rather
    # than guessing where the header is.
    rows = [list(row) for row in _FREQUENCY_COMPLETE]
    rows.insert(1, ["", "maybe", "3", "7.5", "7.5", "7.5"])
    assert extract_descriptive_stats([TableBlock(page=40, rows=rows)]) == []
    # Nor a second line of words in two different cells.
    rows = [list(row) for row in _FREQUENCY_COMPLETE]
    rows.insert(1, ["Asked of all offices", "Second wave", "", "", "", ""])
    assert extract_descriptive_stats([TableBlock(page=40, rows=rows)]) == []


def test_two_title_lines_are_more_than_the_packaged_limit():
    rows = [list(row) for row in _FREQUENCY_COMPLETE]
    rows.insert(0, ["Section B. Use of the system", "", "", "", "", ""])
    assert extract_descriptive_stats([TableBlock(page=40, rows=rows)]) == []


def test_a_real_header_in_the_first_row_stays_the_header_above_a_row_of_words():
    table = TableBlock(
        page=43,
        rows=[
            ["Group", "N", "Mean", "SD"],
            ["(office type)", "persons", "points", "points"],
            ["Control", "10", "3.40", "0.50"],
            ["Treatment", "12", "3.50", "0.40"],
            ["Total", "22", "", ""],
        ],
    )
    stats = extract_descriptive_stats([table])
    read = [(s.stat_name, s.group_label, s.raw_text) for s in stats]
    assert ("mean", "Control", "3.40") in read and ("n", "Treatment", "12") in read
    assert evaluate_group_counts(stats, tables=[table]) == []


def test_blank_mean_cells_on_the_total_row_do_not_block_the_group_size_check():
    table, stats = _table_stats(
        [
            ["Group", "N", "Mean", "SD"],
            ["Control", "10", "3.40", "0.50"],
            ["Treatment", "12", "3.50", "0.40"],
            ["Total", "20", "", ""],
        ]
    )
    [flag] = evaluate_group_counts(stats, tables=[table])
    assert "sum to 22 but the stated total is 20" in flag.detail["reason"]


def test_group_sizes_across_sub_heading_blocks_are_left_unassessed():
    table, stats = _table_stats(
        [
            ["Group", "N"],
            ["First year", ""],
            ["Male", "10"],
            ["Female", "12"],
            ["Second year", ""],
            ["Male", "11"],
            ["Female", "13"],
            ["Total", "24"],
        ]
    )
    records = []
    assert evaluate_group_counts(stats, tables=[table], assessment_records=records) == []
    assert records[0]["reason"] == "several_blocks"
