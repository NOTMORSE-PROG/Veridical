"""V-099 unit tests: one report section per applied rubric, its points and
pass mark. Pure functions, no DB; hand-computed like `test_report_rating.py`.
"""

from dataclasses import dataclass, field
from decimal import Decimal

import pytest

from app.config import get_settings
from app.models.enums import CriterionScope, RubricKind, RubricParseStatus
from app.pipeline.applied_rubrics import effective_pass_mark
from app.report.rubric_sections import (
    build_rubric_sections,
    reaches_pass_mark,
    readiness_basis_statement,
    section_notes,
)
from app.report.schemas import CriterionResultOut

SCALE = [
    {"level": 1, "name": "Beginner", "descriptor": "...", "points": 1},
    {"level": 2, "name": "Acceptable", "descriptor": "...", "points": 2},
    {"level": 3, "name": "Proficient", "descriptor": "...", "points": 3},
    {"level": 4, "name": "Exemplary", "descriptor": "...", "points": 4},
]


def _scale(top: float) -> list[dict]:
    return [
        {"level": 1, "name": "Low", "descriptor": "...", "points": 0},
        {"level": 2, "name": "High", "descriptor": "...", "points": top},
    ]


@dataclass
class FakeCriterion:
    id: int
    levels: list[dict] | None = None
    scope: CriterionScope = CriterionScope.paper


@dataclass
class FakeRubric:
    id: int
    title: str
    criteria: list[FakeCriterion]
    kind: RubricKind = RubricKind.general
    pass_mark: Decimal | None = None
    is_active: bool = True
    parse_status: RubricParseStatus = RubricParseStatus.parsed


@dataclass
class FakeResult:
    detail: dict | None = field(default=None)


def _automatic(points: float) -> FakeResult:
    """A level the automatic grading chose; no person has confirmed it."""
    return FakeResult(detail={"level": {"name": "x", "ordinal": 1, "points": points}})


def _by_instructor(points: float) -> FakeResult:
    """A level the instructor set."""
    return FakeResult(
        detail={
            "level": {"name": "x", "ordinal": 1, "points": points},
            "resolution": {"type": "mark_level", "reason": "Read it myself."},
        }
    )


def _row(criterion_id: int) -> CriterionResultOut:
    return CriterionResultOut(
        check_result_id=criterion_id,
        criterion_id=criterion_id,
        text=f"Criterion {criterion_id}",
        type="semantic",
        weight=1.0,
        weight_importance="medium",
        kind="semantic",
        outcome="passed",
        score=None,
        basis=None,
        anchor=None,
        reasoning=None,
        reason=None,
        evidence=[],
        resolution=None,
    )


def _sections(rubrics, results, **kwargs):
    rows = [_row(c.id) for r in rubrics for c in r.criteria if c.id in results]
    return build_rubric_sections(rubrics, results, rows, get_settings(), **kwargs)


def test_two_rubrics_give_two_sections_each_with_its_own_points():
    first = FakeRubric(1, "Paper rubric", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    second = FakeRubric(2, "Outcomes", [FakeCriterion(3, SCALE)], kind=RubricKind.student_outcome)
    sections = _sections([first, second], {1: _automatic(4), 2: _automatic(3), 3: _automatic(2)})

    assert [(s.rubric_id, s.position, s.kind) for s in sections] == [
        (1, 0, "general"),
        (2, 1, "student_outcome"),
    ]
    assert (sections[0].achieved_points, sections[0].max_points) == (7.0, 8.0)
    assert sections[0].rating_percent == 87.5
    assert (sections[1].achieved_points, sections[1].max_points) == (2.0, 4.0)
    assert sections[1].rating_percent == 50.0
    assert [row.criterion_id for row in sections[0].criteria] == [1, 2]
    assert [row.criterion_id for row in sections[1].criteria] == [3]


# --- who stands behind the points ---------------------------------------------


def test_points_from_automatic_grades_alone_give_no_pass_mark_result():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    section = _sections([rubric], {1: _automatic(4), 2: _automatic(4)})[0]

    assert section.rating_basis == "automatic"
    assert section.rating_basis_label == (
        "Suggested points from the system's automatic grades; "
        "the panel's scores are the official points"
    )
    assert section.meets_pass_mark is None
    assert section.provisional_meets_pass_mark is True


def test_one_unconfirmed_level_keeps_the_whole_rubric_automatic():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    section = _sections([rubric], {1: _by_instructor(4), 2: _automatic(1)})[0]

    assert section.rating_basis == "automatic"
    assert section.meets_pass_mark is None
    assert section.provisional_meets_pass_mark is False


def test_levels_all_set_by_the_instructor_are_recorded_points_with_a_result():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    section = _sections([rubric], {1: _by_instructor(4), 2: _by_instructor(4)})[0]

    assert section.rating_basis == "recorded"
    assert section.rating_basis_label == "Recorded points"
    assert section.meets_pass_mark is True
    assert section.provisional_meets_pass_mark is None


def test_a_recorded_final_decision_makes_automatic_levels_recorded_points():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    section = _sections([rubric], {1: _automatic(1), 2: _automatic(1)}, decision_recorded=True)[0]

    assert section.rating_basis == "recorded"
    assert section.meets_pass_mark is False
    assert section.provisional_meets_pass_mark is None


def test_no_result_of_either_kind_while_a_levelled_criterion_is_undecided():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    results = {1: _by_instructor(4), 2: FakeResult(detail={"basis": "llm"})}

    for decided in (False, True):
        section = _sections([rubric], results, decision_recorded=decided)[0]
        assert (section.n_decided, section.n_levelled) == (1, 2)
        assert section.meets_pass_mark is None
        assert section.provisional_meets_pass_mark is None


# --- the pass mark itself --------------------------------------------------------


def test_pass_mark_today_is_the_rubrics_own_or_the_configured_default():
    settings = get_settings()
    assert settings.scoring_rubric_pass_mark_default == 80.0
    assert effective_pass_mark(FakeRubric(1, "r", []), settings) == Decimal("80.0")
    own = FakeRubric(1, "r", [], pass_mark=Decimal("75.50"))
    assert effective_pass_mark(own, settings) == Decimal("75.50")


def test_section_uses_the_pass_mark_written_down_when_the_check_started():
    # The rubric says 90 today; the check was started when it said 60.
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE)], pass_mark=Decimal("90"))
    section = _sections([rubric], {1: _by_instructor(3)}, pass_marks={1: Decimal("60.00")})[0]

    assert section.pass_mark == 60.0
    assert section.meets_pass_mark is True


