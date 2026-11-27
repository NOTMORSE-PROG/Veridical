"""V-099 unit tests: one report section per applied rubric, its points and
pass mark. Pure functions, no DB; hand-computed like `test_report_rating.py`.
"""

from dataclasses import dataclass, field
from decimal import Decimal

from app.config import get_settings
from app.models.enums import CriterionScope, RubricKind, RubricParseStatus
from app.report.rating import LevelledRating
from app.report.rubric_sections import (
    build_rubric_sections,
    meets_pass_mark,
    pass_mark_for,
    section_notes,
)
from app.report.schemas import CriterionResultOut

SCALE = [
    {"level": 1, "name": "Beginner", "descriptor": "...", "points": 1},
    {"level": 2, "name": "Acceptable", "descriptor": "...", "points": 2},
    {"level": 3, "name": "Proficient", "descriptor": "...", "points": 3},
    {"level": 4, "name": "Exemplary", "descriptor": "...", "points": 4},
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


def _decided(points: float) -> FakeResult:
    return FakeResult(detail={"level": {"name": "x", "ordinal": 1, "points": points}})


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


def _sections(rubrics, results):
    rows = [_row(c.id) for r in rubrics for c in r.criteria if c.id in results]
    return build_rubric_sections(rubrics, results, rows, get_settings())


def test_two_rubrics_give_two_sections_each_with_its_own_points():
    first = FakeRubric(1, "Paper rubric", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    second = FakeRubric(2, "Outcomes", [FakeCriterion(3, SCALE)], kind=RubricKind.student_outcome)
    sections = _sections([first, second], {1: _decided(4), 2: _decided(3), 3: _decided(2)})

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


def test_pass_mark_falls_back_to_the_configured_default_when_the_rubric_sets_none():
    settings = get_settings()
    assert settings.scoring_rubric_pass_mark_default == 80.0
    assert pass_mark_for(FakeRubric(1, "r", []), settings) == 80.0
    assert pass_mark_for(FakeRubric(1, "r", [], pass_mark=Decimal("75.50")), settings) == 75.5


def test_pass_mark_is_met_at_exactly_the_mark_and_not_met_below_it():
    rubric = FakeRubric(1, "r", [FakeCriterion(i, SCALE) for i in range(1, 6)])
    # 16 of 20 points is exactly 80%; 15 of 20 is 75%.
    at_mark = _sections([rubric], {i + 1: _decided(p) for i, p in enumerate([4, 4, 4, 2, 2])})
    below = _sections([rubric], {i + 1: _decided(p) for i, p in enumerate([4, 4, 4, 2, 1])})
    assert at_mark[0].rating_percent == 80.0 and at_mark[0].meets_pass_mark is True
    assert below[0].rating_percent == 75.0 and below[0].meets_pass_mark is False


def test_pass_mark_is_undetermined_until_every_levelled_paper_criterion_is_decided():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    section = _sections([rubric], {1: _decided(4), 2: FakeResult(detail={"basis": "llm"})})[0]
    assert (section.n_decided, section.n_levelled) == (1, 2)
    assert section.meets_pass_mark is None


def test_a_rating_that_only_rounds_up_to_the_pass_mark_does_not_meet_it():
    # 79.96% prints as 80.0% at one decimal; it is still below 80.
    rating = LevelledRating(
        achieved_points=79.96, max_points=100.0, rating_percent=80.0, n_decided=1, n_levelled=1
    )
    assert meets_pass_mark(rating, 80.0) is False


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
    section = _sections([rubric], {1: _decided(4)})[0]
    assert (section.achieved_points, section.max_points) == (4.0, 4.0)
    assert section.n_levelled == 1
    assert section.pending_presentation_points == 8.0
    assert section.n_presentation_criteria == 2
    assert section.meets_pass_mark is True


def test_a_rubric_of_only_presentation_criteria_has_no_rating_only_pending_points():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE, scope=CriterionScope.presentation)])
    section = _sections([rubric], {})[0]
    assert section.achieved_points is None and section.max_points is None
    assert section.rating_percent is None and section.meets_pass_mark is None
    assert section.pending_presentation_points == 4.0
    assert section.criteria == []


def test_a_rubric_without_levelled_criteria_has_no_rating_and_no_pass_mark_result():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, None)])
    section = _sections([rubric], {1: FakeResult(detail={"basis": "rule"})})[0]
    assert section.rating_percent is None and section.meets_pass_mark is None
    assert section_notes(section) == []


def test_section_notes_state_the_pass_mark_result_and_pending_presentation_points():
    rubric = FakeRubric(
        1,
        "r",
        [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE, scope=CriterionScope.presentation)],
        pass_mark=Decimal("75"),
    )
    notes = section_notes(_sections([rubric], {1: _decided(3)})[0])
    assert notes == [
        "Pass mark for this rubric: 75%. The recorded rating reaches it.",
        "Presentation criteria are graded by people at the defense, not by VERIDICAL: "
        "4 points are still pending and are not part of this rating.",
    ]


def test_section_notes_say_not_yet_determined_while_a_criterion_is_undecided():
    rubric = FakeRubric(1, "r", [FakeCriterion(1, SCALE), FakeCriterion(2, SCALE)])
    notes = section_notes(_sections([rubric], {1: _decided(4)})[0])
    assert notes == [
        "Pass mark for this rubric: 80%. Not yet determined, because 1 of 2 levelled "
        "criteria have no recorded grade."
    ]
