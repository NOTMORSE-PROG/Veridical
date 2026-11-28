from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, Integer, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, PkCreatedMixin


class ManuscriptComment(Base, PkCreatedMixin):
    """A comment an instructor or panelist pinned to a place in the
    manuscript of one check (V-104, F10).

    `anchor` is the validated place (`app.comments.schemas.CommentAnchor`):
    a page region for a PDF, a paragraph for a Word file. `page` repeats the
    PDF page so lists can be ordered and filtered by page without reading
    JSON; it is NULL for Word files, which have no pages. `body` is plain
    text exactly as typed. Deleting only sets `deleted_at`, so the audit
    trail's ids keep pointing at a row.
    """

    __tablename__ = "manuscript_comment"
    __table_args__ = (Index("ix_manuscript_comment_check_run_id_page", "check_run_id", "page"),)

    check_run_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("check_run.id", ondelete="CASCADE")
    )
    # NULL once the author's account was deleted. The comment is kept so the
    # audit trail's ids still point at it; it reads as a former panel member
    # and only the owning instructor can delete it.
    author_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("instructor.id", ondelete="SET NULL"), index=True
    )
    page: Mapped[int | None] = mapped_column(Integer)
    anchor: Mapped[dict[str, Any]] = mapped_column(JSONB)
    body: Mapped[str] = mapped_column(Text)
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
