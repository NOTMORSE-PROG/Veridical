"""F8/F10: the PDF export's "Comments on the manuscript" section (V-104).

Comments are typed by people, not taken from the manuscript, so a character
none of the bundled fonts can draw (an emoji, say) is printed as a visible
marker instead of stopping the whole export. Everything else is printed as
typed, escaped so it is never read as markup.
"""

from xml.sax.saxutils import escape

from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import KeepTogether, Spacer

from app.errors import ReportExportUnavailableError
from app.report.schemas import CommentExportOut
from app.report.text import Paragraph, clusters, text_runs

UNPRINTABLE_MARK = "[?]"
_ROLE_LABEL = {"instructor": "Instructor", "panelist": "Panel member"}


def printable_comment_text(text: str, font_name: str) -> tuple[str, bool]:
    """The text with each undrawable character replaced by the marker, and
    whether anything was replaced."""
    out: list[str] = []
    replaced = False
    for cluster in clusters(text):
        try:
            list(text_runs(cluster, font_name))
        except ReportExportUnavailableError:
            out.append(UNPRINTABLE_MARK)
            replaced = True
        else:
            out.append(cluster)
    return "".join(out), replaced


def _markup(text: str, font_name: str) -> tuple[str, bool]:
    printable, replaced = printable_comment_text(text, font_name)
    return escape(printable).replace("\n", "<br/>"), replaced


def comment_section_flowables(
    comments: list[CommentExportOut],
    styles: dict[str, ParagraphStyle],
    heading,
    format_date,
) -> list:
    """Empty when there are no comments, so the section is left out."""
    if not comments:
        return []
    font_name = styles["body"].fontName
    flow: list = [
        heading,
        Paragraph(
            "Notes the instructor and panel members pinned to places in the manuscript, "
            "in page order. They are people's own comments, not part of VERIDICAL's assessment.",
            styles["body"],
        ),
        Spacer(1, 8),
    ]
    any_replaced = False
    for comment in comments:
        role = _ROLE_LABEL.get(comment.author_role, comment.author_role)
        title, title_replaced = _markup(
            f"{comment.place}: {comment.author_name} ({role})", font_name
        )
        when = "Written " + format_date(comment.created_at, with_time=True)
        if comment.edited:
            when += ", edited later"
        parts = [Paragraph(title, styles["body_bold"]), Paragraph(escape(when), styles["caption"])]
        quote_replaced = False
        if comment.quote:
            quote, quote_replaced = _markup(comment.quote, font_name)
            parts.append(Paragraph("Selected text: \u201c" + quote + "\u201d", styles["caption"]))
        body, body_replaced = _markup(comment.body, font_name)
        parts.append(Paragraph(body, styles["body"]))
        any_replaced = any_replaced or title_replaced or quote_replaced or body_replaced
        flow.extend([KeepTogether(parts), Spacer(1, 10)])
    if any_replaced:
        flow.append(
            Paragraph(
                f"{UNPRINTABLE_MARK} marks a character this PDF cannot draw. "
                "The comment in VERIDICAL shows it as written.",
                styles["caption"],
            )
        )
    return flow
