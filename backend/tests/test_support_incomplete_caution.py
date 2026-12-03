"""A kept automatic grade whose quote check gave no usable answer for that
criterion says the check did not finish. It must not say the quotes failed to
support the grade, which only a real "unsupported" answer may say."""

from types import SimpleNamespace

import pytest

from app.checks.support import apply_support, check_support
from app.models.enums import CheckKind, ResultOutcome
from app.report.automatic_grade import _copy, automatic_grade_caution
from app.report.export import build_report_pdf
from app.report.service import _automatic_grade
from app.share.service import _to_public_report
from tests.test_report_export_details import _data, _text

QUOTE = "Smith (2020). A complete guide to writing. Research Press."
NOT_SUPPORTED = "The quote names the source but not the documentation."


def _criterion(criterion_id):
    return SimpleNamespace(
        id=criterion_id,
        text=f"Criterion {criterion_id}: documentation of references",
        evidence="Reference list",
        levels=[
            {"name": "Limited", "level": 1, "points": 1, "descriptor": "Incomplete"},
            {"name": "Exceptional", "level": 2, "points": 2, "descriptor": "Complete"},
        ],
    )


class AnswersOnlyTheFirst:
    """A batched reply that holds an answer for the first criterion and none
    for the second, as when the reply skips an item. Asked again about the
    second, it skips it once more."""

    async def complete(self, prompt_type, prompt, **context):
        if context.get("recovery_phase") == "support_reask":
            return {"items": []}
        return {
            "items": [
                {
                    "index": 0,
                    "status": "unsupported",
                    "reason": NOT_SUPPORTED,
                    "requirements": [
                        {"key": key, "status": "unsupported", "evidence_quotes": []}
                        for key in ("criterion", "evidence_request", "level_descriptor")
                    ],
                }
            ]
        }


def _detail():
    return {
        "basis": "llm",
        "verdict": "Exceptional",
        "votes": ["Exceptional", "Exceptional"],
        "evidence": [{"quote": QUOTE}],
    }


async def _kept_grades():
    batch = SimpleNamespace(label="whole document", context_text=QUOTE, scope_patterns_file=None)
    answered, skipped = _criterion(1), _criterion(2)
    support = await check_support(
        batch,
        [(answered, _detail()), (skipped, _detail())],
        AnswersOnlyTheFirst(),
        check_run_id=1,
    )
    kept = {}
    for criterion_id, check in support.items():
        outcome, detail = apply_support(ResultOutcome.passed, _detail(), check, decide=True)
        assert outcome == ResultOutcome.passed
        result = SimpleNamespace(outcome=outcome, kind=CheckKind.semantic)
        kept[criterion_id] = _automatic_grade(result, detail, None, None)
    return support, kept


def _row(fields):
    return SimpleNamespace(**fields, later_note=None)


@pytest.mark.asyncio
async def test_a_skipped_criterion_says_the_check_did_not_finish():
    support, kept = await _kept_grades()

    assert support[2]["status"] == "incomplete"
    assert kept[2]["support_check_incomplete"] is True
    caution = automatic_grade_caution(_row(kept[2]))
    assert caution == _copy()["incomplete_caution"]
    assert "did not give a usable answer" in caution
    assert "did not support" not in caution


@pytest.mark.asyncio
async def test_a_real_not_supported_answer_keeps_its_wording():
    support, kept = await _kept_grades()

    assert support[1]["status"] == "unsupported"
    assert kept[1]["support_check_incomplete"] is False
    assert automatic_grade_caution(_row(kept[1])) == (
        f"The quote check did not support this grade: {NOT_SUPPORTED}"
    )


def test_a_level_quotes_cannot_show_keeps_the_scope_wording():
    detail = {
        **_detail(),
        "support_caution": "Missing.",
        "support_check": {"status": "incomplete", "reason": "Missing."},
    }
    result = SimpleNamespace(outcome=ResultOutcome.passed, kind=CheckKind.semantic)

    fields = _automatic_grade(result, detail, None, ["whole_paper_assessment_required"])

    assert fields["support_caution_scope"] is True
    assert fields["support_check_incomplete"] is False


def test_an_instructor_grade_carries_no_incomplete_mark():
    detail = {
        **_detail(),
        "support_caution": "Missing.",
        "support_check": {"status": "incomplete", "reason": "Missing."},
    }
    result = SimpleNamespace(outcome=ResultOutcome.passed, kind=CheckKind.semantic)

    assert _automatic_grade(result, detail, {"type": "override"}, None) == {}


def _with_first_result(**fields):
    data = _data()
    first = data.report.results[0].model_copy(update=fields)
    report = data.report.model_copy(update={"results": [first, *data.report.results[1:]]})
    return data.model_copy(update={"report": report})


def test_the_pdf_export_uses_the_same_sentence():
    data = _with_first_result(
        agreeing_passes=2,
        grading_passes=2,
        support_caution="The evidence-support response was missing, ambiguous or incomplete.",
        support_check_incomplete=True,
    )

    text = " ".join(_text(build_report_pdf(data)).split())

    assert _copy()["incomplete_caution"] in text
    assert "The quote check did not support this grade" not in text


def test_the_adviser_view_carries_the_incomplete_mark():
    data = _with_first_result(
        agreeing_passes=2,
        grading_passes=2,
        support_caution="The evidence-support response was missing, ambiguous or incomplete.",
        support_check_incomplete=True,
    )

    public = _to_public_report(data.report).results[0]

    assert public.support_check_incomplete is True
    assert automatic_grade_caution(public) == _copy()["incomplete_caution"]
