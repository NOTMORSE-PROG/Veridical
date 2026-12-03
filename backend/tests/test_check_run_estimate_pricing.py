"""What one rubric is priced at before a check starts, with the settings
pinned so the numbers can be read off the measured defaults: two grading
passes, one evidence support call per batch, 0.45 extra calls per criterion
for re-asks and tie-breaks, rounded up per batch, and at worst one evidence
re-ask per batch."""

from types import SimpleNamespace

import pytest

from app.config import get_settings
from app.models.enums import CriterionScope, CriterionType
from app.pipeline.service import _predicted_grading, _upload_image_allowance

SCALE = [
    {"level": 1, "label": "Low", "descriptor": "Missing."},
    {"level": 2, "label": "High", "descriptor": "Present."},
]


def _settings(**overrides):
    pinned = {
        "check_run_estimate_grading_passes": 2,
        "check_run_estimate_support_calls_per_batch": 1,
        "check_run_estimate_extra_calls_per_criterion": 0.45,
        "semantic_batch_max_criteria": 20,
        "semantic_batch_validation_attempts": 2,
        "semantic_item_recovery_max_criteria": 20,
        "semantic_support_reask_max_calls": 1,
        "level_explanation_enabled": True,
        "level_explanation_batch_max_criteria": 20,
        "level_explanation_validation_attempts": 2,
    }
    return get_settings().model_copy(update={**pinned, **overrides})


def _rubric(paper: int, presentation: int = 0):
    criteria = [
        SimpleNamespace(
            id=i,
            type=CriterionType.semantic,
            text=f"criterion {i}",
            evidence=None,
            scope=CriterionScope.paper,
            levels=SCALE,
        )
        for i in range(paper)
    ]
    criteria += [
        SimpleNamespace(
            id=100 + i,
            type=CriterionType.semantic,
            text=f"delivery {i}",
            evidence=None,
            scope=CriterionScope.presentation,
            levels=SCALE,
        )
        for i in range(presentation)
    ]
    return SimpleNamespace(id=1, title="Paper", criteria=criteria)


def test_nine_criteria_in_one_batch():
    estimate = _predicted_grading(_rubric(9), _settings())

    # 2 passes + 1 support call + ceil(0.45 x 9 = 4.05) = 5 extra calls.
    assert estimate.predicted_grading_calls == 8
    # 2 passes x (2 validation attempts + 9 repairs) + 9 tie-breaks + 1 support
    # + 1 evidence re-ask.
    assert estimate.predicted_grading_calls_worst_case == 33
    assert (
        estimate.predicted_explanation_calls,
        estimate.predicted_explanation_calls_worst_case,
    ) == (
        1,
        2,
    )


def test_presentation_criteria_are_never_priced():
    with_presentation = _predicted_grading(_rubric(9, presentation=4), _settings())
    paper_only = _predicted_grading(_rubric(9), _settings())

    assert with_presentation.presentation_criteria == 4
    assert with_presentation.ai_graded_criteria == 9
    assert with_presentation.model_dump(exclude={"presentation_criteria"}) == paper_only.model_dump(
        exclude={"presentation_criteria"}
    )


def test_a_rubric_of_only_presentation_criteria_costs_nothing():
    estimate = _predicted_grading(_rubric(0, presentation=3), _settings())

    assert estimate.ai_graded_criteria == 0
    assert estimate.predicted_grading_calls == 0
    assert estimate.predicted_grading_calls_worst_case == 0
    assert estimate.predicted_explanation_calls == 0


def test_the_extra_share_is_rounded_up_in_each_batch():
    # Batches of 5 and 4: (3 + ceil(2.25)) + (3 + ceil(1.8)) = 6 + 5.
    estimate = _predicted_grading(_rubric(9), _settings(semantic_batch_max_criteria=5))

    assert estimate.predicted_grading_calls == 11


@pytest.mark.parametrize(("share", "expected"), [(0, 3), (1, 12), (0.07, 4)])
def test_the_extra_share_comes_from_the_setting(share, expected):
    estimate = _predicted_grading(
        _rubric(9), _settings(check_run_estimate_extra_calls_per_criterion=share)
    )

    assert estimate.predicted_grading_calls == expected


def test_a_share_that_multiplies_to_a_whole_number_is_not_rounded_past_it():
    # 0.07 x 100 is 7.000000000000001 in binary floating point.
    estimate = _predicted_grading(
        _rubric(100),
        _settings(
            check_run_estimate_extra_calls_per_criterion=0.07, semantic_batch_max_criteria=100
        ),
    )

    assert estimate.predicted_grading_calls == 2 + 1 + 7


def test_the_evidence_re_ask_is_in_the_worst_case_only():
    on = _predicted_grading(_rubric(9), _settings())
    off = _predicted_grading(_rubric(9), _settings(semantic_support_reask_max_calls=0))

    assert on.predicted_grading_calls == off.predicted_grading_calls == 8
    assert on.predicted_grading_calls_worst_case - off.predicted_grading_calls_worst_case == 1


def test_the_evidence_re_ask_is_counted_once_per_batch():
    one = _predicted_grading(_rubric(9), _settings(semantic_support_reask_max_calls=0))
    two = _predicted_grading(_rubric(9), _settings(semantic_batch_max_criteria=5))
    two_off = _predicted_grading(
        _rubric(9), _settings(semantic_batch_max_criteria=5, semantic_support_reask_max_calls=0)
    )

    assert one.predicted_grading_calls_worst_case == 32
    assert two.predicted_grading_calls_worst_case - two_off.predicted_grading_calls_worst_case == 2


def _upload_settings(**overrides):
    pinned = {
        "check_run_estimate_upload_image_calls": 12,
        "ingest_vision_max_images": 12,
        "ingest_figure_max_images": 2,
        "ingest_figure_reading_enabled": True,
    }
    return get_settings().model_copy(update={**pinned, **overrides})


def test_upload_allowance_is_the_measured_median_with_a_worst_case_from_the_caps():
    # 12 image readings + 2 figures x 2 calls (reading, then its check).
    assert _upload_image_allowance(_upload_settings()) == (12, 16)


def test_upload_allowance_worst_case_follows_the_caps():
    assert _upload_image_allowance(
        _upload_settings(ingest_vision_max_images=5, ingest_figure_max_images=3)
    ) == (11, 11)
    assert _upload_image_allowance(_upload_settings(ingest_figure_reading_enabled=False)) == (
        12,
        12,
    )


def test_upload_allowance_typical_never_exceeds_its_worst_case():
    assert _upload_image_allowance(
        _upload_settings(ingest_vision_max_images=0, ingest_figure_max_images=0)
    ) == (0, 0)
    assert _upload_image_allowance(_upload_settings(check_run_estimate_upload_image_calls=4)) == (
        4,
        16,
    )
