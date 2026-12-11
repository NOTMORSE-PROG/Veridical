"""V-101 unit tests: points per Student Outcome across the applied rubrics.
Pure functions, no database; numbers worked by hand like
`test_rubric_sections.py`, whose fakes this file reuses."""

from app.models.enums import CriterionScope
from app.report.so_rollup import OutcomeTag, build_so_rollup, rollup_notes, so_rollup_copy
from tests.test_rubric_sections import (
    SCALE,
    FakeCriterion,
    FakeRubric,
    _automatic,
    _by_instructor,
)


def _tag(outcome_id: int, code: str, *, set_id: int = 1, position: int | None = None):
    return OutcomeTag(
        so_set_id=set_id,
        so_set_title=f"Set {set_id}",
        outcome_id=outcome_id,
        code=code,
        title=f"Outcome {code}",
        order=(set_id, outcome_id if position is None else position, code),
    )


SO1 = _tag(101, "SO1")
SO2 = _tag(102, "SO2")


def _rubrics():
    paper = FakeRubric(
        1,
        "Paper rubric",
        [
            FakeCriterion(1, SCALE),
            FakeCriterion(2, SCALE),
            FakeCriterion(3, SCALE, scope=CriterionScope.presentation),
            FakeCriterion(4, None),
        ],
    )
    outcomes = FakeRubric(2, "Outcomes rubric", [FakeCriterion(5, SCALE), FakeCriterion(6, SCALE)])
    return [paper, outcomes]


def test_an_outcome_sums_its_tagged_criteria_across_two_rubrics():
    results = {1: _by_instructor(4), 2: _by_instructor(3), 5: _by_instructor(2)}
    tags = {1: [SO1], 5: [SO1], 2: [SO2]}

    rollup = build_so_rollup(_rubrics(), results, tags, decision_recorded=False)

    by_code = {row.code: row for row in rollup.rows}
    # SO1: criterion 1 (4 of 4) and criterion 5 (2 of 4).
    assert (by_code["SO1"].achieved_points, by_code["SO1"].max_points) == (6.0, 8.0)
    assert by_code["SO1"].rating_percent == 75.0
    assert [(r.position, r.title) for r in by_code["SO1"].contributing_rubrics] == [
        (0, "Paper rubric"),
        (1, "Outcomes rubric"),
    ]
    assert (by_code["SO2"].achieved_points, by_code["SO2"].max_points) == (3.0, 4.0)
    assert [r.position for r in by_code["SO2"].contributing_rubrics] == [0]


def test_rows_follow_set_then_outcome_order():
    late_set = _tag(1, "Z9", set_id=9, position=0)
    tags = {1: [late_set], 2: [_tag(50, "B", position=1)], 5: [_tag(60, "A", position=0)]}

    rollup = build_so_rollup(_rubrics(), {}, tags, decision_recorded=False)

    assert [row.code for row in rollup.rows] == ["A", "B", "Z9"]


def test_a_criterion_tagged_with_two_outcomes_counts_in_both_and_the_report_says_so():
    results = {1: _by_instructor(4), 2: _by_instructor(1)}
    tags = {1: [SO1, SO2], 2: [SO2]}

    rollup = build_so_rollup(_rubrics(), results, tags, decision_recorded=False)

    by_code = {row.code: row for row in rollup.rows}
    assert (by_code["SO1"].achieved_points, by_code["SO1"].max_points) == (4.0, 4.0)
    assert (by_code["SO2"].achieved_points, by_code["SO2"].max_points) == (5.0, 8.0)
    assert (by_code["SO1"].n_criteria, by_code["SO1"].n_shared_criteria) == (1, 1)
    assert (by_code["SO2"].n_criteria, by_code["SO2"].n_shared_criteria) == (2, 1)
    assert rollup.note == so_rollup_copy()["shared_criteria_note"]


def test_no_note_when_every_criterion_counts_toward_one_outcome():
    rollup = build_so_rollup(_rubrics(), {}, {1: [SO1], 2: [SO2]}, decision_recorded=False)

    assert rollup.note is None


def test_untagged_applied_criteria_are_counted_and_appear_under_no_outcome():
    rollup = build_so_rollup(_rubrics(), {}, {1: [SO1]}, decision_recorded=False)

    # Six applied criteria, one tagged.
    assert rollup.untagged_criteria == 5
    assert [row.code for row in rollup.rows] == ["SO1"]


def test_no_tags_at_all_gives_an_empty_rollup():
    rollup = build_so_rollup(_rubrics(), {1: _automatic(4)}, {}, decision_recorded=False)

    assert rollup.rows == []
    assert rollup.note is None
    assert rollup.untagged_criteria == 6


