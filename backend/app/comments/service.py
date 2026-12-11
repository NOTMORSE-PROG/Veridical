"""Comments pinned to places on a check's manuscript (V-104, F10).

Every entry point resolves `comment_access` first; an account that may not
see the check gets the same 404 as for a check that does not exist. Comment
text is user content: it is stored as plain text, returned as typed, and
never written to logs or audit payloads, which carry ids only.
"""

import asyncio
import hashlib
from collections.abc import Sequence
from typing import Any

from sqlalchemy import Select, Text, func, literal, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession

from app import messages
from app.audit.service import write_audit_event
from app.comments.access import CommentAccess, PanelistReach, comment_access, no_panelist_reach
from app.comments.schemas import (
    CommentAnchor,
    CommentAuthorOut,
    CommentCreateIn,
    CommentOut,
    CommentUpdateIn,
    PaginatedComments,
    PdfRegionAnchor,
)
from app.comments.target import CommentTarget, comment_target_for
from app.comments.wording import comment_wording
from app.config import Settings
from app.errors import (
    CommentInvalidError,
    CommentLimitError,
    ForbiddenError,
    GoneError,
    NotFoundError,
)
from app.models.comment import ManuscriptComment
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.report.schemas import CommentExportOut
from app.report.source_location import display_anchor
from app.storage.access import read_source

# Key under which the anchor JSON keeps whether its quote was found in the
# manuscript.
_QUOTE_VERIFIED = "quote_verified"

# Page order, then the place on the page (paragraph for Word files, the top
# then left edge of the first box for PDFs), then the order of writing.
# Boxes are stored sorted top to bottom, so the first box is the highest.
_PLACE_ORDER = (
    ManuscriptComment.page.asc().nulls_last(),
    ManuscriptComment.anchor["paragraph_index"].as_integer().asc().nulls_last(),
    ManuscriptComment.anchor[("rects", 0, "y")].as_float().asc().nulls_last(),
    ManuscriptComment.anchor[("rects", 0, "x")].as_float().asc().nulls_last(),
    ManuscriptComment.created_at.asc(),
    ManuscriptComment.id.asc(),
)


async def _require_access(
    session: AsyncSession, account: Instructor, check_run_id: int, reach: PanelistReach
) -> CommentAccess:
    access = await comment_access(session, account, check_run_id, can_panelist_reach_run=reach)
    if access is None:
        raise NotFoundError(f"No check run with id {check_run_id}.")
    return access


def _visible(access: CommentAccess) -> list[Any]:
    clauses = [
        ManuscriptComment.check_run_id == access.check_run_id,
        ManuscriptComment.deleted_at.is_(None),
    ]
    if not access.read_all:
        clauses.append(ManuscriptComment.author_id == access.account_id)
    return clauses


def _with_authors(access: CommentAccess) -> Select[tuple[ManuscriptComment, Instructor | None]]:
    # Outer join: a comment outlives its author's account (author_id NULL).
    return (
        select(ManuscriptComment, Instructor)
        .outerjoin(Instructor, Instructor.id == ManuscriptComment.author_id)
        .where(*_visible(access))
    )


def _author_out(author: Instructor | None) -> CommentAuthorOut:
    if author is None:
        return CommentAuthorOut(id=None, display_name=comment_wording()["former_author"], role=None)
    return CommentAuthorOut(id=author.id, display_name=author.display_name, role=author.role.value)


def _stored_anchor(comment: ManuscriptComment) -> tuple[dict[str, Any], bool]:
    """The anchor as clients send it, and the server's own quote finding,
    which is stored beside it but is never something a client may set."""
    anchor = dict(comment.anchor)
    verified = bool(anchor.pop(_QUOTE_VERIFIED, False))
    return anchor, verified


def _to_out(comment: ManuscriptComment, author: Instructor | None, viewer_id: int) -> CommentOut:
    anchor, quote_verified = _stored_anchor(comment)
    return CommentOut(
        id=comment.id,
        check_run_id=comment.check_run_id,
        author=_author_out(author),
        is_mine=comment.author_id is not None and comment.author_id == viewer_id,
        page=comment.page,
        anchor=anchor,
        quote_verified=quote_verified,
        body=comment.body,
        created_at=comment.created_at,
        edited_at=comment.edited_at,
        edited=comment.edited_at is not None,
    )


