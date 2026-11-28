"""F8/F10: the PDF export's "Comments on the manuscript" section (V-104).

Comments are typed by people, not taken from the manuscript, so a character
none of the bundled fonts can draw is printed as a visible marker instead of
stopping the whole export. Everything else is printed as typed, escaped so
it is never read as markup. The commenter's selected text is printed as
manuscript text only when it was found in the manuscript; otherwise it is
labelled as the commenter's own marking. Labels live in the comment wording
data.
"""

from xml.sax.saxutils import escape

from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import KeepTogether, Spacer

from app.comments.wording import comment_wording
from app.errors import ReportExportUnavailableError
from app.report.schemas import CommentExportOut
from app.report.text import Paragraph, clusters, text_runs

UNPRINTABLE_MARK = "[?]"
_NEWLINE = chr(10)
_CARRIAGE_RETURN = chr(13)
_TAB = chr(9)
_OPEN_QUOTE = chr(0x201C)
_CLOSE_QUOTE = chr(0x201D)


def printable_comment_text(text: str, font_name: str) -> tuple[str, bool]:
    """The text with each undrawable character replaced by the marker, and
    whether anything was replaced."""
    out: list[str] = []
    replaced = False
    for cluster in clusters(text):
        if cluster == _NEWLINE:
            # A line break is markup in the printed paragraph, not a glyph.
            out.append(cluster)
            continue
        try:
            list(text_runs(cluster, font_name))
        except ReportExportUnavailableError:
            out.append(UNPRINTABLE_MARK)
            replaced = True
        else:
            out.append(cluster)
    return "".join(out), replaced


def _plain_lines(text: str) -> str:
    # Windows and old Mac line endings become one line break, and a tab
    # becomes a space: neither has a glyph, so either would print as a mark.
    text = text.replace(_CARRIAGE_RETURN + _NEWLINE, _NEWLINE).replace(_CARRIAGE_RETURN, _NEWLINE)
    return text.replace(_TAB, " ")


def _markup(text: str, font_name: str) -> tuple[str, bool]:
    printable, replaced = printable_comment_text(_plain_lines(text), font_name)
    return escape(printable).replace(_NEWLINE, "<br/>"), replaced


def _author_label(comment: CommentExportOut) -> str:
    if comment.author_role is None:
        return comment.author_name
    role = comment_wording()["role_labels"].get(comment.author_role, comment.author_role)
    return f"{comment.author_name} ({role})"


def comment_section_flowables(
    comments: list[CommentExportOut],
    styles: dict[str, ParagraphStyle],
    heading,
    format_date,
) -> list:
    """Empty when there are no comments, so the section is left out."""
    if not comments:
        return []
    wording = comment_wording()
    font_name = styles["body"].fontName
    flow: list = [
        heading,
        Paragraph(escape(wording["section_intro"]), styles["body"]),
        Spacer(1, 8),
    ]
    any_replaced = False
    for comment in comments:
        title, title_replaced = _markup(f"{comment.place}: {_author_label(comment)}", font_name)
        when = wording["written"].format(when=format_date(comment.created_at, with_time=True))
        if comment.edited:
            when += wording["edited_suffix"]
        parts = [Paragraph(title, styles["body_bold"]), Paragraph(escape(when), styles["caption"])]
        quote_replaced = False
        if comment.quote:
            quote, quote_replaced = _markup(comment.quote, font_name)
            label = wording[
                "quote_verified_label" if comment.quote_verified else "quote_unverified_label"
            ]
            parts.append(
                Paragraph(f"{escape(label)}: {_OPEN_QUOTE}{quote}{_CLOSE_QUOTE}", styles["caption"])
            )
        body, body_replaced = _markup(comment.body, font_name)
        parts.append(Paragraph(body, styles["body"]))
        any_replaced = any_replaced or title_replaced or quote_replaced or body_replaced
        flow.extend([KeepTogether(parts), Spacer(1, 10)])
    if any_replaced:
        note = wording["unprintable_note"].format(mark=UNPRINTABLE_MARK)
        flow.append(Paragraph(escape(note), styles["caption"]))
    return flow