def test_automatic_levels_are_labelled_as_suggested_never_as_recorded():
    results = {1: _automatic(4), 5: _by_instructor(2)}

    rollup = build_so_rollup(_rubrics(), results, {1: [SO1], 5: [SO1]}, decision_recorded=False)

    row = rollup.rows[0]
    assert row.rating_basis == "automatic"
    assert row.rating_basis_label.startswith("Suggested points")
    assert not hasattr(row, "meets_pass_mark")


def test_levels_set_by_the_instructor_are_recorded():
    results = {1: _by_instructor(4), 5: _by_instructor(2)}

    rollup = build_so_rollup(_rubrics(), results, {1: [SO1], 5: [SO1]}, decision_recorded=False)

    assert rollup.rows[0].rating_basis == "recorded"
    assert rollup.rows[0].rating_basis_label == "Recorded points"


def test_a_recorded_decision_makes_automatic_levels_recorded():
    results = {1: _automatic(4)}

    rollup = build_so_rollup(_rubrics(), results, {1: [SO1]}, decision_recorded=True)

    assert rollup.rows[0].rating_basis == "recorded"


def test_an_undecided_criterion_counts_in_the_possible_points_only():
    rollup = build_so_rollup(
        _rubrics(), {1: _by_instructor(4)}, {1: [SO1], 2: [SO1]}, decision_recorded=False
    )

    row = rollup.rows[0]
    assert (row.achieved_points, row.max_points) == (4.0, 8.0)
    assert (row.n_decided, row.n_levelled) == (1, 2)


def test_presentation_points_are_pending_and_not_in_the_rating():
    rollup = build_so_rollup(
        _rubrics(), {1: _by_instructor(3)}, {1: [SO1], 3: [SO1]}, decision_recorded=False
    )

    row = rollup.rows[0]
    assert (row.achieved_points, row.max_points) == (3.0, 4.0)
    assert row.pending_presentation_points == 4.0
    assert row.n_criteria == 2


def test_an_outcome_with_only_pass_fail_criteria_shows_no_points():
    rollup = build_so_rollup(_rubrics(), {}, {4: [SO1]}, decision_recorded=False)

    row = rollup.rows[0]
    assert row.max_points is None
    assert row.rating_percent is None
    assert row.rating_basis is None
    assert row.n_criteria == 1


def test_printed_notes_name_the_untagged_count_and_the_shared_note():
    class Report:
        so_tags_refreshed_note = None
        so_rollup = []
        so_untagged_criteria = 1
        so_rollup_note = "Shared."

    assert rollup_notes(Report()) == [
        so_rollup_copy()["untagged_one"].format(count=1),
        "Shared.",
    ]


def test_points_from_a_reported_only_rubric_are_marked_on_the_row():
    rubrics = _rubrics()
    results = {1: _by_instructor(4), 5: _by_instructor(2)}

    rollup = build_so_rollup(
        rubrics, results, {1: [SO1], 5: [SO1], 2: [SO2]}, decision_recorded=False, reported_only={2}
    )

    by_code = {row.code: row for row in rollup.rows}
    assert [r.counts_toward_readiness for r in by_code["SO1"].contributing_rubrics] == [
        True,
        False,
    ]
    # The note names the set as well as the code, since two sets can share a code.
    assert by_code["SO1"].reported_only_note == so_rollup_copy()["reported_only_note"].format(
        code="SO1", set_title=by_code["SO1"].so_set_title, titles="Outcomes rubric"
    )
    assert f"SO1 ({by_code['SO1'].so_set_title}) includes" in by_code["SO1"].reported_only_note
    assert by_code["SO2"].reported_only_note is None


def test_the_share_of_points_carries_its_plain_label():
    rollup = build_so_rollup(
        _rubrics(), {1: _by_instructor(2)}, {1: [SO1]}, decision_recorded=False
    )

    assert rollup.rows[0].rating_percent == 50.0
    assert rollup.rows[0].rating_percent_label == "Share of possible points"


def test_an_outcome_removed_since_the_copy_was_taken_is_still_shown_by_code():
    gone = OutcomeTag(
        so_set_id=1,
        so_set_title="Set 1",
        outcome_id=None,
        code="OLD",
        title="Old",
        order=(1, 0, "OLD"),
    )

    rollup = build_so_rollup(_rubrics(), {}, {1: [gone]}, decision_recorded=False)

    assert [(row.code, row.outcome_id) for row in rollup.rows] == [("OLD", None)]


def test_refreshed_note_only_when_the_refresh_came_after_the_decision():
    from datetime import UTC, datetime

    from app.report.so_rollup import refreshed_note

    decided = datetime(2026, 11, 20, tzinfo=UTC)
    later = datetime(2026, 11, 28, 9, tzinfo=UTC)

    assert refreshed_note(None, decided) is None
    assert refreshed_note(later, None) is None
    assert refreshed_note(decided, later) is None
    assert "refreshed on 2026-11-28, after the panel chair recorded the result" in refreshed_note(
        later, decided
    )