def _clean_body(body: str, settings: Settings) -> str:
    # Surrounding blank lines and spaces are trimmed; the text in between
    # is kept exactly, line breaks included.
    text = body.strip()
    if not text:
        raise CommentInvalidError(messages.COMMENT_BODY_EMPTY, field="body")
    if len(text) > settings.comment_body_max_chars:
        raise CommentInvalidError(
            messages.COMMENT_BODY_TOO_LONG.format(max_chars=settings.comment_body_max_chars),
            field="body",
        )
    return text


def _bounded_anchor(anchor: CommentAnchor, settings: Settings) -> CommentAnchor:
    quote = anchor.quote.strip() if anchor.quote is not None else None
    if quote is not None and len(quote) > settings.comment_quote_max_chars:
        raise CommentInvalidError(
            messages.COMMENT_QUOTE_TOO_LONG.format(max_chars=settings.comment_quote_max_chars),
            field="anchor.quote",
        )
    update: dict[str, Any] = {"quote": quote or None}
    if isinstance(anchor, PdfRegionAnchor):
        if len(anchor.rects) > settings.comment_rects_max:
            raise CommentInvalidError(
                messages.COMMENT_TOO_MANY_RECTS.format(max_rects=settings.comment_rects_max),
                field="anchor.rects",
            )
        update["rects"] = sorted(anchor.rects, key=lambda rect: (rect.y, rect.x))
    if not isinstance(anchor, PdfRegionAnchor):
        # Surrounding spaces are part of the context, so these are not trimmed.
        for key in ("prefix", "suffix"):
            value = getattr(anchor, key)
            if value is not None and len(value) > settings.comment_context_max_chars:
                raise CommentInvalidError(
                    messages.COMMENT_CONTEXT_TOO_LONG.format(
                        max_chars=settings.comment_context_max_chars
                    ),
                    field=f"anchor.{key}",
                )
            update[key] = value if quote and value else None
    return anchor.model_copy(update=update)


def _check_place(anchor: CommentAnchor, target: CommentTarget) -> None:
    if isinstance(anchor, PdfRegionAnchor):
        if target.source_format != "pdf":
            raise CommentInvalidError(messages.COMMENT_PDF_ANCHOR_ON_DOCX, field="anchor.kind")
        if target.page_count is None or anchor.page > target.page_count:
            raise CommentInvalidError(
                messages.COMMENT_PAGE_OUT_OF_RANGE.format(
                    page=anchor.page, page_count=target.page_count or 0
                ),
                field="anchor.page",
            )
        return
    if target.source_format != "docx":
        raise CommentInvalidError(messages.COMMENT_DOCX_ANCHOR_ON_PDF, field="anchor.kind")
    if anchor.paragraph_index not in target.paragraphs:
        raise CommentInvalidError(
            messages.COMMENT_PARAGRAPH_NOT_FOUND, field="anchor.paragraph_index"
        )


async def _validated_place(
    session: AsyncSession, access: CommentAccess, anchor: CommentAnchor, settings: Settings
) -> dict[str, Any]:
    """The `page` and `anchor` column values for a checked anchor."""
    anchor = _bounded_anchor(anchor, settings)
    manuscript = await session.get(Manuscript, access.manuscript_id)
    if manuscript is None or manuscript.purged_at is not None:
        raise GoneError(messages.COMMENT_SOURCE_PURGED)
    target = await read_source(
        session,
        manuscript,
        lambda: asyncio.to_thread(comment_target_for, manuscript, settings, anchor),
    )
    _check_place(anchor, target)
    stored = anchor.model_dump(mode="json")
    # Context a comment does not have is left out, so older and plainer
    # anchors keep their exact shape.
    for key in ("prefix", "suffix"):
        if stored.get(key) is None:
            stored.pop(key, None)
    return {
        "page": anchor.page if isinstance(anchor, PdfRegionAnchor) else None,
        "anchor": {**stored, _QUOTE_VERIFIED: target.quote_verified},
    }


def _author_run_lock_key(check_run_id: int, author_id: int) -> int:
    digest = hashlib.blake2b(
        f"manuscript_comment:{check_run_id}:{author_id}".encode(), digest_size=8
    ).digest()
    return int.from_bytes(digest, "big", signed=True)


