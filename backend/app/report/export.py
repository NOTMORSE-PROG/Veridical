"""Report PDF export (F8.6, V-039, export action on screen 4h).

reportlab, not WeasyPrint/headless-chromium -- see
tickets/V6-defense-day/V-039.md's own Pre-implementation research for
the memory-footprint reasoning (Render's 512MB free-tier ceiling).

Layout/typography per design review's spec (2026-08-15): A4, Public Sans
(vendored TTF converted from the frontend's own @fontsource woff2 files --
reportlab needs TTF/OTF, not woff), a print-calibrated type scale, direct
reuse of tokens.css's own AA-checked hex colors, and a triple-redundant
DRAFT marking (watermark + inline badge + footer line) whenever
`decision is None` -- the single, server-enforced invariant
`DecisionPanel.tsx`'s own blocked-state gate already relies on.

Every manuscript/user-derived string is XML-escaped before reaching a
reportlab `Paragraph` (its mini-markup parser chokes on a literal `&`/
`<`/`>`, which real citation excerpts contain) -- found live by
design review against real seeded data, not a hypothetical.

backend review note: the embedded Public Sans TTF renders the middot
separator (`·`, U+00B7) correctly -- visually confirmed by rendering
real exports to PNG. PyMuPDF's `get_text()` extracts that SAME glyph as
U+FFFD, a cmap-lookup quirk of this specific subset font, not a real
corruption. Visual rendering is the authority for this font; a bare `�`
in a `get_text()`-based test assertion is not automatically evidence of
a bug -- check the actual rendered page before treating one as real.
"""