def test_section_without_a_written_down_pass_mark_uses_the_rubrics_current_one():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE)], pass_mark=Decimal("90"))
    section = _sections([rubric], {1: _by_instructor(3)})[0]

    assert section.pass_mark == 90.0
    assert section.meets_pass_mark is False


@pytest.mark.parametrize(
    ("achieved", "possible", "pass_mark", "expected"),
    [
        # 29/50 is 58% exactly; in floating point it is 57.99999999999999.
        (29, 50, "58", True),
        (57, 100, "57", True),
        (16, 20, "80", True),
        (15, 20, "80", False),
        # 79.96% prints as 80.0% at one decimal; it is still below 80.
        (79.96, 100, "80", False),
        (79.5, 100, "79.50", True),
        (79.49, 100, "79.50", False),
    ],
)
def test_pass_mark_is_compared_exactly_at_the_boundary(achieved, possible, pass_mark, expected):
    criterion = FakeCriterion(1, _scale(possible))
    reached = reaches_pass_mark([criterion], {1: _automatic(achieved)}, Decimal(pass_mark))
    assert reached is expected


def test_a_boundary_rating_is_reported_as_met_in_the_section():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, _scale(50))], pass_mark=Decimal("58"))
    section = _sections([rubric], {1: _by_instructor(29)})[0]

    assert section.rating_percent == 58.0
    assert section.meets_pass_mark is True


# --- presentation criteria and rubrics without points ------------------------


def test_presentation_criteria_are_reported_as_pending_points_outside_the_rating():
    rubric = FakeRubric(
        1,
        "r",
        [
            FakeCriterion(1, SCALE),
            FakeCriterion(2, SCALE, scope=CriterionScope.presentation),
            FakeCriterion(3, SCALE, scope=CriterionScope.presentation),
        ],
    )
    section = _sections([rubric], {1: _by_instructor(4)})[0]
    assert (section.achieved_points, section.max_points) == (4.0, 4.0)
    assert section.n_levelled == 1
    assert section.pending_presentation_points == 8.0
    assert section.n_presentation_criteria == 2
    assert section.meets_pass_mark is True


def test_a_rubric_of_only_presentation_criteria_has_no_rating_only_pending_points():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE, scope=CriterionScope.presentation)])
    section = _sections([rubric], {})[0]
    assert section.achieved_points is None and section.max_points is None
    assert section.rating_percent is None and section.rating_basis is None
    assert section.meets_pass_mark is None and section.provisional_meets_pass_mark is None
    assert section.pending_presentation_points == 4.0
    assert section.criteria == []


def test_a_rubric_without_levelled_criteria_has_no_rating_and_no_pass_mark_result():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, None)])
    section = _sections([rubric], {1: FakeResult(detail={"basis": "rule"})})[0]
    assert section.rating_percent is None and section.meets_pass_mark is None
    assert section_notes(section) == []


# --- printed wording -------------------------------------------------------------


def test_notes_for_recorded_points_state_the_result_and_the_pending_presentation():
    rubric = FakeRubric(
        1,
        "r",
        [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE, scope=CriterionScope.presentation)],
        pass_mark=Decimal("75"),
    )
    notes = section_notes(_sections([rubric], {1: _by_instructor(3)})[0])
    assert notes == [
        "Recorded points.",
        "Pass mark for this rubric: 75 out of 100 (3 of 4 points). The recorded points reach it.",
        "Presentation criteria are graded by people at the defense, not by VERIDICAL: "
        "4 points are still pending and are not part of this rating.",
    ]


