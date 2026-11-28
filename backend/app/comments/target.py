"""The places a new comment may be pinned to, read from the stored file.

A PDF comment must name a page the file really has. A Word file has no
pages in this product (V-065), so its comments name a paragraph number, and
that number must be one the document view can show: a paragraph, table,
image or equation ordinal from the stored extraction.
"""

from dataclasses import dataclass, field
from typing import Literal

from pydantic import ValidationError

from app.config import Settings
from app.errors import GoneError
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


def comment_target_for(manuscript: Manuscript, settings: Settings) -> CommentTarget:
    """Blocking file work: callers authorize the manuscript first and run
    this off the event loop inside `read_source`, which holds the purge
    fence while the file is read."""
    path, source_format = manuscript_source_file(manuscript, settings)
    if source_format == "pdf":
        with open_source_pdf(path) as doc:
            return CommentTarget("pdf", page_count=doc.page_count)
    try:
        extraction = load_raw_store(settings, manuscript.id)
    except (FileNotFoundError, ValidationError):
        raise GoneError(_EXTRACTION_MISSING) from None
    ordinals = {
        item.paragraph
        for group in (extraction.blocks, extraction.tables, extraction.images, extraction.equations)
        for item in group
        if item.paragraph is not None
    }
    return CommentTarget("docx", paragraphs=frozenset(ordinals))