import contextlib
import json
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import (
    CondPageBreak,
    Flowable,
    Frame,
    HRFlowable,
    Image,
    IndexingFlowable,
    KeepTogether,
    PageBreak,
    PTOContainer,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from app.checks.escalation import NEEDS_REVIEW_OUTCOMES as _NEEDS_REVIEW_OUTCOMES_ENUM
from app.config import get_settings
from app.library.passage_indexing import indexing_scope_sentences
from app.report.agreement_scope import (
    agreement_scope_copy,
    interrupted,
    role_phrase,
    scope_paragraphs,
)
from app.report.automatic_grade import automatic_grade_caution, automatic_grade_lines
from app.report.citation_recency import recency_sentences
from app.report.comment_print import comment_section_flowables
from app.report.rubric_sections import rubric_section_copy, section_notes
from app.report.rule_facts import rule_facts_copy, rule_facts_presentation
from app.report.schemas import (
    CriterionResultOut,
    FlagExportDetailOut,
    FlagSummaryOut,
    IntegrityCheckStatusOut,
    PageEvidenceImageOut,
    ReportExportData,
)
from app.report.so_rollup import rollup_notes, so_rollup_copy
from app.report.source_coverage import project_source_coverage
from app.report.source_inventory import NativeSourceNote, group_native_source_notes
from app.report.source_location import display_anchor as _display_anchor
from app.report.source_print import source_evidence_flowables, source_image_size, source_image_store
from app.report.statistical_scope import statistical_scope_copy
from app.report.text import Paragraph, clusters, draw_right_text, register_fonts, text_width


class _NavigableParagraph(Paragraph):
    """Keep a destination on the first fragment of a potentially long heading."""

    navigation_key = None
    navigation_label = None
    navigation_level = 0

    def split(self, availWidth, availHeight):
        fragments = super().split(availWidth, availHeight)
        if fragments:
            fragments[0].navigation_key = self.navigation_key
            fragments[0].navigation_label = self.navigation_label
            fragments[0].navigation_level = self.navigation_level
        return fragments

    def draw(self):
        if self.navigation_key:
            self.canv.bookmarkHorizontal(self.navigation_key, 0, 0)
            self.canv.addOutlineEntry(
                self.navigation_label, self.navigation_key, level=self.navigation_level
            )
            index = getattr(self.canv, "report_index", None)
            if index is not None:
                index.current[self.navigation_key] = self.canv.getPageNumber()
        super().draw()


def _navigation_heading(text, style, key, label, level=0):
    paragraph = _NavigableParagraph(text, style)
    paragraph.navigation_key = key
    paragraph.navigation_label = label
    paragraph.navigation_level = level
    return paragraph


class _ReportPageIndex(IndexingFlowable):
    """ReportLab multiBuild index: destinations and total use the preceding pass."""

    def __init__(self):
        super().__init__()
        self.current = {}
        self.previous = {}
        self.total = 0
        self.previous_total = 0

    def beforeBuild(self):
        self.previous = self.current
        self.previous_total = self.total
        self.current = {}
        self.total = 0

    def isSatisfied(self):
        return self.current == self.previous and self.total == self.previous_total

    def wrap(self, width, height):
        return 0, 0

    def draw(self):
        pass


class _ContentsDestination(Flowable):
    """Inline destination/page label, rebuilt from the preceding layout pass."""

    def __init__(self, index, key, label, style):
        super().__init__()
        self.index, self.key, self.label, self.style = index, key, label, style

    def wrap(self, width, height):
        page = self.index.previous.get(self.key, "")
        self.paragraph = Paragraph(
            f'<link color="#005eb8" href="#{self.key}">'
            f"{escape(self.label)} / report page {page}</link>",
            self.style,
        )
        self.width, self.height = self.paragraph.wrap(width, height)
        return self.width, self.height

    def draw(self):
        self.paragraph.drawOn(self.canv, 0, 0)


def _is_optional_comparison_lead(flag: FlagSummaryOut) -> bool:
    return flag.check_kind == "originality_reuse" and flag.affects_readiness is False


def _is_legacy_undecided(flag: FlagSummaryOut) -> bool:
    return (
        flag.check_kind == "internal_agreement"
        and flag.problem_kind == "agreement_cannot_determine"
    )


def _agreement_scope_flowables(report, module, listed_flags, undecided_legacy, styles) -> list:
    """BUG-617: what the agreement check covered, so a module with no
    findings never reads as a check that did not run. No count of agreeing
    pairs is printed."""
    scope = module.agreement_scope
    if scope is None:
        return []
    # Attainment and factual leads share this aggregate; unresolved pairs and
    # injection warnings remain separate records.
    findings = sum(
        flag.check_kind == "internal_agreement"
        and flag.problem_kind in set(agreement_scope_copy()["review_lead_kinds"])
        for flag in listed_flags
    )
    undecided = (module.undetermined.count if module.undetermined else 0) + len(undecided_legacy)
    compared = module.undetermined.compared_count if module.undetermined else None
    items = [Paragraph(escape(agreement_scope_copy()["heading"]), styles["h3"])]
    # The outcome comes first and in bold; what it covered follows.
    items.extend(
        Paragraph(escape(line), styles["body_bold" if index == 0 else "body"])
        for index, line in enumerate(
            scope_paragraphs(
                scope,
                findings=findings,
                undecided=undecided,
                compared=compared,
                interrupted=interrupted(scope, module.state),
            )
        )
    )
    if scope.set_aside:
        items.append(
            Paragraph(escape(agreement_scope_copy()["set_aside_list_heading"]), styles["body_bold"])
        )
        for index, entry in enumerate(scope.set_aside, start=1):
            place = role_phrase(entry.role)
            where = f", {_display_anchor(entry.page_anchor)}" if entry.page_anchor else ""
            items.append(
                Paragraph(
                    escape(f"{index}. {place[0].upper()}{place[1:]}{where}: “{entry.text}”"),
                    styles["body"],
                )
            )
    return items


def _undecided_pairs_flowables(
    report, legacy: list[FlagSummaryOut], styles: dict[str, ParagraphStyle]
) -> list:
    """Unresolved selected pairs, without implying that every pair was compared."""
    module = next(
        (m for m in report.integrity_modules if m.check_kind == "internal_agreement"), None
    )
    saved = module.undetermined if module and module.undetermined else None
    pairs = [
        (
            pair.intent_text,
            pair.intent_anchor,
            pair.outcome_text,
            pair.outcome_anchor,
            pair.reason,
            pair.comparison_method,
        )
        for pair in (saved.pairs if saved else [])
    ] + [(flag.evidence_excerpt, flag.page_anchor, None, None, None, "unknown") for flag in legacy]
    if not pairs:
        return []

    items = [
        Paragraph("Pairs to read yourself", styles["h3"]),
        Paragraph(
            escape(
                f"{len(pairs)} selected {'pair' if len(pairs) == 1 else 'pairs'} left unresolved. "
                "Review both statements and their surrounding text. These pairs are not "
                "manuscript findings and do not change readiness."
            ),
            styles["body"],
        ),
    ]
    if saved is not None and saved.compared_count is not None:
        items.append(Paragraph(f"Pairs compared with AI: {saved.compared_count}.", styles["body"]))
    else:
        items.append(Paragraph(agreement_scope_copy()["comparison_unknown"], styles["body"]))
    if saved is not None and saved.locally_unassessed_count:
        items.append(
            Paragraph(
                f"Pairs left unassessed before AI comparison: {saved.locally_unassessed_count}.",
                styles["body"],
            )
        )
    for number, (intent, intent_at, outcome, outcome_at, reason, method) in enumerate(
        pairs, start=1
    ):
        text = f"{number}. Objective ({_display_anchor(intent_at)}): “{intent}”"
        if outcome is not None:
            text += f" Result ({_display_anchor(outcome_at)}): “{outcome}”"
        items.append(Paragraph(escape(text), styles["body"]))
        labels = agreement_scope_copy()["pair_assessment_labels"]
        label = labels.get(method, labels["unknown"])
        note = f"{label}: {reason}" if reason else f"{label}."
        items.append(Paragraph(escape(note), styles["body"]))
    return items


def _review_record_identities(flags: list[FlagSummaryOut]) -> dict[int, str]:
    leads = sorted(
        (flag for flag in flags if _is_optional_comparison_lead(flag)), key=lambda f: f.id
    )
    identities = {
        flag.id: f"Comparison lead {ordinal} of {len(leads)}. Record #{flag.id}"
        for ordinal, flag in enumerate(leads, start=1)
    }
    identities.update(
        {
            flag.id: f"Finding {ordinal}"
            for ordinal, flag in enumerate(
                (flag for flag in flags if not _is_optional_comparison_lead(flag)), start=1
            )
        }
    )
    return identities


def _register_fonts() -> str:
    return register_fonts()


def _presentation_font() -> str:
    register_fonts()
    return "Helvetica"


# Direct reuse of tokens.css's own AA-checked hex values (DESIGN.md §1.3)
# -- never re-derived, so the export can't silently disagree with the app.
_INK = colors.HexColor("#242424")
_INK_SECONDARY = colors.HexColor("#555555")
_INK_TERTIARY = colors.HexColor("#555555")
_RULE = colors.HexColor("#c8c5bb")
_ZEBRA = colors.HexColor("#f4f2eb")
_DRAFT_GRAY = colors.HexColor("#8992a6")

# Central print-layout values for 4k. Footer height is also measured below;
# wrapped disclosures increase the body reservation instead of overlapping it.
_PRINT_LAYOUT = {
    "side_margin": 18 * 72 / 25.4,
    "top_margin": 26 * 72 / 25.4,
    "source_entry_gap": 8,
    "image_caption_gap": 2,
    "bottom_margin": 21 * 72 / 25.4,
    "footer_bottom": 16,
    "footer_row_gap": 1,
    "footer_body_gap": 16,
    "header_identity_gap": 20,
    "minimum_evidence_lines": 2,
}


@lru_cache(maxsize=1)
def _problem_labels() -> dict[str, str]:
    # Paired contract test against the screen's domain labels prevents copy drift.
    return json.loads((Path(__file__).parent / "data" / "problem_labels.json").read_text("utf-8"))


@lru_cache
def _coverage_labels() -> dict[str, str]:
    return json.loads((Path(__file__).parent / "data" / "coverage_labels.json").read_text("utf-8"))


@lru_cache
def _native_source_note_copy() -> dict[str, str]:
    return json.loads(
        (Path(__file__).parent / "data" / "native_source_note_copy.json").read_text("utf-8")
    )


def _native_source_note_flowables(
    note: NativeSourceNote,
    styles: dict[str, ParagraphStyle],
    frame_size: tuple[float, float] | None = None,
) -> list:
    copy = _native_source_note_copy()
    labels = ", ".join(_CHECK_KIND_LABEL.get(kind, kind) for kind in note.checks)
    title = Paragraph(escape(copy["heading"].format(number=note.number)), styles["body_bold"])
    title.keepWithNext = True
    body = [Paragraph(escape(copy["applies"].format(checks=labels)), styles["body"])]
    if len(note.checks) > 1:
        body.append(Paragraph(escape(copy["shared"]), styles["body"]))
    if note.state == "complete" and note.count is not None:
        body.append(
            Paragraph(
                escape(
                    copy["count"].format(
                        count=note.count, noun=copy["singular" if note.count == 1 else "plural"]
                    )
                ),
                styles["body"],
            )
        )
        body.append(Paragraph(escape(copy["scope"]), styles["body"]))
        if note.unlocated:
            body.append(
                Paragraph(
                    escape(
                        copy["unlocated"].format(
                            count=note.unlocated,
                            noun=copy[
                                "unlocated_singular" if note.unlocated == 1 else "unlocated_plural"
                            ],
                        )
                    ),
                    styles["body"],
                )
            )
        elif note.unlocated is None:
            body.append(Paragraph(escape(copy["unlocated_unknown"]), styles["body"]))
    else:
        body.append(Paragraph(escape(copy.get(note.state, copy["unknown"])), styles["body"]))
    initial = []
    if frame_size:
        width, height = frame_size
        prefix = [title, *body]
        required = sum(
            part.wrap(width, height)[1] + part.getSpaceBefore() + part.getSpaceAfter()
            for part in prefix
        )
        if required <= height:
            initial.append(CondPageBreak(required))
    if note.excluded:
        body.append(Paragraph(escape(copy["excluded"]), styles["body"]))
        body.append(
            Paragraph(
                escape(
                    copy["excluded_positions"].format(
                        positions=", ".join(str(value + 1) for value in note.excluded)
                    )
                ),
                styles["caption"],
            )
        )
    for kind, paragraph, count in note.items:
        anchor = (
            f"Extracted paragraph {paragraph + 1}"
            if paragraph is not None
            else "Source location unavailable"
        )
        noun = "occurrence" if count == 1 else "occurrences"
        location_kind = ", table" if kind == "table_cell" else ""
        body.append(
            Paragraph(
                escape(
                    f"{anchor}: Native Word equations unassessed ({count} {noun}{location_kind})."
                ),
                styles["caption"],
            )
        )
    return [
        *initial,
        title,
        PTOContainer(
            body,
            header=[
                Paragraph(
                    escape(copy["continued"].format(number=note.number)), styles["caption_bold"]
                )
            ],
        ),
    ]


@lru_cache
def _semantic_support_labels() -> dict[str, str]:
    return json.loads(
        (Path(__file__).parent / "data" / "semantic_support_labels.json").read_text("utf-8")
    )


@lru_cache
def _image_coverage_labels() -> dict[str, str]:
    return json.loads(
        (Path(__file__).parent / "data" / "image_coverage_labels.json").read_text("utf-8")
    )


def _issue_title(issue: str | None) -> str:
    if not issue:
        return "Recorded finding"
    return _problem_labels().get(issue, f"Recorded issue: {issue}")


def _fit_running_identity(text: str, font: str, size: float, width: float) -> str:
    """Measured elision is only for repeated running identity, never source evidence."""
    if text_width(text, font, size) <= width:
        return text
    suffix = "..."
    pieces = list(clusters(text))
    low, high = 0, len(pieces)
    while low < high:
        middle = (low + high + 1) // 2
        if text_width("".join(pieces[:middle]) + suffix, font, size) <= width:
            low = middle
        else:
            high = middle - 1
    return "".join(pieces[:low]) + suffix


_TONE_COLORS = {
    "success": (colors.HexColor("#e3f6f4"), colors.HexColor("#0d6e64")),
    "caution": (colors.HexColor("#f6e9f2"), colors.HexColor("#7a3566")),
    "danger": (colors.HexColor("#fbeae9"), colors.HexColor("#b3261e")),
    "neutral": (colors.HexColor("#f1f2f5"), colors.HexColor("#5b6272")),
    "info": (colors.HexColor("#e7eefa"), colors.HexColor("#2456a8")),
}

READINESS_LABEL = {
    "ready": "Ready",
    "conditionally_ready": "Conditionally Ready",
    "not_ready": "Not Ready",
    "needs_review": "Needs Review",
}
READINESS_TONE = {
    "ready": "success",
    "conditionally_ready": "caution",
    "not_ready": "danger",
    "needs_review": "neutral",
}
DECISION_LABEL = {
    "approved": "Approved for defense",
    "returned": "Returned for revision",
    "rejected": "Rejected",
}
DECISION_TONE = {"approved": "success", "returned": "caution", "rejected": "danger"}
RESOLUTION_VERB = {
    "accept_majority": "Accepted the AI's verdict",
    "mark_pass": "Marked Pass",
    "mark_fail": "Marked Fail",
    "needs_document": "Excluded from readiness calculation: needs another document",
    # V-069: fallback only — `_criterion_flowable` prefers "Marked
    # {level name}" whenever `row.level` is present, which it always is
    # for a real `mark_level` resolution.
    "mark_level": "Marked a level",
}
_CHECK_KIND_ORDER = {
    "internal_agreement": 0,
    "citation_integrity": 1,
    "statistical_forensics": 2,
    "originality_reuse": 3,
}
_CHECK_KIND_LABEL = {
    "internal_agreement": "Internal agreement",
    "citation_integrity": "Citation integrity",
    "statistical_forensics": "Statistical forensics",
    "originality_reuse": "Originality / reuse",
}
# backend review finding (BUG-081/082 review): this used to be a
# hand-copied string tuple, completely separate from the canonical
# enum-based `NEEDS_REVIEW_OUTCOMES` in `app.checks.escalation` --
# exactly the kind of un-tested duplication BUG-082's own ticket names as
# the root cause of "two renderers agree by coincidence." `ResultOutcome`
# is a `StrEnum`, so its members compare equal to the plain strings
# `CriterionResultOut.outcome` actually carries -- this is a real import,
# not a re-declaration that could drift again.
NEEDS_REVIEW_OUTCOMES = tuple(_NEEDS_REVIEW_OUTCOMES_ENUM)

# BUG-049: one source of truth for the disclosure text/tone, used by both
# the badge (near the title) and the footer line on every page -- a
# hand-duplicated string in two places is exactly the kind of drift this
# project's honest-wording discipline exists to prevent. `real` needs no
# disclosure at all; `unknown` means the record does not establish response
# provenance. Missing mode metadata alone does not establish the run's age.
_LLM_MODE_DISCLOSURE = {
    "fake": (
        "Test-mode AI responses. This run is recorded in test AI mode. "
        "AI responses use fixtures instead of real AI grading. "
        "Do not treat AI-derived judgments as a real assessment of the manuscript. "
        "Check the recorded evidence directly.",
        "danger",
    ),
    "unknown": (
        "AI response mode could not be verified. This record does not establish whether "
        "responses came from a real external model or simulated fixtures. "
        "Check the recorded evidence directly before relying on AI-derived results.",
        "caution",
    ),
}


def _styles(font: str) -> dict[str, ParagraphStyle]:
    bold = f"{font}-Bold"
    return {
        "title": ParagraphStyle(
            "title", fontName=bold, fontSize=24, leading=29, textColor=_INK, spaceAfter=16
        ),
        "framing": ParagraphStyle(
            "framing", fontName=font, fontSize=8, leading=12, textColor=_INK_TERTIARY
        ),
        "meta": ParagraphStyle(
            "meta", fontName=font, fontSize=10.5, leading=14.6, textColor=_INK_SECONDARY
        ),
        "verdict": ParagraphStyle("verdict", fontName=bold, fontSize=20, leading=25),
        "h2": ParagraphStyle(
            "h2",
            fontName=bold,
            fontSize=17,
            leading=22,
            textColor=_INK,
            spaceBefore=14,
            spaceAfter=6,
            keepWithNext=True,
        ),
        "h3": ParagraphStyle(
            "h3",
            fontName=bold,
            fontSize=10,
            leading=13,
            textColor=_INK_TERTIARY,
            spaceBefore=8,
            spaceAfter=3,
            keepWithNext=True,
        ),
        "body": ParagraphStyle("body", fontName=font, fontSize=10.5, leading=14.6, textColor=_INK),
        "body_bold": ParagraphStyle(
            "body_bold", fontName=bold, fontSize=10.5, leading=14.6, textColor=_INK
        ),
        "caption": ParagraphStyle(
            "caption", fontName=font, fontSize=8, leading=12, textColor=_INK_TERTIARY
        ),
        "caption_bold": ParagraphStyle(
            "caption_bold", fontName=bold, fontSize=8, leading=12, textColor=_INK_TERTIARY
        ),
        "caption_italic": ParagraphStyle(
            "caption_italic",
            fontName="Helvetica-Oblique" if font == "Helvetica" else f"{font}-Italic",
            fontSize=8,
            leading=12,
            textColor=_INK_TERTIARY,
        ),
        "cell": ParagraphStyle("cell", fontName=font, fontSize=9, leading=12, textColor=_INK),
        "cell_bold": ParagraphStyle(
            "cell_bold", fontName=bold, fontSize=9, leading=12, textColor=_INK
        ),
        "cell_caption": ParagraphStyle(
            "cell_caption", fontName=font, fontSize=8, leading=12, textColor=_INK_TERTIARY
        ),
        "draft_badge": ParagraphStyle(
            "draft_badge", fontName=bold, fontSize=9, leading=12, textColor=_DRAFT_GRAY
        ),
    }


# D-023: weight is a relative value (no required total) -- rendered as a
# Low/Medium/High label, never a bare percentage. Short label for the
# narrow "Importance" table column, long label for the pending-escalation
# section's inline prose -- same underlying fact, two column widths,
# same single source (this dict), never re-derived independently (the
# exact divergence `_format_weight`'s own history warns about).
#
# backend review finding (live-reproduced, frontend half): the first
# version of this mapped High/Med/Low onto danger/caution/info, the SAME
# tones a real severity flag uses -- but a heavily-weighted criterion is
# not a risk finding, and this document ALSO prints real severity badges
# (the Flags section above). Reusing danger red for "High importance"
# reintroduced the exact defect D-023 exists to remove, visually instead
# of numerically. Fixed the same way as the frontend's `WeightImportanceTag`:
# a neutral ink-intensity scale (this module's own _INK/_INK_SECONDARY/
# _INK_TERTIARY, already used throughout for typographic hierarchy), a
# magnitude cue never a valence cue, no new tokens.
_WEIGHT_IMPORTANCE_LABEL = {"high": "High", "med": "Medium", "low": "Low"}
_WEIGHT_IMPORTANCE_LABEL_LONG = {
    "high": "High importance",
    "med": "Medium importance",
    "low": "Low importance",
}


def _format_weight_importance(importance: str, *, long: bool = False) -> str:
    """One label rule for a criterion's weight importance, used
    everywhere it's shown in this document -- see this function's own
    prior history as `_format_weight` (UX review P2, live-reproduced) for
    why a single shared formatter matters: the pending-escalation section
    and the Criteria Results table rendering the SAME fact two different
    ways is a real trust problem for a standalone artifact an adviser
    reads cold."""
    table = _WEIGHT_IMPORTANCE_LABEL_LONG if long else _WEIGHT_IMPORTANCE_LABEL
    return table.get(importance, importance)


def _format_date(dt: datetime, *, with_time: bool = False) -> str:
    """`%-d`/`%-I` (no leading zero) are a glibc strftime extension --
    absent on Windows, so this dev environment can't use them even
    though the Linux production target could. Built manually instead of
    depending on a platform-specific flag.

    BUG-059: `with_time` output is explicitly labelled "UTC" (never
    silently converted to an assumed instructor timezone -- this PDF is a
    portable artifact that can be opened by an adviser anywhere, not just
    the instructor who generated it). The caller is responsible for
    passing a UTC instant; this only labels it, since a naive `datetime`
    has no timezone to convert from safely. The bug's own measured
    failure was a UTC-stamped PDF read as if it were local Asia/Manila
    time with no zone marker at all, an 8-hour discrepancy on the record
    whose purpose is to be one."""
    date_part = f"{dt:%b} {dt.day}, {dt:%Y}"
    if not with_time:
        return date_part
    hour12 = dt.hour % 12 or 12
    return f"{date_part}, {hour12}:{dt:%M %p} UTC"


def _explainer_base(report) -> str:
    if report.status == "needs_review":
        return report.reason or "This run needs manual review."
    if report.unresolved_high_flag_count > 0:
        noun = "flag" if report.unresolved_high_flag_count == 1 else "flags"
        return (
            f"Not Ready. {report.unresolved_high_flag_count} unresolved high-severity {noun} "
            "found. Any unresolved high-severity flag forces Not Ready, regardless of score."
        )
    if report.status == "ready":
        return (
            f"Ready. The score is {report.composite_score}% (at or above the "
            f"{report.thresholds['ready_min_score']}% floor) with no unresolved "
            "high-severity flags."
        )
    if report.status == "not_ready":
        return (
            f"Not Ready. The score is {report.composite_score}% "
            f"(below the {report.thresholds['not_ready_max_score']}% floor)."
        )
    return (
        f"Conditionally Ready. The score is {report.composite_score}%, between "
        f"{report.thresholds['not_ready_max_score']}% and {report.thresholds['ready_min_score']}%."
    )


def _explainer(report) -> str:
    base = _explainer_base(report)
    if report.flag_deduction <= 0:
        return base
    points = round(report.flag_deduction * 10) / 10
    # No "See Flags below" link language: there is no clickable anchor in
    # a static PDF, and the Flags section already follows this one.
    return f"{base} This includes a {points}-point deduction from unresolved flags."


def _archive_disclosure(
    archive_size_n: int | None,
    corpus: str | None = None,
    not_compared_reason: str | None = None,
) -> str:
    """V-077 (D-028): names what the count measured. Since D-028 the check
    compares against the Library only; older results counted the former
    automatic archive. Zero is stated as "nothing to compare against", never
    as a clean result."""
    if not_compared_reason == "source_unresolved":
        return (
            "Originality and reuse check did not run because parts of the manuscript "
            "could not be read reliably. No originality conclusion is available."
        )
    if not_compared_reason == "reference_boundary_unclear":
        return (
            "Originality and reuse check: the body could not be told apart from the "
            "reference list, so no text was compared. This is not evidence of originality."
        )
    if not_compared_reason == "reference_list_unconfirmed":
        return _native_source_note_copy()["originality_reference_list_unconfirmed"]
    if archive_size_n is None:
        return (
            "Originality and reuse check did not run for this manuscript "
            "(no comparable content could be extracted)."
        )
    if corpus == "library":
        if archive_size_n == 0:
            return (
                "Originality and reuse check: no Library records were available to "
                "compare against when this check ran, so no reuse could be found. This is "
                "not evidence of originality."
            )
        noun = "record" if archive_size_n == 1 else "records"
        return (
            f"Originality and reuse check: compared against {archive_size_n} Library "
            f"{noun} when this check ran. Manuscripts not in the Library were not compared."
        )
    if archive_size_n == 0:
        return (
            "Originality and reuse check: compared against 0 previously processed manuscripts. "
            "This may be one of the first checked under this rubric family."
        )
    return (
        f"Originality and reuse check: compared against {archive_size_n} previously "
        "processed manuscripts in VERIDICAL's archive, before the Library became a "
        "separate collection."
    )


def _originality_scope_flowables(data: ReportExportData, styles: dict[str, ParagraphStyle]) -> list:
    """F7 qualifications belong before the comparison records they qualify."""
    scope = data.report.originality_scope
    items = [
        Paragraph(
            _archive_disclosure(
                data.archive_size_n,
                scope.corpus if scope else None,
                scope.not_compared_reason if scope else None,
            ),
            styles["caption"],
        ),
        Spacer(1, 10),
    ]
    if scope and scope.compared_count and not scope.not_compared_reason:
        if scope.literal_unassessed_passages:
            items.append(
                Paragraph(
                    "Short-passage comparison was incomplete for "
                    f"{scope.literal_unassessed_passages} manuscript passages when this check ran. "
                    "Some shared wording may not be listed.",
                    styles["caption"],
                )
            )
        sentences = indexing_scope_sentences(scope.library_passage_indexing)
        if sentences and scope.library_passage_indexing is not None:
            items.append(Paragraph("Passage comparison limits", styles["h3"]))
        items.extend(Paragraph(escape(sentence), styles["caption"]) for sentence in sentences)
        if sentences:
            items.append(Spacer(1, 10))
    return items


def _citation_recency_flowables(data: ReportExportData, styles: dict[str, ParagraphStyle]) -> list:
    """V-092: the recency counts, before the per-source notes they summarize."""
    sentences = recency_sentences(data.report.citation_recency)
    if not sentences:
        return []
    return [
        *(Paragraph(escape(sentence), styles["caption"]) for sentence in sentences),
        Spacer(1, 10),
    ]


def _tone_badge(label: str, tone: str, styles: dict[str, ParagraphStyle]) -> Table:
    bg, fg = _TONE_COLORS.get(tone, _TONE_COLORS["neutral"])
    style = ParagraphStyle("badge", parent=styles["body_bold"], textColor=fg)
    t = Table([[Paragraph(escape(label), style)]], colWidths=None)
    t.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), bg),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("RIGHTPADDING", (0, 0), (-1, -1), 10),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    return t