def test_notes_for_automatic_points_never_say_met_or_not_met():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE)])
    for points in (4, 1):
        notes = section_notes(_sections([rubric], {1: _automatic(points)})[0])
        assert notes == [
            "Suggested points from the system's automatic grades; "
            "the panel's scores are the official points.",
            "Pass mark for this rubric: 80 out of 100 (3.2 of 4 points). No result is stated "
            "until the panel has scored the criteria and its chair has recorded the result.",
        ]


def test_notes_use_the_singular_for_one_undecided_criterion():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    notes = section_notes(_sections([rubric], {1: _by_instructor(4)})[0])
    assert notes[-1] == (
        "Pass mark for this rubric: 80 out of 100 (6.4 of 8 points). Not yet determined, "
        "because 1 of 2 levelled "
        "criteria has no suggested grade yet."
    )


def test_notes_use_the_plural_for_several_undecided_criteria():
    rubric = FakeRubric(1, "r", [FakeCriterion(i, SCALE) for i in (1, 2, 3)])
    notes = section_notes(_sections([rubric], {1: _by_instructor(4)})[0])
    assert notes[-1] == (
        "Pass mark for this rubric: 80 out of 100 (9.6 of 12 points). Not yet determined, "
        "because 2 of 3 levelled "
        "criteria have no suggested grade yet."
    )


def test_notes_count_one_presentation_criterion_without_points_in_the_singular():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, None, scope=CriterionScope.presentation)])
    assert section_notes(_sections([rubric], {})[0]) == [
        "This rubric has 1 presentation criterion. It is graded by people at the defense, "
        "not by VERIDICAL."
    ]


# --- which rubrics the band is based on ---------------------------------------


def test_sections_carry_each_rubrics_role_and_keep_a_full_section_for_reported_only():
    paper = FakeRubric(1, "Paper", [FakeCriterion(1, SCALE)])
    outcomes = FakeRubric(2, "Outcomes", [FakeCriterion(2, SCALE)])
    sections = _sections(
        [paper, outcomes], {1: _by_instructor(4), 2: _by_instructor(1)}, reported_only={2}
    )

    assert [s.counts_toward_readiness for s in sections] == [True, False]
    assert (sections[1].achieved_points, sections[1].max_points) == (1.0, 4.0)
    assert sections[1].meets_pass_mark is False


def test_basis_statement_names_the_counting_and_the_reported_only_rubrics():
    rubrics = [
        FakeRubric(1, "Paper", [FakeCriterion(1, SCALE)]),
        FakeRubric(2, "Outcomes A", [FakeCriterion(2, SCALE)]),
        FakeRubric(3, "Outcomes B", [FakeCriterion(3, SCALE)]),
    ]
    sections = _sections(rubrics, {}, reported_only={2, 3})

    assert readiness_basis_statement(sections) == (
        "The readiness band is based on: Paper. "
        "Reported only, not part of the readiness band: Outcomes A; Outcomes B."
    )


def test_basis_statement_with_every_rubric_counting_names_only_those():
    rubrics = [FakeRubric(1, "Paper", []), FakeRubric(2, "Outcomes", [])]
    assert readiness_basis_statement(_sections(rubrics, {})) == (
        "The readiness band is based on: Paper; Outcomes."
    )


def test_a_single_rubric_has_no_basis_statement():
    assert readiness_basis_statement(_sections([FakeRubric(1, "Paper", [])], {})) is None


def test_grade_state_says_confirmed_or_proposed_in_one_vocabulary():
    from types import SimpleNamespace

    from app.models.enums import ResultOutcome
    from app.report.rubric_sections import grade_state

    def row(outcome, **detail):
        return SimpleNamespace(outcome=ResultOutcome(outcome), detail=detail)

    assert (
        grade_state(row("passed", resolution={"type": "mark_level"}), decision_recorded=False)
        == "confirmed"
    )
    assert grade_state(row("passed"), decision_recorded=True) == "confirmed"
    assert grade_state(row("passed"), decision_recorded=False) == "proposed"
    assert grade_state(row("escalated", level={"points": 2}), decision_recorded=False) == "proposed"
    assert (
        grade_state(row("escalated", verdict="Developing"), decision_recorded=False) == "proposed"
    )
    assert (
        grade_state(
            row("escalated", verdict="x", verdict_unrecognized=True), decision_recorded=False
        )
        is None
    )
    assert (
        grade_state(
            row("escalated", proposed_verdict="x", support_withheld=True), decision_recorded=False
        )
        is None
    )
    assert grade_state(row("quota_exhausted"), decision_recorded=False) is None


def test_a_share_of_points_prints_as_a_whole_number():
    from app.report.export import whole_out_of_100

    assert whole_out_of_100(42.857) == "43"
    assert whole_out_of_100(42.5) == "43"
    assert whole_out_of_100(75.0) == "75"
