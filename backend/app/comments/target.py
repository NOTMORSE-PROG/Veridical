"""The places a comment may be pinned to, read from the stored file.

A PDF comment must name a page the file really has. A Word file has no
pages in this product (V-065), so its comments name a paragraph number, and
that number must be one the document view can show: a paragraph, table,
image or equation ordinal from the stored extraction.

The selected text a client sends with a comment is only a claim. It is
checked against the stored extraction of that page or paragraph with the
same rule that checks a grader's evidence quotes, and the export prints an
unconfirmed one differently from manuscript text.
"""

from dataclasses import dataclass, field
from typing import Literal

from pydantic import ValidationError

from app.checks.semantic import quote_found
from app.comments.schemas import CommentAnchor, PdfRegionAnchor
from app.config import Settings
from app.errors import GoneError
from app.ingest.schemas import ExtractionResult
from app.ingest.service import load_raw_store
from app.models.manuscript import Manuscript
from app.report.source_files import manuscript_source_file, open_source_pdf

_EXTRACTION_MISSING = (
    "This manuscript's extracted text could not be found, so comments cannot be pinned to it."
)


@dataclass(frozen=True)
class CommentTarget:
    source_format: Literal["pdf", "docx"]
    page_count: int | None = None
    paragraphs: frozenset[int] = field(default_factory=frozenset)
    # Whether the anchor's quote occurs in the stored text of its page or
    # paragraph. False when there is no quote or it could not be confirmed.
    quote_verified: bool = False


def _stored_extraction(manuscript: Manuscript, settings: Settings) -> ExtractionResult | None:
    try:
        return load_raw_store(settings, manuscript.id)
    except (FileNotFoundError, ValidationError):
        return None


def comment_target_for(
    manuscript: Manuscript, settings: Settings, anchor: CommentAnchor
) -> CommentTarget:
    """Blocking file work: callers authorize the manuscript first and run
    this off the event loop inside `read_source`, which holds the purge
    fence while the file is read."""
    path, source_format = manuscript_source_file(manuscript, settings)
    if source_format == "pdf":
        with open_source_pdf(path) as doc:
            page_count = doc.page_count
        verified = False
        if (
            isinstance(anchor, PdfRegionAnchor)
            and anchor.quote
            and anchor.page <= page_count
            and (extraction := _stored_extraction(manuscript, settings)) is not None
        ):
            page_blocks = [block for block in extraction.blocks if block.page == anchor.page]
            verified = quote_found(anchor.quote, page_blocks, "page")
        return CommentTarget("pdf", page_count=page_count, quote_verified=verified)
    extraction = _stored_extraction(manuscript, settings)
    if extraction is None:
        raise GoneError(_EXTRACTION_MISSING)
    ordinals = {
        item.paragraph
        for group in (extraction.blocks, extraction.tables, extraction.images, extraction.equations)
        for item in group
        if item.paragraph is not None
    }
    verified = False
    if not isinstance(anchor, PdfRegionAnchor) and anchor.quote:
        paragraph_blocks = [
            block for block in extraction.blocks if block.paragraph == anchor.paragraph_index
        ]
        verified = quote_found(anchor.quote, paragraph_blocks, "paragraph")
    return CommentTarget("docx", paragraphs=frozenset(ordinals), quote_verified=verified)