def _result_display(row: CriterionResultOut) -> tuple[str, str]:
    # V-069 AC2/AC5: a levelled criterion's judgment is its LEVEL NAME
    # (owner-approved treatment), never Pass/Partial/Fail — the neutral
    # "info" tone matches the on-screen `ResultsTable.tsx` treatment (a
    # level is a rung on a scale, not a pass/fail valence).
    if (
        row.rule_scope_unconfirmed
        and row.resolution is None
        and row.outcome in {"passed", "failed"}
    ):
        saved_label, _ = _result_display(row.model_copy(update={"rule_scope_unconfirmed": False}))
        return f"Previously recorded: {saved_label}", "neutral"
    if row.level is not None:
        return row.level.name, "info"
    is_partial = row.outcome == "passed" and row.score is not None and round(row.score) == 50
    if is_partial:
        return "Partial", "caution"
    return {
        "passed": ("Pass", "success"),
        "failed": ("Fail", "danger"),
        "not_applicable": ("Not applicable", "neutral"),
        "unverifiable": ("Unverifiable", "neutral"),
    }.get(row.outcome, (row.outcome, "neutral"))


def _source_caption(row: CriterionResultOut) -> str:
    """BUG-082: this used to read `row.type` (what the rubric DECLARES the
    criterion to be), while the frontend's identical caption
    (`ResultsTable.tsx`'s `sourceCaption`) reads `row.kind` (how the
    criterion was ACTUALLY checked). They agreed only by coincidence --
    the entire point of the Tier-0/1 cascade is a `semantic` criterion
    decided by a deterministic signal, which is exactly when they diverge.
    Now reads `kind`, same as the frontend, so a criterion that WAS
    decided by a rule says "Rule-checked" here even when the rubric calls
    it semantic."""
    if row.resolution:
        return "Resolved by instructor"
    # BUG-092/UX review finding (2026-08-24): same fix as the frontend's
    # `sourceCaption` (`ResultsTable.tsx`) -- a `not_assessable` criterion
    # is deliberately never AI-graded, but its `kind` is a
    # `CheckKind.semantic` audit-log placeholder (`router.py`), not a real
    # signal that grading happened. Checked ahead of `kind` so the PDF
    # export doesn't claim "AI-graded" for a criterion the router never
    # sent to AI grading at all.
    if row.type == "not_assessable":
        return "Not checked"
    return "Rule-checked" if row.kind == "structural" else "AI-graded"


def _pending_review_reason(outcome: str) -> str:
    return _semantic_support_labels()["pending"]


def _pending_semantic_basis_flowables(
    row: CriterionResultOut, styles: dict[str, ParagraphStyle], *, include_evidence=True
) -> list:
    if row.kind != "semantic" or row.basis != "llm" or row.outcome != "escalated":
        return []
    labels = _semantic_support_labels()
    parts = [
        Paragraph(escape(labels["review"]), styles["body"]),
        Paragraph(escape(labels["qualification"]), styles["body"]),
    ]
    if row.reasoning and row.reasoning.strip():
        parts.append(Paragraph("Recorded AI explanation", styles["body_bold"]))
        parts.append(Paragraph(escape(row.reasoning), styles["body"]))
    else:
        parts.append(Paragraph(escape(labels["missing_explanation"]), styles["body"]))
    if row.evidence and include_evidence:
        parts.append(Paragraph("Recorded passages and locations", styles["body_bold"]))
        for entry in row.evidence:
            parts.append(Paragraph(escape(entry.quote), styles["body"]))
            location = (
                _display_anchor(entry.anchor)
                if entry.anchor.strip()
                else labels["missing_location"]
            )
            parts.append(Paragraph(escape(location), styles["caption"]))
    elif not row.evidence:
        parts.append(Paragraph(escape(labels["missing_excerpt"]), styles["body"]))
    for part in parts:
        if part.style is styles["body_bold"]:
            part.keepWithNext = True
    return parts


def _page_ranges(pages: list[int]) -> str:
    """45, 46, 47, 53 -> "45-47, 53"."""
    runs: list[list[int]] = []
    for page in sorted(pages):
        if runs and page == runs[-1][-1] + 1:
            runs[-1].append(page)
        else:
            runs.append([page])
    return ", ".join(f"{run[0]}-{run[-1]}" if len(run) > 1 else str(run[0]) for run in runs)


def _unread_pages_line(
    coverage: IntegrityCheckStatusOut, label: str, listed: dict[tuple[int, ...], str]
) -> str:
    """'N source pages unassessed', with the pages named the first time a list
    appears. The count and the recorded pages come from different fields, so
    a mismatch is printed as such rather than read as the same pages."""
    count = coverage.n_source_pages_unassessed
    pages = tuple(sorted(set(coverage.source_pages_unassessed or ())))
    line = f"{count} source pages unassessed"
    if not pages:
        return line + " (which pages were not recorded)"
    if pages in listed:
        return line + f" (the pages listed under {listed[pages]})"
    listed[pages] = label
    if len(pages) != count:
        return line + f"; pages recorded ({len(pages)}): {_page_ranges(list(pages))}"
    return line + f" (pages {_page_ranges(list(pages))})"


def _criterion_source_flowables(row: CriterionResultOut, styles: dict[str, ParagraphStyle]) -> list:
    coverage = row.source_coverage
    if coverage is None:
        if row.kind != "semantic":
            return []
        coverage = project_source_coverage(None)
    copy = _native_source_note_copy()
    parts = []
    if coverage.unread_pages:
        parts.append(
            Paragraph(
                escape(
                    copy["criterion_unread_pages"].format(pages=_page_ranges(coverage.unread_pages))
                ),
                styles["body"],
            )
        )
    if coverage.images_not_assessed:
        parts.append(Paragraph(escape(copy["criterion_images_not_read"]), styles["body"]))
    state = coverage.native_math_inventory_state
    count = coverage.n_native_equations_unassessed
    if state == "complete" and count:
        parts.append(
            Paragraph(
                escape(
                    copy["criterion_omitted"].format(
                        count=count,
                        noun=copy["criterion_singular" if count == 1 else "criterion_plural"],
                    )
                ),
                styles["body"],
            )
        )
        if coverage.native_math_excluded_paragraphs:
            parts.append(Paragraph(escape(copy["excluded"]), styles["body"]))
        if coverage.n_native_equations_unlocated:
            parts.append(Paragraph(escape(copy["unlocated_limit"]), styles["body"]))
        parts.append(Paragraph(escape(copy["scope"]), styles["caption"]))
    elif state == "unavailable" or (state == "not_recorded" and row.kind == "semantic"):
        parts.append(Paragraph(escape(copy[state]), styles["body"]))
    if not parts:
        return []
    title = Paragraph(
        escape(copy["criterion_earlier_heading" if row.resolution else "criterion_heading"]),
        styles["body_bold"],
    )
    title.keepWithNext = True
    return [title, *parts]


def _rule_facts_flowables(row: CriterionResultOut, styles: dict[str, ParagraphStyle]) -> list:
    if row.rule_facts is None:
        return []
    paragraphs, headings = rule_facts_presentation(row.rule_facts)
    title = Paragraph(
        escape(rule_facts_copy()["earlier_heading" if row.resolution else "heading"]),
        styles["body_bold"],
    )
    title.keepWithNext = True
    parts = []
    if row.rule_scope_unconfirmed:
        qualification = rule_facts_copy()["scope_qualification"]
        if row.resolution:
            qualification = "Earlier rule record. " + qualification
        parts.append(Paragraph(escape(qualification), styles["body"]))
    parts.append(title)
    for index, text in enumerate(paragraphs):
        parts.append(Paragraph(escape(text), styles["body"]))
        if index == 0:
            for number, heading in enumerate(headings, start=1):
                parts.append(Paragraph(escape(f"{number}. {heading}"), styles["body"]))
    return parts


def _criterion_flowable(
    row: CriterionResultOut,
    styles: dict[str, ParagraphStyle],
    *,
    include_evidence=True,
) -> list:
    title = f"Criterion #{row.criterion_id}: {row.text}" if row.resolution else row.text
    parts = [
        _navigation_heading(
            escape(title), styles["cell_bold"], f"criterion-{row.criterion_id}", title
        )
    ]
    if not row.resolution:
        parts.extend(_criterion_source_flowables(row, styles))
    caption_bits = [] if row.resolution else [_source_caption(row)]
    # V-069 AC5: the decided rung's own points, alongside the level name
    # already shown as the row's Result column — this is the "score" half
    # of AC2's "shows a per-criterion level and score."
    if row.level is not None:
        caption_bits.append(f"{row.level.points:g}/{row.level.max_points:g} pts")
    if row.resolution:
        parts[0].keepWithNext = True
        verb = (
            f"Marked {row.level.name}"
            if row.resolution.type == "mark_level" and row.level is not None
            else RESOLUTION_VERB.get(row.resolution.type, "Judgment recorded")
        )
        parts.append(
            Paragraph(
                f"Instructor judgment recorded. <b>{escape(verb)}.</b> "
                f"{escape(row.resolution.reason)}",
                styles["cell"],
            )
        )
        if row.resolution.type == "needs_document":
            parts.append(Paragraph("No grade recorded.", styles["cell_caption"]))
        if row.resolution.ai_majority_verdict:
            parts.append(
                Paragraph(
                    f"{escape(_semantic_support_labels()['recorded_suggestion'])} "
                    f"{escape(row.resolution.ai_majority_verdict)}.",
                    styles["cell_caption"],
                )
            )
        if row.reasoning and row.reasoning.strip():
            parts.append(
                Paragraph(
                    "<b>Earlier recorded system explanation:</b> " + escape(row.reasoning),
                    styles["cell"],
                )
            )
        if row.reason and row.reason.strip() and row.reason != row.reasoning:
            parts.append(
                Paragraph(
                    "<b>Earlier recorded system note:</b> " + escape(row.reason),
                    styles["cell"],
                )
            )
        if include_evidence:
            for evidence_index, evidence in enumerate(row.evidence, 1):
                parts.append(
                    Paragraph(
                        f"Evidence {evidence_index} of {len(row.evidence)}: Saved passage",
                        styles["body_bold"],
                    )
                )
                parts.append(Paragraph(escape(evidence.quote), styles["cell"]))
                parts.append(
                    Paragraph(
                        f"Anchor: {escape(_display_anchor(evidence.anchor))}",
                        styles["cell_caption"],
                    )
                )
        parts.extend(_criterion_source_flowables(row, styles))
    elif row.evidence and include_evidence:
        for evidence in row.evidence:
            parts.append(Paragraph(escape(evidence.quote), styles["cell"]))
            parts.append(
                Paragraph(
                    f"Anchor: {escape(_display_anchor(evidence.anchor))}", styles["cell_caption"]
                )
            )
        if row.reasoning or row.reason:
            parts.append(Paragraph(escape(row.reasoning or row.reason or ""), styles["cell"]))
    elif row.reasoning or row.reason:
        parts.append(Paragraph(escape(row.reasoning or row.reason or ""), styles["cell"]))
    if not row.resolution and row.reasoning and row.reason and row.reason != row.reasoning:
        parts.append(
            Paragraph("<b>Recorded system note:</b> " + escape(row.reason), styles["cell"])
        )
    if not row.resolution:
        parts.extend(
            Paragraph(escape(line), styles["cell_caption"]) for line in automatic_grade_lines(row)
        )
        caution = automatic_grade_caution(row)
        if caution:
            # An unconfirmed evidence check is a weaker state than a routine
            # caption, so it takes the document's "needs attention" tone
            # (as the screen marks it) instead of faint caption ink.
            caution_style = ParagraphStyle(
                "grade_caution",
                parent=styles["caption_bold"],
                textColor=_TONE_COLORS["caution"][1],
            )
            parts.append(Paragraph(escape(caution), caution_style))
    facts = _rule_facts_flowables(row, styles)
    if facts and not row.resolution:
        parts[0].keepWithNext = True
    parts.extend(facts)
    if caption_bits:
        parts.append(Paragraph(" · ".join(escape(c) for c in caption_bits), styles["cell_caption"]))
    return parts


