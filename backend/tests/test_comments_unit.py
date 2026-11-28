"""V-104: comment anchor shapes and the PDF export's comment section. No
database: shapes are validated by pydantic alone, and the export is built
from a hand-made `ReportExportData` (same convention as
test_report_export_pure.py)."""

import math
from datetime import UTC, datetime

import fitz
import pytest
from pydantic import TypeAdapter, ValidationError

from app.comments.schemas import (
    CommentAnchor,
    CommentCreateIn,
    CommentRect,
    CommentUpdateIn,
    DocxParagraphAnchor,
    PdfRegionAnchor,
)
from app.report.comment_print import UNPRINTABLE_MARK, printable_comment_text
from app.report.export import build_report_pdf
from app.report.schemas import CommentExportOut, ReportExportData, ReportOut
from app.report.text import register_fonts

ANCHOR = TypeAdapter(CommentAnchor)


def test_anchor_kind_picks_the_shape():
    pdf = ANCHOR.validate_python(
        {"kind": "pdf_region", "page": 1, "rects": [{"x": 0, "y": 0, "w": 1, "h": 1}]}
    )
    docx = ANCHOR.validate_python({"kind": "docx_paragraph", "paragraph_index": 0})
    assert isinstance(pdf, PdfRegionAnchor)
    assert isinstance(docx, DocxParagraphAnchor)


@pytest.mark.parametrize(
    "anchor",
    [
        {"kind": "pdf_region", "page": 0, "rects": [{"x": 0, "y": 0, "w": 1, "h": 1}]},
        {"kind": "pdf_region", "page": 1, "rects": []},
        {"kind": "pdf_region", "page": 1},
        {"kind": "pdf_region", "page": 1, "paragraph_index": 2, "rects": []},
        {"kind": "docx_paragraph", "paragraph_index": -1},
        {"kind": "docx_paragraph", "paragraph_index": 1, "rects": []},
        {"kind": "docx_paragraph"},
        {"kind": "something_else", "page": 1},
        {"page": 1, "rects": [{"x": 0, "y": 0, "w": 1, "h": 1}]},
    ],
)
def test_malformed_anchors_are_refused(anchor):
    with pytest.raises(ValidationError):
        ANCHOR.validate_python(anchor)


@pytest.mark.parametrize(
    "rect",
    [
        {"x": math.nan, "y": 0, "w": 0.1, "h": 0.1},
        {"x": 0, "y": math.inf, "w": 0.1, "h": 0.1},
        {"x": 0, "y": 0, "w": -0.1, "h": 0.1},
        {"x": 0.6, "y": 0, "w": 0.5, "h": 0.1},
        {"x": 0, "y": 0.6, "w": 0.1, "h": 0.5},
        {"x": 0, "y": 0, "w": 0.1, "h": 0.1, "extra": 1},
    ],
)
def test_boxes_must_lie_inside_the_page(rect):
    with pytest.raises(ValidationError):
        CommentRect.model_validate(rect)


def test_a_box_within_rounding_of_the_edge_is_clamped_to_it():
    rect = CommentRect.model_validate({"x": 0.3, "y": 0.9, "w": 0.7000000001, "h": 0.1000000001})
    assert rect.x + rect.w <= 1
    assert rect.y + rect.h <= 1


def test_request_bodies_refuse_unknown_fields():
    anchor = {"kind": "docx_paragraph", "paragraph_index": 0}
    with pytest.raises(ValidationError):
        CommentCreateIn.model_validate({"anchor": anchor, "body": "x", "author_id": 1})
    with pytest.raises(ValidationError):
        CommentUpdateIn.model_validate({"deleted_at": "2026-01-01"})


# ---- the export section -------------------------------------------------------


def _report() -> ReportOut:
    return ReportOut(
        check_run_id=1,
        manuscript_id=1,
        manuscript_group_label="Test Group",
        manuscript_original_filename="thesis.pdf",
        rubric_title="Format",
        status="conditionally_ready",
        composite_score=75.0,
        thresholds={"ready_min_score": 85.0, "not_ready_max_score": 60.0},
        reason=None,
        flag_deduction=0.0,
        unresolved_high_flag_count=0,
        llm_mode="real",
        results=[],
        decision=None,
        decided_at=None,
        decision_note=None,
        pending_review_count=0,
        rubric_is_current=True,
        previous_status=None,
        previous_composite_score=None,
    )


