"""Request and response shapes for comments pinned to the manuscript (V-104).

Coordinates for a PDF region are fractions of the page as it is drawn
upright: the origin is the page's top-left corner, x grows to the right and
y grows downwards, and every value is between 0 and 1 of the page's width
(x, w) or height (y, h). Fractions keep a comment in the same place at any
zoom level or screen size. Pages are numbered from 1, as printed in the PDF
viewer. Word files have no fixed pages in this product, so their comments
name a paragraph instead, numbered from 0 like the document view's
paragraphs.

Limits that a deployment might want to change (body length, quote length,
how many rectangles) are applied twice: here, from the settings read when
the app starts, so an oversized request is refused before it is validated
in full; and again in the service against the current settings, which is
where the typed `comment_invalid` answer comes from.
"""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.config import get_settings
from app.db_types import DbInt, db_text

# A rectangle that ends within this much of the page edge is treated as
# touching it. Browsers report selection boxes in floating point, and a box
# drawn to the very edge can come out a hair past 1.0 once divided.
_EDGE_TOLERANCE = 1e-6

_settings = get_settings()
_BODY_MAX = _settings.comment_body_max_chars
_QUOTE_MAX = _settings.comment_quote_max_chars
_RECTS_MAX = _settings.comment_rects_max
_CONTEXT_MAX = _settings.comment_context_max_chars

Fraction = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
Extent = Annotated[float, Field(gt=0, le=1, allow_inf_nan=False)]


class CommentRect(BaseModel):
    """One box on the page: top-left corner (x, y), width w and height h."""

    model_config = ConfigDict(extra="forbid")

    x: Fraction
    y: Fraction
    w: Extent
    h: Extent

    @model_validator(mode="after")
    def _inside_the_page(self) -> "CommentRect":
        if self.x + self.w > 1 + _EDGE_TOLERANCE or self.y + self.h > 1 + _EDGE_TOLERANCE:
            raise ValueError("The box must lie inside the page (x + w and y + h at most 1).")
        # Keep stored boxes exactly inside the page after the tolerance above.
        self.w = min(self.w, 1 - self.x)
        self.h = min(self.h, 1 - self.y)
        return self


class PdfRegionAnchor(BaseModel):
    """A place on one PDF page. A text selection sends one rectangle per line
    plus the selected text as `quote`; a dragged area sends one rectangle and
    no quote."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["pdf_region"]
    page: DbInt = Field(ge=1)
    rects: list[CommentRect] = Field(min_length=1, max_length=_RECTS_MAX)
    quote: db_text(_QUOTE_MAX) | None = None


class DocxParagraphAnchor(BaseModel):
    """A paragraph of a Word file, by the same number the document view's
    paragraphs, tables and images carry."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["docx_paragraph"]
    paragraph_index: DbInt = Field(ge=0)
    quote: db_text(_QUOTE_MAX) | None = None
    # The few characters just before and after the quote in the paragraph (in
    # the style of a W3C text quote selector). They let the viewer mark only
    # the selected words, and the right occurrence when the words repeat.
    # Only meaningful with a quote; without one they are dropped.
    prefix: db_text(_CONTEXT_MAX) | None = None
    suffix: db_text(_CONTEXT_MAX) | None = None


CommentAnchor = Annotated[PdfRegionAnchor | DocxParagraphAnchor, Field(discriminator="kind")]


class CommentCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    anchor: CommentAnchor
    # Plain text. It is stored and returned exactly as typed and must be
    # shown as text, never interpreted as HTML or Markdown.
    body: db_text(_BODY_MAX)


class CommentUpdateIn(BaseModel):
    """Either or both may be sent; at least one must be."""

    model_config = ConfigDict(extra="forbid")

    anchor: CommentAnchor | None = None
    body: db_text(_BODY_MAX) | None = None


class CommentAuthorOut(BaseModel):
    """`id` and `role` are None once the author's account was deleted; the
    comment stays and `display_name` is the "former panel member" label."""

    id: int | None
    display_name: str
    role: Literal["instructor", "panelist"] | None


class CommentOut(BaseModel):
    id: int
    check_run_id: int
    author: CommentAuthorOut
    # True when the signed-in account wrote it, which is also when it may be
    # edited.
    is_mine: bool
    # The PDF page (from 1); None for a Word file.
    page: int | None
    anchor: CommentAnchor
    # True when the anchor's quote was found in the manuscript's own text of
    # that page or paragraph when the comment was saved. False when there is
    # no quote or it was not found; show an unconfirmed quote as the
    # commenter's marking, not as manuscript text.
    quote_verified: bool
    body: str
    created_at: datetime
    edited_at: datetime | None
    edited: bool


class PaginatedComments(BaseModel):
    items: list[CommentOut]
    total: int
    page: int
    page_size: int