def _page_evidence_flowables(
    image: PageEvidenceImageOut | None,
    content_width: float,
    styles: dict[str, ParagraphStyle],
    dpi: int,
    image_path=None,
) -> list:
    """V-070: the flag's own rendered submitted page, laid out under its
    excerpt. `image` is None only when this flag was never assessed by
    `app.report.page_images` at all (should not happen for a real export,
    since every flag gets an entry -- defensive, not expected); a real
    entry ALWAYS has either `image_png` or `reason` set (AC3: never a
    silent omission for a purged source, a DOCX source, or an
    unrecoverable anchor)."""
    if image is None:
        return []
    if image.image_png is None:
        # design review finding, 2026-08-25: "zero evidence shown for this
        # flag" is a materially different, weaker state than a routine
        # page-number caption, but rendered in the exact same
        # size/color/weight as one -- easy to skim past. Bumped to the
        # document's own existing "needs attention" tone (the same
        # caution color the rubric-needs-review notice above uses), bold,
        # not a new component.
        no_image_style = ParagraphStyle(
            "no_image_reason",
            parent=styles["caption_bold"],
            textColor=_TONE_COLORS["caution"][1],
        )
        return [Spacer(1, 2), Paragraph(escape(image.reason or ""), no_image_style)]

    native_w_px, native_h_px = source_image_size(image.image_png)
    # The raster was rendered at `dpi`; converting back to points (72/inch)
    # gives the image's real physical size, which is then scaled DOWN only
    # (never up past its native resolution) to fit the content column and
    # the configured max height.
    native_w = native_w_px * 72 / dpi
    native_h = native_h_px * 72 / dpi
    scale = min(
        content_width / native_w, get_settings().export_page_image_max_height / native_h, 1.0
    )

    caption = (
        f"Rendered from the submitted PDF, page {image.page}"
        if image.page
        else "Rendered from the submitted PDF"
    )
    if image.reason:
        caption = f"{caption} · {image.reason}"

    return [
        Spacer(1, 4),
        Image(
            image_path(image.image_png) if image_path else BytesIO(image.image_png),
            lazy=2,
            width=native_w * scale,
            height=native_h * scale,
        ),
        Spacer(1, 2),
        Paragraph(escape(caption), styles["caption"]),
    ]


def _report_footer_parts(report, styles, font, generated_at):
    content_width = A4[0] - 2 * _PRINT_LAYOUT["side_margin"]
    footer_llm_disclosure = _LLM_MODE_DISCLOSURE.get(report.llm_mode)
    is_draft = report.decision is None
    footer_style = ParagraphStyle("footer", parent=styles["caption"], alignment=1)
    footer_mode_style = ParagraphStyle(
        "footer_mode",
        parent=footer_style,
        fontName=f"{font}-Bold",
        textColor=(
            _TONE_COLORS[footer_llm_disclosure[1]][1] if footer_llm_disclosure else _INK_TERTIARY
        ),
    )
    footer_rows = [
        Paragraph(
            '<link color="#005eb8" href="#report-contents">Back to contents</link>', footer_style
        ),
        Paragraph(
            escape(footer_llm_disclosure[0]) if footer_llm_disclosure else "",
            footer_mode_style,
        ),
        Paragraph(
            escape(rubric_section_copy()["footer_basis"]),
            footer_style,
        ),
        Paragraph(
            "DRAFT - NO DECISION RECORDED" if is_draft else "",
            ParagraphStyle("footer_draft", parent=footer_mode_style, textColor=_DRAFT_GRAY),
        ),
    ]
    footer_height = sum(
        max(row.wrap(content_width, A4[1])[1], footer_style.leading)
        + _PRINT_LAYOUT["footer_row_gap"]
        for row in footer_rows
    )
    footer_timestamp = Paragraph(f"Generated {generated_at}", styles["caption"])
    timestamp_height = footer_timestamp.wrap(content_width / 2, A4[1])[1]
    timestamp_y = _PRINT_LAYOUT["footer_bottom"] + footer_height
    bottom_margin = max(
        _PRINT_LAYOUT["bottom_margin"],
        timestamp_y + timestamp_height + _PRINT_LAYOUT["footer_body_gap"],
    )

    return footer_rows, footer_style, footer_timestamp, timestamp_y, bottom_margin


def source_image_print_width():
    return Frame(0, 0, A4[0] - 2 * _PRINT_LAYOUT["side_margin"], A4[1])._aW


def source_image_settings_for(report, settings):
    from app.report.source_print import source_image_height

    font = _presentation_font()
    styles = _styles(font)
    generated_at = _format_date(datetime.now(UTC), with_time=True)
    *_, bottom_margin = _report_footer_parts(report, styles, font, generated_at)
    frame = Frame(
        0,
        0,
        A4[0] - 2 * _PRINT_LAYOUT["side_margin"],
        A4[1] - _PRINT_LAYOUT["top_margin"] - bottom_margin,
    )

    def measured(reference):
        height = source_image_height(
            reference, frame._aW, frame._aH, styles, _PRINT_LAYOUT, settings
        )
        return settings.model_copy(update={"export_page_image_max_height": height})

    return measured


# BUG-549: touching small PDF image pieces are combined into one image before
# checking. Same wording as the report screen (frontend report/imageCoverage.ts).
# "Drawn", not "stored": the count is of placements on the page, and one
# stored image can be drawn many times.
def _pieces_suffix(count: int, merged: int, pieces: int) -> str:
    if not merged:
        return ""
    if merged == 1:
        lead = "," if count == 1 else "; 1"
        return f"{lead} drawn in the PDF as {pieces:,} small touching pieces"
    lead = ", each" if merged == count else f"; {merged}"
    return f"{lead} drawn in the PDF as small touching pieces, {pieces:,} in all"


def _merged_images_line(merged: int, pieces: int) -> str:
    if merged == 1:
        return (
            f"1 listed image occurrence is drawn in the PDF as {pieces:,} small touching "
            "pieces. It was combined into one image when the file was prepared; its content "
            "was not assessed."
        )
    return (
        f"{merged} listed image occurrences are drawn in the PDF as small touching pieces "
        f"({pieces:,} in all). Each was combined into one image when the file was prepared; "
        "their content was not assessed."
    )


def _result_by_chair(report) -> bool:
    """True when the recorded result is the panel chair's, or none is recorded
    yet (the chair is who will record it). An instructor's earlier decision
    keeps the instructor's name."""
    if not report.decision:
        return True
    record = getattr(report, "result_record", None)
    return record is not None and record.recorded_by_role == "panel_chair"


def _result_heading(report) -> str:
    return rubric_section_copy()[
        "result_heading_chair" if _result_by_chair(report) else "result_heading_instructor"
    ]


def _recorded_line(report) -> str:
    """Who recorded the result and when, for the decision record."""
    copy = rubric_section_copy()
    record = getattr(report, "result_record", None)
    when = _format_date(report.decided_at) if report.decided_at else "an unrecorded date"
    if record is not None and record.recorded_by_role == "panel_chair" and record.recorded_by_name:
        return copy["recorded_by_chair"].format(name=record.recorded_by_name, when=when)
    return copy["recorded_by_instructor"].format(when=when)


def _no_result_line(report) -> str:
    """Why no result stands yet: no panel, no chair, or the chair not done."""
    copy = rubric_section_copy()
    if not getattr(report, "panel_assigned", 0):
        return copy["result_no_panel"]
    if not getattr(report, "panel_chair_named", False):
        return copy["result_no_chair"]
    return copy["result_waiting"]


def _missing_sheets_line(report) -> str | None:
    record = getattr(report, "result_record", None)
    if record is None or not record.missing_sheets:
        return None
    return rubric_section_copy()["missing_sheets"].format(names=", ".join(record.missing_sheets))


def _panel_score_flowables(report, styles: dict[str, ParagraphStyle]) -> list:
    """The panel's points per rubric: the mean of the submitted score sheets,
    which is the official reading. The readiness band is printed apart from
    it, as the system's suggestion. Individual sheets are never printed."""
    sections = [
        section
        for section in report.rubric_sections
        if getattr(section, "panel_max_points", None) is not None
    ]
    assigned = getattr(report, "panel_assigned", 0)
    if not assigned:
        return []
    copy = rubric_section_copy()
    flowables: list = [
        Spacer(1, 8),
        Paragraph(escape(copy["panel_heading"]), styles["body_bold"]),
        Paragraph(escape(copy["panel_intro"]), styles["caption"]),
        Paragraph(
            escape(
                copy["panel_progress"].format(
                    submitted=getattr(report, "panel_submitted", 0), assigned=assigned
                )
            ),
            styles["caption"],
        ),
    ]
    for section in sections:
        needed = round(section.panel_max_points * section.pass_mark / 100, 2)
        values = {
            "title": section.title,
            "possible": f"{section.panel_max_points:g}",
            "pass_mark": f"{section.pass_mark:g}",
            "needed": f"{needed:g}",
        }
        if section.panel_points is None:
            line = copy["panel_section_no_mean"].format(**values)
        else:
            line = copy["panel_section"].format(
                mean=f"{section.panel_points:g}", sheets=section.panel_sheets, **values
            )
            line += " " + copy[f"panel_{section.panel_state}"]
        flowables.append(Spacer(1, 2))
        flowables.append(Paragraph(escape(line), styles["caption"]))
    return flowables


def whole_out_of_100(value: float) -> str:
    """A share of possible points as a whole number, rounded half up, the way
    rubric ratings are shown on screen ("43 out of 100", never 42.9)."""
    return str(int(Decimal(str(value)).quantize(Decimal(1), rounding=ROUND_HALF_UP)))


def _so_rollup_flowables(report, styles: dict[str, ParagraphStyle], width: float) -> list:
    """The Student Outcome roll-up as a table: one row per outcome, with the
    points, whose grades they are, and how many criteria count. Suggested
    points carry their label in the row itself, so the number is never read
    without it."""
    if not report.so_rollup:
        # A refresh after the decision is said even when it left no tags.
        if report.so_tags_refreshed_note:
            return [
                Spacer(1, 8),
                Paragraph(escape(so_rollup_copy()["heading"]), styles["body_bold"]),
                Paragraph(escape(report.so_tags_refreshed_note), styles["caption"]),
            ]
        return []
    copy = so_rollup_copy()
    cell = styles["caption"]
    head = styles["caption_bold"]
    rows = [
        [
            Paragraph(escape(copy[key]), head)
            for key in (
                "column_outcome",
                "column_points",
                "column_rating",
                "column_basis",
                "column_criteria",
                "column_rubrics",
            )
        ]
    ]
    pending = []
    for row in report.so_rollup:
        has_points = row.max_points is not None
        rows.append(
            [
                Paragraph(f"<b>{escape(row.code)}</b> {escape(row.title)}", cell),
                Paragraph(
                    escape(
                        f"{row.achieved_points:g}/{row.max_points:g}"
                        if has_points
                        else copy["no_points_scale"]
                    ),
                    cell,
                ),
                Paragraph(
                    escape(
                        copy["rating_cell"].format(rating=whole_out_of_100(row.rating_percent))
                        if has_points and row.rating_percent is not None
                        else ""
                    ),
                    cell,
                ),
                Paragraph(escape(row.rating_basis_label or ""), cell),
                Paragraph(
                    escape(
                        copy["criteria_cell"].format(
                            n_criteria=row.n_criteria,
                            n_levelled=row.n_levelled,
                            n_confirmed=row.n_confirmed,
                            n_proposed=max(row.n_decided - row.n_confirmed, 0),
                        )
                        if row.n_levelled
                        else copy["criteria_cell_no_levels"].format(n_criteria=row.n_criteria)
                    ),
                    cell,
                ),
                Paragraph(escape("; ".join(r.title for r in row.contributing_rubrics)), cell),
            ]
        )
        if row.pending_presentation_points > 0:
            pending.append(
                copy["presentation_pending"].format(
                    code=row.code,
                    set_title=row.so_set_title,
                    points=f"{row.pending_presentation_points:g}",
                )
            )
    table = Table(
        rows,
        colWidths=[width * share for share in (0.27, 0.11, 0.09, 0.22, 0.15, 0.16)],
        repeatRows=1,
        splitInRow=1,
        hAlign="LEFT",
    )
    table.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 0.5, _RULE),
                ("LINEBELOW", (0, 0), (-1, -1), 0.25, _RULE),
                ("BACKGROUND", (0, 0), (-1, 0), _ZEBRA),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ("TOPPADDING", (0, 0), (-1, -1), 3),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ]
        )
    )
    flowables: list = [
        Spacer(1, 8),
        Paragraph(escape(copy["heading"]), styles["body_bold"]),
        Paragraph(escape(copy["intro"]), styles["caption"]),
        Spacer(1, 4),
        table,
    ]
    for note in pending + rollup_notes(report):
        flowables.append(Spacer(1, 2))
        flowables.append(Paragraph(escape(note), styles["caption"]))
    return flowables


def build_report_pdf(data: ReportExportData) -> bytes:
    # File-backed lazy images release their decoded RGB buffers after drawing.
    # The owning build keeps every exact PNG available through all layout passes.
    with source_image_store() as image_path:
        return _build_report_pdf(data, image_path)