async def _visible_comment(
    session: AsyncSession, access: CommentAccess, comment_id: int
) -> tuple[ManuscriptComment, Instructor | None]:
    row = (
        await session.execute(
            _with_authors(access)
            .where(ManuscriptComment.id == comment_id)
            .with_for_update(of=ManuscriptComment)
        )
    ).one_or_none()
    if row is None:
        raise NotFoundError(messages.COMMENT_NOT_FOUND)
    return row[0], row[1]


async def list_comments(
    session: AsyncSession,
    account: Instructor,
    check_run_id: int,
    *,
    page: int,
    page_size: int,
    reach: PanelistReach = no_panelist_reach,
) -> PaginatedComments:
    access = await _require_access(session, account, check_run_id, reach)
    total = await session.scalar(
        select(func.count()).select_from(ManuscriptComment).where(*_visible(access))
    )
    rows = (
        await session.execute(
            _with_authors(access)
            .order_by(*_PLACE_ORDER)
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).all()
    return PaginatedComments(
        items=[_to_out(comment, author, account.id) for comment, author in rows],
        total=total or 0,
        page=page,
        page_size=page_size,
    )


async def create_comment(
    session: AsyncSession,
    account: Instructor,
    check_run_id: int,
    body: CommentCreateIn,
    settings: Settings,
    *,
    reach: PanelistReach = no_panelist_reach,
) -> CommentOut:
    # Comments stay open after the panel chair records a result: they are
    # discussion about the manuscript, not a judgment the result rests on, so
    # the freeze on sheets and findings deliberately does not cover them.
    access = await _require_access(session, account, check_run_id, reach)
    if not access.can_write:
        raise NotFoundError(f"No check run with id {check_run_id}.")
    text = _clean_body(body.body, settings)
    columns = await _validated_place(session, access, body.anchor, settings)
    # Two requests from one author at once could both pass the count below;
    # the transaction lock makes the second wait and then see the first.
    await session.execute(
        select(func.pg_advisory_xact_lock(_author_run_lock_key(access.check_run_id, account.id)))
    )
    mine = await session.scalar(
        select(func.count())
        .select_from(ManuscriptComment)
        .where(
            ManuscriptComment.check_run_id == access.check_run_id,
            ManuscriptComment.author_id == account.id,
            ManuscriptComment.deleted_at.is_(None),
        )
    )
    limit = settings.comment_max_per_author_per_run
    if (mine or 0) >= limit:
        raise CommentLimitError(messages.COMMENT_LIMIT_REACHED.format(limit=limit))
    comment = ManuscriptComment(
        check_run_id=access.check_run_id,
        author_id=account.id,
        body=text,
        **columns,
    )
    session.add(comment)
    await session.flush()
    await write_audit_event(
        session,
        event_type="manuscript_comment_created",
        check_run_id=access.check_run_id,
        payload={"comment_id": comment.id, "author_id": account.id},
    )
    await session.commit()
    await session.refresh(comment)
    return _to_out(comment, account, account.id)


async def update_comment(
    session: AsyncSession,
    account: Instructor,
    check_run_id: int,
    comment_id: int,
    body: CommentUpdateIn,
    settings: Settings,
    *,
    reach: PanelistReach = no_panelist_reach,
) -> CommentOut:
    access = await _require_access(session, account, check_run_id, reach)
    comment, author = await _visible_comment(session, access, comment_id)
    if comment.author_id is None or comment.author_id != account.id:
        raise ForbiddenError(messages.COMMENT_EDIT_NOT_AUTHOR)
    if body.body is None and body.anchor is None:
        raise CommentInvalidError(messages.COMMENT_NOTHING_TO_CHANGE, field="body")
    changes: dict[str, Any] = {}
    if body.body is not None:
        text = _clean_body(body.body, settings)
        if text != comment.body:
            changes["body"] = text
    if body.anchor is not None:
        columns = await _validated_place(session, access, body.anchor, settings)
        if columns["anchor"] != comment.anchor:
            changes.update(columns)
    if not changes:
        unchanged = _to_out(comment, author, account.id)
        await session.rollback()
        return unchanged
    for name, value in changes.items():
        setattr(comment, name, value)
    comment.edited_at = func.now()
    await write_audit_event(
        session,
        event_type="manuscript_comment_edited",
        check_run_id=access.check_run_id,
        payload={
            "comment_id": comment.id,
            "author_id": account.id,
            "changed": sorted(name for name in changes if name != "page"),
        },
    )
    await session.commit()
    await session.refresh(comment)
    return _to_out(comment, author, account.id)


async def delete_comment(
    session: AsyncSession,
    account: Instructor,
    check_run_id: int,
    comment_id: int,
    *,
    reach: PanelistReach = no_panelist_reach,
) -> None:
    access = await _require_access(session, account, check_run_id, reach)
    comment, _ = await _visible_comment(session, access, comment_id)
    # A comment whose author's account is gone has no author left to delete
    # it, so only the owning instructor (can_delete_any) can.
    mine = comment.author_id is not None and comment.author_id == account.id
    if not mine and not access.can_delete_any:
        raise ForbiddenError(messages.COMMENT_DELETE_NOT_ALLOWED)
    comment.deleted_at = func.now()
    await write_audit_event(
        session,
        event_type="manuscript_comment_deleted",
        check_run_id=access.check_run_id,
        payload={
            "comment_id": comment.id,
            "author_id": comment.author_id,
            "deleted_by": account.id,
        },
    )
    await session.commit()


# --- report and export reads (the caller has already authorized the run) ---


async def count_live_comments(session: AsyncSession, check_run_id: int) -> int:
    count = await session.scalar(
        select(func.count())
        .select_from(ManuscriptComment)
        .where(
            ManuscriptComment.check_run_id == check_run_id,
            ManuscriptComment.deleted_at.is_(None),
        )
    )
    return count or 0


async def comments_marker(session: AsyncSession, check_run_id: int) -> str:
    """A digest of every comment row on the run, deleted ones included, and
    of each author's current name. A prepared PDF is reused only while this
    is unchanged. It is built from the rows' content rather than from their
    timestamps: `now()` is a transaction's start time, so an edit can carry
    an earlier time than a comment created meanwhile, and a newest-time
    marker would miss it."""
    row_text = func.concat_ws(
        "|",
        ManuscriptComment.id,
        ManuscriptComment.author_id,
        ManuscriptComment.page,
        ManuscriptComment.anchor.cast(Text),
        func.md5(ManuscriptComment.body),
        ManuscriptComment.edited_at,
        ManuscriptComment.deleted_at,
        Instructor.display_name,
    )
    rows_text = func.string_agg(row_text, aggregate_order_by(literal("\n"), ManuscriptComment.id))
    digest = await session.scalar(
        select(func.md5(func.coalesce(rows_text, "")))
        .select_from(ManuscriptComment)
        .outerjoin(Instructor, Instructor.id == ManuscriptComment.author_id)
        .where(ManuscriptComment.check_run_id == check_run_id)
    )
    return digest or ""


def _place_label(comment: ManuscriptComment) -> str:
    anchor = comment.anchor
    if anchor.get("kind") == "docx_paragraph":
        return display_anchor(f"\u00b6{anchor['paragraph_index']}")
    return f"Page {comment.page}"


async def comments_for_export(session: AsyncSession, check_run_id: int) -> list[CommentExportOut]:
    rows: Sequence[tuple[ManuscriptComment, Instructor | None]] = (
        await session.execute(
            select(ManuscriptComment, Instructor)
            .outerjoin(Instructor, Instructor.id == ManuscriptComment.author_id)
            .where(
                ManuscriptComment.check_run_id == check_run_id,
                ManuscriptComment.deleted_at.is_(None),
            )
            .order_by(*_PLACE_ORDER)
        )
    ).all()
    return [
        CommentExportOut(
            author_name=_author_out(author).display_name,
            author_role=author.role.value if author is not None else None,
            place=_place_label(comment),
            quote=comment.anchor.get("quote"),
            quote_verified=bool(comment.anchor.get(_QUOTE_VERIFIED, False)),
            body=comment.body,
            created_at=comment.created_at,
            edited=comment.edited_at is not None,
        )
        for comment, author in rows
    ]