def _comment(**overrides) -> CommentExportOut:
    values = {
        "author_name": "Dr. Reyes",
        "author_role": "panelist",
        "place": "Page 4",
        "quote": "the sample size was 30",
        "body": "Where does 30 come from?",
        "created_at": datetime(2026, 11, 28, 2, 30, tzinfo=UTC),
        "edited": False,
    }
    return CommentExportOut(**{**values, **overrides})


def _pdf_text(comments) -> str:
    pdf = build_report_pdf(
        ReportExportData(report=_report(), flags=[], archive_size_n=0, comments=comments)
    )
    doc = fitz.open(stream=pdf, filetype="pdf")
    try:
        return " ".join(" ".join(page.get_text() for page in doc).split())
    finally:
        doc.close()


def test_no_comments_means_no_section():
    assert "Comments on the manuscript" not in _pdf_text([])


def test_comments_are_printed_with_author_place_quote_and_text():
    text = _pdf_text(
        [
            _comment(),
            _comment(
                author_name="Prof. Cruz",
                author_role="instructor",
                place="Page 7",
                quote=None,
                body="Good.\nKeep this table.",
                edited=True,
            ),
        ]
    )
    assert "Comments on the manuscript" in text
    assert "Page 4: Dr. Reyes (Panel member)" in text
    assert "the sample size was 30" in text
    assert "Where does 30 come from?" in text
    assert "Page 7: Prof. Cruz (Instructor)" in text
    assert "edited later" in text
    assert text.index("Page 4: Dr. Reyes") < text.index("Page 7: Prof. Cruz")


def test_comment_markup_is_printed_as_text():
    text = _pdf_text([_comment(body="<b>not bold</b> & <br/> stays")])
    assert "<b>not bold</b> & <br/> stays" in text


def test_a_character_no_font_can_draw_does_not_stop_the_export():
    # A private-use character: no bundled font has a glyph for it.
    text = _pdf_text([_comment(body="Nice work \ue000 here")])
    assert f"Nice work {UNPRINTABLE_MARK} here" in text
    assert "cannot draw" in text


def test_printable_text_keeps_what_the_fonts_cover():
    font = register_fonts()
    assert printable_comment_text("Plain, ñ and é.", font) == ("Plain, ñ and é.", False)
    assert printable_comment_text("a\ue000b", font) == (f"a{UNPRINTABLE_MARK}b", True)
    # A letter typed as a base letter plus a combining accent cannot be placed
    # correctly by the renderer.
    assert printable_comment_text("cafe\u0301", font) == (f"caf{UNPRINTABLE_MARK}", True)


def test_a_quote_is_labelled_by_whether_it_was_found_in_the_manuscript():
    text = _pdf_text(
        [
            _comment(place="Page 1", quote="found words", quote_verified=True),
            _comment(place="Page 2", quote="claimed words", quote_verified=False),
        ]
    )
    assert "Selected text: " + chr(0x201C) + "found words" in text
    assert (
        "Text the commenter marked (not found in the manuscript): " + chr(0x201C) + "claimed words"
        in text
    )
    assert "Selected text: " + chr(0x201C) + "claimed words" not in text


def test_a_comment_whose_author_was_deleted_reads_as_a_former_panel_member():
    text = _pdf_text([_comment(author_name="Former panel member", author_role=None)])
    assert "Page 4: Former panel member Written" in text


def test_line_endings_and_tabs_print_as_plain_breaks_and_spaces():
    carriage_return, tab = chr(13), chr(9)
    body = f"one{carriage_return}{chr(10)}two{carriage_return}three{tab}four"
    text = _pdf_text([_comment(body=body)])
    assert "one two three four" in text
    assert UNPRINTABLE_MARK not in text