def _build_report_pdf(data: ReportExportData, image_path) -> bytes:
    font = _presentation_font()
    styles = _styles(font)
    criterion_styles = {
        **styles,
        "cell": styles["body"],
        "cell_bold": styles["body_bold"],
        "cell_caption": styles["caption"],
    }
    page_index = _ReportPageIndex()
    report = data.report
    is_draft = report.decision is None
    pending = [r for r in report.results if r.outcome in NEEDS_REVIEW_OUTCOMES and not r.resolution]
    export_dpi = get_settings().export_page_image_dpi
    generated_at = _format_date(datetime.now(UTC), with_time=True)
    side_margin = _PRINT_LAYOUT["side_margin"]
    content_width = A4[0] - 2 * side_margin
    footer_rows, footer_style, footer_timestamp, timestamp_y, bottom_margin = _report_footer_parts(
        report, styles, font, generated_at
    )

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        topMargin=_PRINT_LAYOUT["top_margin"],
        bottomMargin=bottom_margin,
        leftMargin=side_margin,
        rightMargin=side_margin,
        title=f"VERIDICAL Readiness Report - {report.manuscript_group_label}",
        author="VERIDICAL",
        subject="Capstone manuscript readiness report",
    )
    content_width = doc.width
    source_frame = Frame(0, 0, doc.width, doc.height)
    source_width = source_frame._aW

    def source_blocks(entries):
        return [
            part
            for entry in entries
            for part in source_evidence_flowables(
                entry,
                source_width,
                styles,
                export_dpi,
                _PRINT_LAYOUT,
                frame_height=source_frame._aH,
                image_path=image_path,
            )
        ]

    def criterion_sources(row):
        return [
            entry
            for entry in (data.source_evidence or ())
            if entry.criterion_id == row.criterion_id
        ]

    flow: list = []
    criterion_sections = {}
    module_sections = {}

    # 1. Title block.
    manuscript_title = report.subject.title or report.manuscript_original_filename
    flow.append(
        _navigation_heading(
            escape(manuscript_title or report.manuscript_group_label),
            styles["title"],
            "report-overview",
            "Report overview",
        )
    )

    if report.subject.basis == "confirmed_assignment_at_check":
        flow.append(
            Paragraph(
                "<b>Members / manuscript authors</b><br/>"
                + escape(", ".join(report.subject.member_names) or "Not recorded"),
                styles["body"],
            )
        )
        flow.append(
            Paragraph(
                "Members are the instructor-confirmed assignment saved for this check. "
                "The title is the group's saved title.",
                styles["caption"],
            )
        )
        if report.subject.title_at_check:
            flow.append(
                Paragraph(
                    "When this check began, the title was recorded as "
                    f"“{escape(report.subject.title_at_check)}”.",
                    styles["caption"],
                )
            )
    else:
        flow.append(
            Paragraph(
                "Manuscript title and authors were not recorded with this check. "
                "The original filename and group label identify this historical report.",
                styles["caption"],
            )
        )
    identity = report.manuscript_group_label
    if report.manuscript_original_filename:
        identity = f"{identity} · {report.manuscript_original_filename}"
    flow.append(Paragraph(escape(identity), styles["meta"]))
    # Every rubric this check applied, first one first; one rubric prints
    # as it always has.
    rubric_titles = [section.title for section in report.rubric_sections] or [report.rubric_title]
    flow.append(Paragraph(escape(" · ".join(rubric_titles)), styles["meta"]))
    flow.append(
        Paragraph(
            f"Generated {generated_at} · Reference: check run #{report.check_run_id}",
            styles["caption"],
        )
    )
    flow.append(Spacer(1, 4))
    flow.append(
        Paragraph(
            "A student capstone project at T.I.P. Manila, not an official T.I.P. system.",
            styles["framing"],
        )
    )
    llm_mode_disclosure = _LLM_MODE_DISCLOSURE.get(report.llm_mode)
    if llm_mode_disclosure is not None:
        disclosure_text, disclosure_tone = llm_mode_disclosure
        disclosure_color = _TONE_COLORS[disclosure_tone][1]
        flow.append(Spacer(1, 6))
        test_mode_tag = Table(
            [
                [
                    Paragraph(
                        disclosure_text,
                        ParagraphStyle(
                            "test_mode_badge",
                            parent=styles["draft_badge"],
                            textColor=disclosure_color,
                        ),
                    )
                ]
            ]
        )
        test_mode_tag.setStyle(
            TableStyle(
                [
                    ("BOX", (0, 0), (-1, -1), 0.75, disclosure_color),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ]
            )
        )
        flow.append(test_mode_tag)
    if report.rubric_needs_review:
        flow.append(Spacer(1, 4))
        flow.append(
            Paragraph(
                escape(
                    "This rubric was activated while the parser's own coverage check "
                    "still flagged it as needing manual completion. Its criteria may not "
                    "fully reflect the required format's source text."
                ),
                ParagraphStyle(
                    "rubric_needs_review",
                    parent=styles["caption"],
                    textColor=_TONE_COLORS["caution"][1],
                ),
            )
        )
    flow.append(Spacer(1, 12))

    summary_start = len(flow)
    # F8.5: show the human decision before the supporting assessment/appendix.
    flow.append(Paragraph(escape(_result_heading(report)), styles["body_bold"]))
    if report.decision:
        flow.append(
            _tone_badge(
                DECISION_LABEL.get(report.decision, report.decision),
                DECISION_TONE.get(report.decision, "neutral"),
                styles,
            )
        )
        if report.decided_at:
            flow.append(
                Paragraph(f"Recorded {_format_date(report.decided_at)}.", styles["caption"])
            )
        missing_line = _missing_sheets_line(report)
        if missing_line:
            flow.append(Paragraph(escape(missing_line), styles["caption"]))
        if pending:
            noun = "criterion remains" if len(pending) == 1 else "criteria remain"
            flow.append(
                Paragraph(f"{len(pending)} {noun} unresolved in this report.", styles["body"])
            )
            if report.decision == "returned":
                flow.append(Paragraph("Returning did not grade or exclude them.", styles["body"]))
            flow.append(Paragraph(rubric_section_copy()["pending_reopen_line"], styles["body"]))
        flow.append(
            Paragraph(
                '<link href="#instructor-decision-record">'
                f"{escape(rubric_section_copy()['record_link'])}</link>",
                styles["caption"],
            )
        )
    else:
        flow.append(Paragraph("Not recorded", styles["body"]))
        flow.append(Paragraph(escape(_no_result_line(report)), styles["caption"]))
    flow.append(Spacer(1, 6))
    unconfirmed = sum(
        row.rule_scope_unconfirmed
        and row.resolution is None
        and row.outcome in {"passed", "failed"}
        for row in report.results
    )
    flow.append(
        Paragraph(
            "Saved readiness band" if unconfirmed else "System readiness", styles["body_bold"]
        )
    )
    reading_note = getattr(report, "system_reading_note", None)
    if reading_note:
        flow.append(Paragraph(escape(reading_note), styles["caption"]))
    # 2. System band and subordinate calculation detail.
    flow.append(
        Paragraph(escape(READINESS_LABEL.get(report.status, report.status)), styles["body"])
    )
    if is_draft:
        flow.append(Spacer(1, 6))
        draft_tag = Table([[Paragraph("DRAFT - NO DECISION RECORDED", styles["draft_badge"])]])
        draft_tag.setStyle(
            TableStyle(
                [
                    ("BOX", (0, 0), (-1, -1), 0.75, _DRAFT_GRAY),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ]
            )
        )
        flow.append(draft_tag)
    flow.append(Spacer(1, 6))
    calculation_details = []
    # BUG-133 (ground rule 8): this used to render in `styles["score"]"
    # (20pt bold) -- twice the size of the readiness-band badge above it
    # (`body_bold`, 10pt) and completely unlabeled, so the composite
    # percentage visually dominated the band it's supposed to be
    # subordinate to. Ground rule 8's own text: "the verdict the
    # instructor sees is the band... The number still exists -- it just
    # is not what the instructor reads... still appears in... the
    # exported detail." Restyled to the same small, explicitly-attributed
    # treatment already established for `levelled_rating` a few lines
    # below (owner-approved 2026-08-25) -- reproducible, present, never
    # the headline.
    if report.composite_score is not None:
        label = {
            "recorded_decision": "Recorded composite detail",
            "recomputed_without_recorded_breakdown": (
                "Recomputed composite detail under the current policy"
            ),
        }.get(report.assessment_provenance, "Composite score")
        qualification = (
            "partial criterion coverage; not the readiness verdict"
            if pending
            else "reproducible detail, not the verdict; see the readiness band above"
        )
        displayed_score = round(
            report.composite_score, get_settings().export_numeric_detail_decimal_places
        )
        calculation_details.append(
            Paragraph(
                f"{label}: {displayed_score}% ({qualification}).",
                styles["caption"],
            )
        )
    else:
        calculation_details.append(Paragraph("Composite detail: not available.", styles["caption"]))
    if unconfirmed:
        noun = "result" if unconfirmed == 1 else "results"
        flow.append(
            Paragraph(
                f"Complete-requirement coverage is unconfirmed for {unconfirmed} recorded rule "
                f"{noun}. Review the criterion records before relying on this saved band.",
                styles["body"],
            )
        )
    if pending:
        flow.append(
            Paragraph(
                f"Assessment coverage is incomplete: {len(pending)} of {len(report.results)} "
                "criteria remain unresolved. This is not an assessment of every criterion.",
                styles["body"],
            )
        )
    calculation_details.append(
        Paragraph(
            f"Ready at {report.thresholds['ready_min_score']}% or above. "
            f"Not Ready at {report.thresholds['not_ready_max_score']}% or below.",
            styles["meta"],
        )
    )
    calculation_details.append(Spacer(1, 4))
    calculation_details.append(Paragraph(escape(_explainer(report)), styles["body"]))
    # V-069 AC2/AC5: the rubric's own institutional RATING, transcribed --
    # owner-approved treatment (2026-08-25): shown as a small, clearly-
    # attributed line (ground rule 8) -- the same treatment BUG-133 later
    # extended to the composite score above, once both existed side by
    # side and made the contrast concrete. Absent whenever no criterion in
    # this rubric is levelled (AC3).
    # V-099 (D-038): one such line per applied rubric, each followed by its
    # pass mark. A report saved without sections prints the single line it
    # always did.
    section_copy = rubric_section_copy()
    several_rubrics = len(report.rubric_sections) > 1
    if report.readiness_basis:
        calculation_details.append(Spacer(1, 4))
        calculation_details.append(Paragraph(escape(report.readiness_basis), styles["caption"]))
    rated = (
        [(section, section) for section in report.rubric_sections]
        if report.rubric_sections
        else [(None, report.levelled_rating)]
    )
    for section, lr in rated:
        if lr is None or lr.max_points is None:
            if section is not None and several_rubrics:
                calculation_details.append(Spacer(1, 4))
                calculation_details.append(
                    Paragraph(
                        escape(section_copy["no_points_scale"].format(title=section.title)),
                        styles["caption"],
                    )
                )
        elif lr.n_decided > 0:
            label = (
                section_copy["formula_label_named"].format(title=section.title)
                if several_rubrics
                else section_copy["formula_label_alone"]
            )
            calculation_details.append(Spacer(1, 4))
            calculation_details.append(
                Paragraph(
                    escape(
                        f"{label}: {lr.achieved_points:g}/{lr.max_points:g} points = "
                        f"{lr.rating_percent}% ({lr.n_decided} of {lr.n_levelled} levelled "
                        "criteria with recorded grades). "
                        + (
                            "Other criteria remain ungraded or unresolved as recorded. "
                            if lr.n_decided < lr.n_levelled
                            else ""
                        )
                        + "This is the rubric's formula, not the VERIDICAL readiness verdict."
                    ),
                    styles["caption"],
                )
            )
        if section is not None:
            for note in section_notes(section):
                calculation_details.append(Spacer(1, 2))
                calculation_details.append(Paragraph(escape(note), styles["caption"]))
    # V-101: the Student Outcome roll-up follows the rubric sections it is
    # built from. Not printed when no applied criterion is tagged.
    calculation_details.extend(_so_rollup_flowables(report, styles, source_width))
    calculation_details.extend(_panel_score_flowables(report, styles))
    calculation_start = len(flow)
    flow.append(
        _navigation_heading(
            "Calculation details", styles["h2"], "calculation-details", "Calculation details"
        )
    )
    calculation_intro = Paragraph(
        "These recorded values explain the calculation. "
        "The readiness band and instructor decision are shown above.",
        styles["caption"],
    )
    calculation_intro.keepWithNext = True
    flow.append(calculation_intro)
    flow.extend(calculation_details)
    flow.append(Spacer(1, 10))

    calculation_section = flow[calculation_start:]
    cover = flow[:calculation_start]
    card_label = (
        _result_heading(report)
        if report.decision
        else rubric_section_copy()["card_label_no_result"]
    )
    card_verdict = (
        DECISION_LABEL.get(report.decision, report.decision)
        if report.decision
        else READINESS_LABEL.get(report.status, report.status)
    )
    card = Table(
        [
            [Paragraph(card_label, styles["caption_bold"])],
            [Paragraph(escape(card_verdict), styles["verdict"])],
        ],
        colWidths=[source_width],
        hAlign="LEFT",
        cornerRadii=[8, 8, 8, 8],
    )
    card.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), _ZEBRA),
                ("BOX", (0, 0), (-1, -1), 0.5, _RULE),
                ("LEFTPADDING", (0, 0), (-1, -1), 16),
                ("RIGHTPADDING", (0, 0), (-1, -1), 16),
                ("TOPPADDING", (0, 0), (-1, -1), 12),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 12),
            ]
        )
    )
    cover.insert(summary_start, card)
    cover.insert(summary_start + 1, Spacer(1, 14))
    flow = [
        _navigation_heading(
            "Grades at a glance", styles["h2"], "report-grades", "Grades at a glance"
        ),
        Paragraph(
            "Read each recorded grade with its explanation and manuscript evidence. "
            "Findings are review prompts, not a second set of grades.",
            styles["body"],
        ),
        Spacer(1, 14),
    ]
    # With several rubrics, each rubric's grades are listed under its name.
    glance_headings = (
        {
            section.criteria[0].criterion_id: section.title
            for section in report.rubric_sections
            if section.criteria
        }
        if len(report.rubric_sections) > 1
        else {}
    )
    for row in report.results:
        if row.criterion_id in glance_headings:
            flow.append(
                Paragraph(
                    escape(
                        rubric_section_copy()["glance_heading"].format(
                            title=glance_headings[row.criterion_id]
                        )
                    ),
                    styles["body_bold"],
                )
            )
            flow.append(Spacer(1, 8))
        label, _tone = _result_display(row)
        if row.outcome in NEEDS_REVIEW_OUTCOMES and not row.resolution:
            label = {
                "escalated": "Needs review",
                "unverifiable": "Not assessed: source could not be verified",
                "api_down": "Not assessed: service unavailable",
                "quota_exhausted": "Not assessed: AI capacity reached",
            }.get(row.outcome, label)
        flow.append(
            Paragraph(
                f'<link href="#criterion-{row.criterion_id}"><b>{escape(row.text)}</b></link>',
                styles["body"],
            )
        )
        flow.append(
            Paragraph(
                f'<link color="#005eb8" href="#criterion-{row.criterion_id}">'
                f"{escape(label)}</link>. "
                + (
                    "Instructor judgment recorded."
                    if row.resolution
                    else "Recorded system outcome."
                ),
                styles["body"],
            )
        )
        flow.append(Spacer(1, 20))
    flow.append(Spacer(1, _PRINT_LAYOUT["source_entry_gap"]))

    grade_overview = flow
    flow = []
    if data.source_evidence:
        included = sum(entry.image.image_png is not None for entry in data.source_evidence)
        without_image = len(data.source_evidence) - included
        flow.append(
            Paragraph(
                f"{included} source image{'s' if included != 1 else ''} included. "
                f"{without_image} recorded evidence "
                f"{'entry is' if without_image == 1 else 'entries are'} shown "
                "without an image; see their individual notes.",
                styles["caption"],
            )
        )
        flow.append(Spacer(1, _PRINT_LAYOUT["source_entry_gap"]))

    # 3. Pending escalations. BUG-081: this used to be gated on `is_draft`,
    # so a criterion still escalated at decide time (blocked in the normal
    # flow by `decide_report`'s own gate, `service.py`, but not something
    # this rendering function should assume will always hold -- data can
    # predate that gate or reach here by a path this function doesn't
    # control) fell out of BOTH this section and the Criteria Results
    # table below (`shown_ids` excludes pending rows unconditionally) --
    # disappearing from the decided PDF entirely while `EscalatedPanel.tsx`
    # still showed it on screen. Render it either way; only the wording
    # changes with `is_draft`.
    pending_intro_start = len(flow)
    if pending:
        flow.append(
            Paragraph(
                escape(
                    rubric_section_copy()[
                        "pending_heading_draft" if is_draft else "pending_heading_recorded"
                    ]
                ),
                styles["h2"],
            )
        )
        if not is_draft:
            flow.append(
                Paragraph(escape(rubric_section_copy()["pending_note_recorded"]), styles["body"])
            )
        for row in pending:
            criterion_start = len(flow)
            block = [
                _navigation_heading(
                    f"Criterion #{row.criterion_id}: {escape(row.text)} "
                    f"<i>({_format_weight_importance(row.weight_importance, long=True)})</i>",
                    styles["body_bold"],
                    f"criterion-{row.criterion_id}",
                    f"Criterion #{row.criterion_id}: {row.text}",
                ),
                *_criterion_source_flowables(row, styles),
                Paragraph(escape(_pending_review_reason(row.outcome)), styles["body"]),
                *(
                    [Paragraph(escape(row.reason), styles["body"])]
                    if row.reason and row.reason.strip()
                    else []
                ),
                Paragraph(
                    escape(
                        rubric_section_copy()[
                            "pending_row_draft" if is_draft else "pending_row_recorded"
                        ]
                    ),
                    styles["body_bold"],
                ),
            ]
            for part in block:
                part.keepWithNext = True
            flow.append(
                PTOContainer(
                    [
                        *block,
                        *_rule_facts_flowables(row, styles),
                        *_pending_semantic_basis_flowables(
                            row, criterion_styles, include_evidence=data.source_evidence is None
                        ),
                        *source_blocks(criterion_sources(row)),
                    ],
                    header=[
                        Paragraph(
                            escape(f"Criterion #{row.criterion_id} (continued)"),
                            styles["caption_bold"],
                        )
                    ],
                )
            )
            flow.append(Spacer(1, 6))
            criterion_sections[row.criterion_id] = flow[criterion_start:]
            del flow[criterion_start:]
        flow.append(Spacer(1, 6))

    pending_intro = flow[pending_intro_start:]
    del flow[pending_intro_start:]

    # 4. Flags.
    if (
        report.integrity_check_status
        or report.historical_citation_title_unverified
        or report.historical_native_math_unverified
    ):
        flow.append(Paragraph("Assessment limits", styles["h2"]))
        if report.historical_native_math_unverified:
            flow.append(
                Paragraph(
                    escape(_coverage_labels()["historical_native_math_unverified"]), styles["body"]
                )
            )
        if report.historical_citation_title_unverified:
            flow.append(
                Paragraph(
                    escape(_coverage_labels()["historical_citation_title_unverified"]),
                    styles["body"],
                )
            )
        coverages = sorted(
            report.integrity_check_status,
            key=lambda value: _CHECK_KIND_ORDER.get(value.check_kind, len(_CHECK_KIND_ORDER)),
        )
        native_notes, native_references = group_native_source_notes(coverages)
        # Checks usually share one unread-page list; print it once and point
        # the later checks back to it.
        listed_pages: dict[tuple[int, ...], str] = {}
        for coverage, native_reference in zip(coverages, native_references, strict=True):
            label = _CHECK_KIND_LABEL.get(coverage.check_kind, coverage.check_kind)
            reason = _coverage_labels().get(
                coverage.coverage_reason,
                (coverage.coverage_reason or coverage.outcome).replace("_", " "),
            )
            if coverage.coverage_reason == "statistical_notation_unassessed":
                key = (
                    "statistical_notation_partial"
                    if coverage.analysis_coverage == "partial"
                    else "statistical_notation_unsupported"
                )
                reason = (
                    _coverage_labels()[key] + " " + _coverage_labels()["statistical_notation_limit"]
                ).rstrip(".")
            elif coverage.assessment_scope == "reference_metadata_only":
                reason = (
                    "Partially assessed. Reference details were checked where possible. "
                    "Citation matching and claim support across the manuscript were not assessed"
                    if coverage.analysis_coverage == "partial"
                    else "Not assessed. Reference entries were retained, but their details "
                    "could not be checked. Citation matching and claim support across the "
                    "manuscript were not assessed"
                )
            elif coverage.assessment_scope == "available_text_and_tables":
                reason = (
                    "Partially assessed. Statistical statements were extracted from readable "
                    "text or tables. Some source content remains unassessed. "
                    "This limit is not a statistical error"
                    if coverage.analysis_coverage == "partial"
                    else "Not assessed. No supported statistical statements were found in "
                    "the text and tables used by this check. Unassessed source content may "
                    "contain information this check missed. This does not mean the manuscript "
                    "contains no statistics"
                )
            elif coverage.analysis_coverage == "unsupported":
                reason = (
                    "Not assessed. VERIDICAL could not establish a reliable source for this check. "
                    "No conclusion was made"
                )
            if (
                coverage.statistical_notation_unassessed is True
                and coverage.coverage_reason != "statistical_notation_unassessed"
            ):
                key = (
                    "statistical_notation_partial"
                    if coverage.analysis_coverage == "partial"
                    else "statistical_notation_unsupported"
                )
                reason = (
                    reason.rstrip(".")
                    + ". "
                    + _coverage_labels()[key]
                    + " "
                    + _coverage_labels()["statistical_notation_limit"]
                ).rstrip(".")
            counts = []
            if coverage.n_source_candidates_withheld:
                counts.append(
                    f"{coverage.n_source_candidates_withheld} selected comparison candidates "
                    "were withheld because their source could not be verified"
                )
            if coverage.assessment_scope == "reference_metadata_only":
                counts.append(
                    f"{coverage.n_reference_metadata_attempted} reference checks attempted"
                    if coverage.n_reference_metadata_attempted is not None
                    else "The number of attempted reference checks was not recorded"
                )
            if coverage.n_metadata_api_down:
                counts.append(
                    f"{coverage.n_metadata_api_down} source checks could not reach "
                    "an external service"
                )
            if coverage.n_source_pages_unassessed:
                counts.append(_unread_pages_line(coverage, label, listed_pages))
            if coverage.pages_not_compared:
                counts.append(f"Pages not compared: {_page_ranges(coverage.pages_not_compared)}")
            elif coverage.not_compared_from:
                counts.append(
                    f"Not compared from {_display_anchor(coverage.not_compared_from)} "
                    "to the end of the document"
                )
            if coverage.n_metadata_skipped_insufficient:
                counts.append(f"{coverage.n_metadata_skipped_insufficient} references unverified")
            if coverage.n_claim_support_unassessed:
                counts.append(
                    f"{coverage.n_claim_support_unassessed} sources with unassessed claim support"
                )
            if coverage.n_skipped_quota:
                counts.append(
                    f"{coverage.n_skipped_quota} items skipped because AI capacity was unavailable"
                )
            if coverage.n_skipped_api_down:
                counts.append(
                    f"{coverage.n_skipped_api_down} items skipped because a service was unavailable"
                )
            if coverage.n_skipped_parse_failure:
                counts.append(
                    f"{coverage.n_skipped_parse_failure} items skipped because the model "
                    "response could not be validated"
                )
            if coverage.n_linkage_unassessed:
                counts.append(f"{coverage.n_linkage_unassessed} reference links remain unassessed")
            if coverage.n_images_unassessed:
                noun = "occurrence" if coverage.n_images_unassessed == 1 else "occurrences"
                counts.append(f"{coverage.n_images_unassessed} image {noun} unassessed")
            merged = [
                item.piece_count for item in coverage.image_coverage_items if item.piece_count > 1
            ]
            if merged:
                counts.append(_merged_images_line(len(merged), sum(merged)).rstrip("."))
            if coverage.n_image_occurrences_omitted:
                counts.append(
                    f"{coverage.n_image_occurrences_omitted} additional drawing occurrences "
                    "exceeded the inventory limit"
                )
            if coverage.n_equations_unassessed:
                noun = "equation" if coverage.n_equations_unassessed == 1 else "equations"
                counts.append(
                    f"{coverage.n_equations_unassessed} {noun} transcribed but not evaluated"
                )
            if native_reference is not None:
                counts.append(f"Native source coverage: note {native_reference}")
            if coverage.n_recovery_figures_unassessed or coverage.n_recovery_tables_unassessed:
                counts.append(
                    f"{coverage.n_recovery_figures_unassessed} figure and "
                    f"{coverage.n_recovery_tables_unassessed} table recovery proposals unassessed"
                )
            text = f"{label}: {reason}. " + "; ".join(counts)
            flow.append(Paragraph(escape(text), styles["body"]))
            image_locations = {}
            for item in coverage.image_coverage_items:
                anchor = (
                    f"Page {item.page}"
                    if item.page is not None
                    else f"Extracted paragraph {item.paragraph + 1}"
                    if item.paragraph is not None
                    else "Source location unavailable"
                )
                key = anchor, item.reason
                count, merged_here, pieces = image_locations.get(key, (0, 0, 0))
                # Only merged images count pieces; a plain image is not "a piece".
                is_merged = item.piece_count > 1
                image_locations[key] = (
                    count + 1,
                    merged_here + int(is_merged),
                    pieces + (item.piece_count if is_merged else 0),
                )
            for (anchor, image_reason), (count, merged_here, pieces) in image_locations.items():
                label = _image_coverage_labels().get(image_reason, "Image content unassessed")
                occurrences = "image occurrence" if count == 1 else "image occurrences"
                # Merged images still say how many pieces they hold, so a page
                # of tiles never reads as one small picture (BUG-532).
                made_of = _pieces_suffix(count, merged_here, pieces)
                flow.append(
                    Paragraph(
                        escape(f"{anchor}: {label} ({count} {occurrences}{made_of})."),
                        styles["caption"],
                    )
                )
        for note in native_notes:
            print_frame = Frame(0, 0, doc.width, doc.height)
            flow.extend(
                _native_source_note_flowables(note, styles, (print_frame._aW, print_frame._aH))
            )
        flow.append(
            Paragraph(
                "These are coverage limitations, not findings against the manuscript. "
                "No flag does not mean that every check completed.",
                styles["body"],
            )
        )
    if data.unassessed_references:
        flow.append(Paragraph("Reference entries with assessment limits", styles["h3"]))
        flow.append(
            Paragraph(
                "Entry numbers below are positions in this run's saved reference list. "
                "These are coverage notices, not findings against the manuscript.",
                styles["caption"],
            )
        )
        for entry in data.unassessed_references:
            if entry.status == "api_down":
                reason = "The external service was unavailable; verification did not complete."
            elif entry.reason == "ambiguous_identifier_wrap":
                reason = "A split source identifier could not be reconstructed reliably."
            elif entry.reason == "unsupported_reference_structure":
                reason = "The reference could not be parsed reliably enough for verification."
            elif entry.reason in _coverage_labels():
                reason = _coverage_labels()[entry.reason]
            else:
                reason = (
                    "This reference was not fully assessed. "
                    f"Recorded lookup status: {entry.status.replace('_', ' ')}."
                )
            attempted = (
                "A lookup was attempted." if entry.lookup_attempted else "No lookup was attempted."
            )
            flow.append(
                Paragraph(
                    escape(
                        f"Reference entry {entry.reference_order_index + 1}: {reason} {attempted}"
                    ),
                    styles["body"],
                )
            )
    if data.report.figure_readings:
        readings = data.report.figure_readings
        available = [item for item in readings if item.status == "available"]
        flow.append(Paragraph("Saved image descriptions", styles["h2"]))
        flow.append(
            Paragraph(
                escape(
                    f"Descriptions of what an image shows are saved for {len(available)} of "
                    f"{len(readings)} image "
                    f"{'occurrence' if len(readings) == 1 else 'occurrences'}. "
                    f"{len(readings) - len(available)} "
                    f"{'has' if len(readings) - len(available) == 1 else 'have'} "
                    "no description. They are not table or equation readings and are not "
                    "counted toward any grade. A description does not show that statistical "
                    "values in images were checked or that rubric criteria were met."
                ),
                styles["body"],
            )
        )

        def figure_anchor(item):
            location = item.source_binding.get("locator", {})
            if not isinstance(location, dict):
                location = {}
            return (
                f"Extracted paragraph {location['paragraph'] + 1}"
                if type(location.get("paragraph")) is int
                else f"Page {location['page']}"
                if type(location.get("page")) is int
                else "Source location unavailable"
            )

        reading_groups = []
        for item in readings:
            if (
                item.status != "available"
                and reading_groups
                and reading_groups[-1][0].status == item.status
                and reading_groups[-1][0].reason == item.reason
            ):
                reading_groups[-1].append(item)
            else:
                reading_groups.append([item])
        for reading_group in reading_groups:
            item = reading_group[0]
            anchor = figure_anchor(item)
            if item.status != "available":
                flow.append(
                    Paragraph(
                        "No saved description is available for "
                        + (
                            "this image entry."
                            if len(reading_group) == 1
                            else f"these {len(reading_group)} image entries."
                        ),
                        styles["body"],
                    )
                )
                flow.append(
                    Paragraph(
                        escape(
                            "; ".join(
                                f"Source image {value.image_index + 1} - {figure_anchor(value)}"
                                for value in reading_group
                            )
                        ),
                        styles["body"],
                    )
                )
                flow.append(
                    Paragraph(
                        escape(f"Recorded status: {item.status}. Recorded reason: {item.reason}"),
                        styles["caption"],
                    )
                )
                continue
            flow.append(
                Paragraph(
                    escape(
                        f"Source image {item.image_index + 1} - {anchor}: "
                        f"{item.status}. {item.reason}"
                    ),
                    styles["body"],
                )
            )
            if item.status == "available":
                for text in [
                    item.visible_content,
                    "Visible labels: " + "; ".join(item.visible_labels),
                    "Limits: " + "; ".join(item.limitations),
                    item.support_reason,
                ]:
                    if text:
                        flow.append(Paragraph(escape(text), styles["body"]))
                if item.source_caption:
                    flow.append(
                        Paragraph(
                            escape("Nearby source caption: " + item.source_caption),
                            styles["caption"],
                        )
                    )
    if data.report.historical_semantic_support_unverified:
        labels = _semantic_support_labels()
        flow.append(Paragraph(escape(labels["title"]), styles["h2"]))
        flow.append(Paragraph(escape(labels["body"]), styles["body"]))
    source_details = flow
    flow = []
    # Saved "could not determine" agreement rows make no claim; they are listed
    # once with the undecided pairs, not given a page each or counted.
    undecided_legacy = [flag for flag in data.flags if _is_legacy_undecided(flag)]
    listed_flags = [flag for flag in data.flags if not _is_legacy_undecided(flag)]
    undecided_section = _undecided_pairs_flowables(report, undecided_legacy, styles)
    other_flag_count = sum(not _is_optional_comparison_lead(flag) for flag in listed_flags)
    lead_count = len(listed_flags) - other_flag_count
    flag_intro = [Paragraph("Integrity review", styles["h2"])]
    scope_label, scope_detail = statistical_scope_copy(report.statistical_check_scope)
    flag_intro.append(
        Paragraph(
            f"Other integrity records: {other_flag_count}. "
            f"Optional comparison leads: {lead_count}.",
            styles["body"],
        )
    )
    docx_source = data.source_format == "docx" or any(
        image.reason_code == "docx_layout" for image in data.page_images.values()
    )
    if docx_source:
        flag_intro.append(
            Paragraph(
                "This manuscript was submitted as a DOCX. Evidence below uses saved text "
                "and source locations; original Word pages are not reproduced.",
                styles["caption"],
            )
        )
    flag_intro.append(
        Paragraph(
            "Possible inconsistencies found by VERIDICAL's integrity checks (F4 to F7), not "
            "accusations.",
            styles["caption_italic"],
        )
    )
    flag_intro.append(Spacer(1, 6))
    scope_emitted = False
    recency_emitted = False
    if not listed_flags:
        flow.extend(flag_intro)
        flow.append(
            Paragraph(
                "No integrity flags were recorded. Read the check coverage and originality "
                "scope before interpreting this as an absence of issues.",
                styles["body"],
            )
        )
    else:
        identities = _review_record_identities(listed_flags)
        by_kind: dict[tuple[str, bool], list[FlagSummaryOut]] = {}
        for f in listed_flags:
            by_kind.setdefault((f.check_kind, _is_optional_comparison_lead(f)), []).append(f)
        for kind, optional in sorted(
            by_kind, key=lambda key: (key[1], _CHECK_KIND_ORDER.get(key[0], len(_CHECK_KIND_ORDER)))
        ):
            group = by_kind[(kind, optional)]
            group_start = len(flow)
            if optional:
                group = sorted(group, key=lambda flag: flag.id)
            category_heading = Paragraph(
                f"Optional comparison leads ({len(group)})"
                if optional
                else f"{_CHECK_KIND_LABEL.get(kind, kind).upper()} ({len(group)})",
                styles["h3"],
            )
            for group_index, f in enumerate(group):
                if group_index:
                    flow.append(PageBreak())
                detail = data.flag_details.get(f.id, FlagExportDetailOut())
                common_entries = [
                    entry for entry in (data.source_evidence or ()) if entry.flag_id == f.id
                ]
                record_identity = identities[f.id]
                issue = _issue_title(detail.issue or f.problem_kind)
                severity_label = {
                    "high": "High severity",
                    "med": "Medium severity",
                    "low": "Low severity",
                }.get(f.severity, f.severity)
                # Bold weight for High only -- a grayscale-safe signal that
                # survives a printed/photocopied page where the tone color
                # alone would not (extends the on-screen "never color
                # alone" rule to a channel print actually needs).
                caption_style = (
                    styles["caption_bold"]
                    if f.severity == "high" and not optional
                    else styles["caption"]
                )
                caption_text = f"Anchor: {escape(_display_anchor(f.page_anchor))} · " + (
                    "Comparison lead: not scored" if optional else escape(severity_label)
                )
                if f.overridden:
                    caption_text += " · Overridden"
                elif f.finding_confirmed:
                    caption_text += " · Confirmed"
                if f.affects_readiness is False and not optional:
                    caption_text += " · Not scored"
                header = Paragraph(caption_text, caption_style)
                excerpt = Paragraph(escape(f.evidence_excerpt), styles["body"])
                # design review finding, 2026-08-25 (measured against a
                # real 34-flag export: EVERY flag's own rendered page image
                # trails onto the following page, so a page opening
                # directly into "Anchor: p. N · ..." metadata -- the same
                # weight/color as the CLOSING caption of the flag before it
                # -- is this document's default reading experience, not an
                # edge case). A hairline rule reused from the Criteria
                # Results table's own existing convention (`_RULE`) marks
                # "a new flag starts here" regardless of what's above it on
                # the page, glued to the header it introduces so it can
                # never appear detached from it.
                divider = HRFlowable(
                    width=content_width, thickness=0.5, color=_RULE, spaceBefore=6, spaceAfter=6
                )
                heading = _navigation_heading(
                    escape(f"{record_identity}: {issue}"),
                    styles["h3"],
                    f"finding-{f.id}",
                    f"{record_identity}: {issue}",
                    level=1,
                )
                evidence_label = Paragraph(
                    "System comparison summary"
                    if detail.evidence_is_summary
                    else "Manuscript evidence",
                    styles["caption_bold"],
                )
                prefix = list(flag_intro) + [category_heading] if group_index == 0 else []
                if optional and group_index == 0:
                    prefix.append(
                        Paragraph(
                            "Each record is a saved comparison lead. Records can overlap or cover "
                            "different scopes. These leads do not affect readiness or block the "
                            "instructor decision.",
                            styles["body"],
                        )
                    )
                if kind == "originality_reuse" and group_index == 0 and not scope_emitted:
                    prefix.extend(_originality_scope_flowables(data, styles))
                    scope_emitted = True
                if kind == "citation_integrity" and group_index == 0 and not recency_emitted:
                    prefix.extend(_citation_recency_flowables(data, styles))
                    recency_emitted = True
                flag_intro = []
                local_start = [divider, heading, header, evidence_label]
                start_items = [*prefix, *local_start]
                for item in start_items:
                    item.keepWithNext = True
                emitted_sources = source_blocks(common_entries)
                leading_excerpt = [] if any(entry.quote for entry in common_entries) else [excerpt]
                explanation = []
                explanation.append(
                    Paragraph(
                        (
                            "<b>Original recorded explanation:</b> "
                            if detail.citation_metadata_review_warning
                            else "<b>Recorded reason:</b> "
                        )
                        + escape(
                            detail.reasoning
                            or (
                                "The legacy explanation is not reproduced because current "
                                "comparison policy removes outdated or identifying wording."
                                if detail.recorded_explanation_withheld
                                else None
                            )
                            or "No separate explanation was saved for this finding."
                        ),
                        styles["body"],
                    )
                )
                if detail.current_guidance:
                    explanation.append(
                        Paragraph(
                            "<b>Current comparison guidance:</b> "
                            + escape(detail.current_guidance),
                            styles["body"],
                        )
                    )
                if detail.evidence_unavailable:
                    explanation.append(
                        Paragraph(
                            "Supporting comparison evidence was not available for this finding.",
                            styles["body"],
                        )
                    )
                if f.overridden and detail.override_reason:
                    explanation.append(
                        Paragraph(
                            "<b>Recorded instructor judgment:</b> "
                            + escape(detail.override_reason),
                            styles["body"],
                        )
                    )
                elif f.finding_confirmed and not f.overridden:
                    judgment = "Confirmed"
                    if detail.finding_confirmed_at is not None:
                        recorded_at = detail.finding_confirmed_at
                        timestamp = (
                            _format_date(recorded_at.astimezone(UTC), with_time=True)
                            if recorded_at.utcoffset() is not None
                            else recorded_at.isoformat()
                        )
                        judgment += f" ({timestamp})"
                    if detail.finding_confirm_note:
                        judgment += ". " + detail.finding_confirm_note
                    explanation.append(
                        Paragraph(
                            "<b>Recorded instructor judgment:</b> " + escape(judgment),
                            styles["body"],
                        )
                    )

                finding = [*start_items, *explanation, *leading_excerpt, *emitted_sources]
                grouped_height = None
                if (
                    not explanation
                    and not leading_excerpt
                    and emitted_sources
                    and isinstance(emitted_sources[0], Table)
                ):
                    # Use a finite-height row: KeepTogether's sentinel height inside
                    # PTOContainer can detach the source or insert an empty page.
                    def grouped_start(parts):
                        block = Table(
                            [[parts]],
                            colWidths=[source_width],
                            splitByRow=1,
                            splitInRow=0,
                            hAlign="LEFT",
                        )
                        block.setStyle(
                            TableStyle(
                                [
                                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                                    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                                    ("TOPPADDING", (0, 0), (-1, -1), 0),
                                    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                                ]
                            )
                        )
                        return block

                    continued_height = Paragraph(
                        escape(f"{record_identity} (continued)"), styles["caption_bold"]
                    ).wrap(source_width, source_frame._aH)[1]
                    grouped = grouped_start([*local_start, emitted_sources[0]])
                    local_height = grouped.wrap(source_width, source_frame._aH)[1]
                    if local_height + continued_height <= source_frame._aH:
                        with_prefix = grouped_start([*prefix, *local_start, emitted_sources[0]])
                        prefix_height = with_prefix.wrap(source_width, source_frame._aH)[1]
                        if prefix_height + continued_height <= source_frame._aH:
                            finding = [with_prefix, *emitted_sources[1:]]
                            grouped_height = prefix_height
                        else:
                            finding = [*prefix, grouped, *emitted_sources[1:]]
                if grouped_height is not None:
                    flow.append(CondPageBreak(grouped_height))
                elif finding[0] is start_items[0]:
                    # Text-first and oversized entries keep their existing split/
                    # continuation behavior. Reserve actual emitted text, never an
                    # omitted summary excerpt in place of its bound source packet.
                    start_height = 0
                    previous_space = 0
                    for item in start_items:
                        start_height += max(previous_space, item.getSpaceBefore())
                        start_height += item.wrap(source_width, source_frame._aH)[1]
                        previous_space = item.getSpaceAfter()
                    first_evidence = (leading_excerpt + emitted_sources)[:1]
                    if first_evidence:
                        start_height += previous_space + min(
                            first_evidence[0].wrap(source_width, source_frame._aH)[1],
                            styles["body"].leading * _PRINT_LAYOUT["minimum_evidence_lines"],
                        )
                    if start_height <= source_frame._aH:
                        flow.append(CondPageBreak(start_height))
                if detail.citation_metadata_review_warning:
                    finding.extend(
                        [
                            Paragraph(
                                escape(
                                    _coverage_labels()["historical_citation_title_warning_title"]
                                ),
                                styles["body_bold"],
                            ),
                            Paragraph(
                                escape(_coverage_labels()[detail.citation_metadata_review_warning]),
                                styles["body"],
                            ),
                        ]
                    )
                if detail.source_identifier:
                    finding.append(
                        Paragraph(
                            f"<b>Source identifier:</b> {escape(detail.source_identifier)}",
                            styles["body"],
                        )
                    )
                for comparison in detail.comparisons:
                    if any(
                        entry.quote == comparison.text and entry.anchor == comparison.anchor
                        for entry in common_entries
                    ):
                        context_label = Paragraph(escape(comparison.label), styles["caption_bold"])
                        context_label.keepWithNext = True
                        finding.append(context_label)
                        continue
                    finding.append(
                        Paragraph(
                            f"<b>{escape(comparison.label)}:</b> {escape(comparison.text)}",
                            styles["body"],
                        )
                    )
                    if comparison.anchor:
                        finding.append(
                            Paragraph(
                                f"Source location: {escape(_display_anchor(comparison.anchor))}",
                                styles["caption"],
                            )
                        )
                page_image = data.page_images.get(f.id) if data.source_evidence is None else None
                if data.source_evidence is None and (
                    page_image is None or page_image.reason_code != "docx_layout"
                ):
                    finding.extend(
                        _page_evidence_flowables(
                            page_image, content_width, styles, export_dpi, image_path
                        )
                    )
                # Split long evidence/reasoning instead of hiding or truncating
                # it; every continuation retains the finding and source identity.
                flow.append(
                    PTOContainer(
                        finding,
                        header=[
                            Paragraph(
                                escape(
                                    f"{record_identity} (continued)"
                                    if data.source_evidence is not None
                                    else f"{record_identity} (continued) - "
                                    f"Source location: {_display_anchor(f.page_anchor)}"
                                ),
                                styles["caption_bold"],
                            )
                        ],
                    )
                )
                flow.append(Spacer(1, 8))
            module_sections.setdefault(kind, []).extend(flow[group_start:])
            del flow[group_start:]
    flow.append(Spacer(1, 4))
    if not recency_emitted:
        flow.extend(_citation_recency_flowables(data, styles))
    if not scope_emitted:
        flow.extend(_originality_scope_flowables(data, styles))

    source_details.extend(flow)
    flow = []

    # 5. Recorded judgments, including initial review of settled criteria.
    resolved = [r for r in report.results if r.resolution]
    if resolved:
        flow.append(Paragraph("Instructor Judgments", styles["h2"]))
        for row in resolved:
            criterion_start = len(flow)
            flow.append(
                PTOContainer(
                    [
                        *_criterion_flowable(
                            row,
                            styles,
                            include_evidence=data.source_evidence is None,
                        ),
                        *(
                            [
                                Paragraph(
                                    "Recorded source passages from the system assessment",
                                    styles["body_bold"],
                                )
                            ]
                            if criterion_sources(row)
                            else []
                        ),
                        *source_blocks(criterion_sources(row)),
                    ],
                    header=[
                        Paragraph(
                            escape(f"Criterion #{row.criterion_id} (continued)"),
                            styles["caption_bold"],
                        )
                    ],
                )
            )
            flow.append(Spacer(1, 8))
            criterion_sections[row.criterion_id] = flow[criterion_start:]
            del flow[criterion_start:]

    # The same source-readable presentation applies to every saved criterion.
    for row in report.results:
        if row.criterion_id in criterion_sections:
            continue
        entries = criterion_sources(row)
        legacy_quotes = []
        if not entries:
            for evidence_index, evidence in enumerate(row.evidence, 1):
                legacy_quotes.append(
                    Paragraph(
                        f"Evidence {evidence_index} of {len(row.evidence)}: Saved passage",
                        styles["body_bold"],
                    )
                )
                legacy_quotes.extend(
                    [
                        Paragraph(escape(evidence.quote), styles["body"]),
                        Paragraph(
                            "Anchor: " + escape(_display_anchor(evidence.anchor)), styles["caption"]
                        ),
                    ]
                )
        criterion_sections[row.criterion_id] = [
            PTOContainer(
                [
                    *_criterion_flowable(row, criterion_styles, include_evidence=False),
                    *legacy_quotes,
                    *source_blocks(entries),
                ],
                header=[
                    Paragraph(
                        escape(f"Criterion #{row.criterion_id} (continued)"), styles["caption_bold"]
                    )
                ],
            )
        ]
    flow = []

    # 7. Final decision.
    decision_start = len(flow)
    flow.append(
        _navigation_heading(
            escape(_result_heading(report)),
            styles["h2"],
            "instructor-decision-record",
            _result_heading(report),
        )
    )
    if report.decision:
        flow.append(
            _tone_badge(
                DECISION_LABEL.get(report.decision, report.decision),
                DECISION_TONE.get(report.decision, "neutral"),
                styles,
            )
        )
        flow.append(Spacer(1, 6))
        flow.append(Paragraph(escape(_recorded_line(report)), styles["body"]))
        missing_line = _missing_sheets_line(report)
        if missing_line:
            flow.append(Paragraph(escape(missing_line), styles["body"]))
        if report.decision_note:
            flow.append(Spacer(1, 4))
            note_table = Table(
                [
                    [Paragraph("Decision reason", styles["body_bold"])],
                    [Paragraph(escape(report.decision_note), styles["body"])],
                ],
                repeatRows=1,
                splitInRow=1,
            )
            note_table.setStyle(
                TableStyle(
                    [
                        ("BOX", (0, 0), (-1, -1), 0.5, _RULE),
                        ("LEFTPADDING", (0, 0), (-1, -1), 8),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                        ("TOPPADDING", (0, 0), (-1, -1), 6),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                    ]
                )
            )
            flow.append(note_table)
        # BUG-081: this used to be silent for a decided report -- the
        # undecided branch below always said so, the decided branch never
        # did, even though the "not scored by the panel" heading above can be
        # non-empty for a decided report too.
        if pending:
            flow.append(Spacer(1, 4))
            flow.append(
                Paragraph(
                    escape(
                        rubric_section_copy()["pending_count_recorded"].format(
                            count=len(pending),
                            noun="criterion was" if len(pending) == 1 else "criteria were",
                            heading=rubric_section_copy()["pending_heading_recorded"],
                        )
                    ),
                    styles["body"],
                )
            )
    else:
        undecided = Paragraph(escape(rubric_section_copy()["no_result_yet"]), styles["body"])
        undecided.keepWithNext = bool(pending)
        flow.append(undecided)
        if pending:
            flow.append(
                Paragraph(
                    escape(
                        rubric_section_copy()["pending_count_draft"].format(
                            count=len(pending),
                            noun="criterion was" if len(pending) == 1 else "criteria were",
                        )
                    ),
                    styles["body"],
                )
            )

    if report.decision and report.decision_note:
        flow[decision_start:] = [KeepTogether(flow[decision_start:])]

    decision_section = flow
    contents = [
        _navigation_heading(
            "Find your way through this report", styles["h2"], "report-contents", "Report contents"
        ),
        Paragraph(
            "Choose a section below. Page numbers in this report are different "
            "from the manuscript's page numbers.",
            styles["body"],
        ),
        Spacer(1, 18),
    ]
    comment_section = comment_section_flowables(
        data.comments,
        styles,
        _navigation_heading(
            "Comments on the manuscript",
            styles["h2"],
            "manuscript-comments",
            "Comments on the manuscript",
        ),
        _format_date,
    )
    destinations = [
        ("Grades and supporting evidence", "report-grades"),
        *[(label, f"module-{kind}") for kind, label in _CHECK_KIND_LABEL.items()],
        *([("Comments on the manuscript", "manuscript-comments")] if comment_section else []),
        ("Source and review details", "report-source-details"),
        (
            rubric_section_copy()[
                "destination_chair" if _result_by_chair(report) else "destination_instructor"
            ],
            "instructor-decision-record",
        ),
    ]
    for label, key in destinations:
        contents.extend(
            [
                _ContentsDestination(page_index, key, label, styles["body_bold"]),
                Spacer(1, 18),
            ]
        )
    flow = [
        page_index,
        Paragraph("Manuscript review", styles["caption_bold"]),
        *cover,
        PageBreak(),
        *contents,
        PageBreak(),
        *grade_overview,
    ]
    pending_intro_emitted = False
    for number, row in enumerate(report.results, 1):
        parts = criterion_sections[row.criterion_id]

        # The existing record owns the only criterion destination; present it at the approved scale.
        def enlarge(parts, row=row, number=number):
            for part_index, part in reversed(list(enumerate(parts))):
                if (
                    isinstance(part, _NavigableParagraph)
                    and part.navigation_key == f"criterion-{row.criterion_id}"
                ):
                    replacement = _navigation_heading(
                        escape(f"Grade {number}: {row.text}"),
                        styles["h2"],
                        part.navigation_key,
                        part.navigation_label,
                        level=1,
                    )
                    replacement.keepWithNext = part.getKeepWithNext()
                    if hasattr(part, "_ptoinfo"):
                        replacement._ptoinfo = part._ptoinfo
                    parts[part_index] = replacement
                    status, _tone = _result_display(row)
                    grade_copy = (
                        rubric_section_copy()[
                            "grade_by_instructor" if row.resolution else "grade_system_suggestion"
                        ]
                        + status
                    )
                    if row.outcome in NEEDS_REVIEW_OUTCOMES and not row.resolution:
                        grade_copy = rubric_section_copy()["grade_not_proposed"]
                    grade = Paragraph(
                        "<b>"
                        + escape(grade_copy)
                        + "</b><br/>"
                        + escape(_format_weight_importance(row.weight_importance, long=True)),
                        styles["body"],
                    )
                    explanation = Paragraph("What to check", styles["body_bold"])
                    if hasattr(part, "_ptoinfo"):
                        grade._ptoinfo = part._ptoinfo
                        explanation._ptoinfo = part._ptoinfo
                    parts[part_index + 1 : part_index + 1] = [grade, explanation]
                elif isinstance(part, PTOContainer):
                    enlarge(part._content, row, number)

        enlarge(parts)
        intro = pending_intro if row in pending and not pending_intro_emitted else []
        pending_intro_emitted = pending_intro_emitted or bool(intro)
        flow.extend([PageBreak(), *intro, *parts])
    for kind in sorted(
        _CHECK_KIND_LABEL, key=lambda kind: _CHECK_KIND_ORDER.get(kind, len(_CHECK_KIND_ORDER))
    ):
        flow.extend(
            [
                PageBreak(),
                _navigation_heading(
                    escape(_CHECK_KIND_LABEL[kind]),
                    styles["h2"],
                    f"module-{kind}",
                    _CHECK_KIND_LABEL[kind],
                ),
            ]
        )
        module = next(
            (module for module in report.integrity_modules if module.check_kind == kind), None
        )
        if module is not None:
            flow.append(
                Paragraph(
                    escape(
                        "Saved execution state: "
                        + {
                            "completed": "Processing completed",
                            "partial": "Partly assessed",
                            "incomplete": "Not fully run",
                            "not_applicable": "Not applicable",
                            "not_recorded": "Execution not recorded",
                        }[module.state]
                        + "."
                    ),
                    styles["body"],
                )
            )
        if kind == "statistical_forensics":
            flow.extend(
                [
                    Paragraph(escape(scope_label), styles["body"]),
                    Paragraph(escape(scope_detail), styles["body"]),
                ]
            )
        agreement = (
            _agreement_scope_flowables(report, module, listed_flags, undecided_legacy, styles)
            if kind == "internal_agreement" and module is not None
            else []
        )
        flow.extend(agreement)
        sections = module_sections.get(kind)
        if sections:
            flow.extend(sections)
        elif not agreement:
            # The agreement card already says what was found and compared.
            flow.append(
                Paragraph(
                    "No findings were recorded in this module. This does not establish "
                    "that every part of the manuscript was checked or passed.",
                    styles["body"],
                )
            )
        if kind == "internal_agreement":
            flow.extend(undecided_section)
    if comment_section:
        flow.extend([PageBreak(), *comment_section])
    flow.extend(
        [
            PageBreak(),
            _navigation_heading(
                "Source and review details",
                styles["h2"],
                "report-source-details",
                "Source and review details",
            ),
            *source_details,
            *calculation_section,
            PageBreak(),
            *decision_section,
        ]
    )

    def _on_page(canvas: Canvas, doc_: SimpleDocTemplate) -> None:
        canvas.saveState()
        page_num = canvas.getPageNumber()
        canvas.report_index = page_index
        page_index.total = page_num

        if page_num >= 1:
            canvas.setFont(font, 8)
            canvas.setFillColor(_INK_TERTIARY)
            running_title = "VERIDICAL / INSTRUCTOR COPY"
            canvas.drawString(side_margin, A4[1] - 40, running_title)
            identity_width = (
                content_width
                - pdfmetrics.stringWidth(running_title, font, 8)
                - _PRINT_LAYOUT["header_identity_gap"]
            )
            truncated = _fit_running_identity(
                report.manuscript_group_label, font, 8, identity_width
            )
            draw_right_text(canvas, truncated, font, 8, A4[0] - side_margin, A4[1] - 40)
            canvas.setStrokeColor(_RULE)
            canvas.setLineWidth(0.5)
            canvas.line(side_margin, A4[1] - 48, A4[0] - side_margin, A4[1] - 48)

        footer_y = _PRINT_LAYOUT["footer_bottom"]
        for row in footer_rows:
            _, height = row.wrap(content_width, A4[1])
            row.drawOn(canvas, side_margin, footer_y)
            footer_y += max(height, footer_style.leading) + _PRINT_LAYOUT["footer_row_gap"]
        footer_timestamp.drawOn(canvas, side_margin, timestamp_y)
        page_counter = Paragraph(
            f"Report page {page_num} of {page_index.previous_total or page_num}",
            ParagraphStyle("footer_page", parent=styles["caption"], alignment=2),
        )
        page_counter.wrap(content_width / 2, A4[1])
        page_counter.drawOn(canvas, side_margin + content_width / 2, timestamp_y)

        if is_draft:
            canvas.saveState()
            canvas.setFont(f"{font}-Bold", 72)
            canvas.setFillColor(_DRAFT_GRAY)
            with contextlib.suppress(AttributeError):
                canvas.setFillAlpha(0.10)
            canvas.translate(A4[0] / 2, A4[1] / 2)
            canvas.rotate(45)
            canvas.drawCentredString(0, 0, "DRAFT")
            canvas.restoreState()

        canvas.restoreState()

    doc.multiBuild(flow, onFirstPage=_on_page, onLaterPages=_on_page)
    return buf.getvalue()
