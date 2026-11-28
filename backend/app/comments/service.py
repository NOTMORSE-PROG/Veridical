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

from sqlalchemy import Select, func, select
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


def _with_authors(access: CommentAccess) -> Select[tuple[ManuscriptComment, Instructor]]:
    return (
        select(ManuscriptComment, Instructor)
        .join(Instructor, Instructor.id == ManuscriptComment.author_id)
        .where(*_visible(access))
    )


def _to_out(comment: ManuscriptComment, author: Instructor, viewer_id: int) -> CommentOut:
    return CommentOut(
        id=comment.id,
        check_run_id=comment.check_run_id,
        author=CommentAuthorOut(
            id=author.id, display_name=author.display_name, role=author.role.value
        ),
        is_mine=comment.author_id == viewer_id,
        page=comment.page,
        anchor=comment.anchor,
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
) -> CommentAnchor:
    anchor = _bounded_anchor(anchor, settings)
    manuscript = await session.get(Manuscript, access.manuscript_id)
    if manuscript is None or manuscript.purged_at is not None:
        raise GoneError(messages.COMMENT_SOURCE_PURGED)
    target = await read_source(
        session,
        manuscript,
        lambda: asyncio.to_thread(comment_target_for, manuscript, settings),
    )
    _check_place(anchor, target)
    return anchor


def _anchor_columns(anchor: CommentAnchor) -> dict[str, Any]:
    return {
        "page": anchor.page if isinstance(anchor, PdfRegionAnchor) else None,
        "anchor": anchor.model_dump(mode="json"),
    }


def _author_run_lock_key(check_run_id: int, author_id: int) -> int:
    digest = hashlib.blake2b(
        f"manuscript_comment:{check_run_id}:{author_id}".encode(), digest_size=8
    ).digest()
    return int.from_bytes(digest, "big", signed=True)


async def _visible_comment(
    session: AsyncSession, access: CommentAccess, comment_id: int
) -> tuple[ManuscriptComment, Instructor]:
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
    access = await _require_access(session, account, check_run_id, reach)
    if not access.can_write:
        raise NotFoundError(f"No check run with id {check_run_id}.")
    text = _clean_body(body.body, settings)
    anchor = await _validated_place(session, access, body.anchor, settings)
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
        **_anchor_columns(anchor),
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
    if comment.author_id != account.id:
        raise ForbiddenError(messages.COMMENT_EDIT_NOT_AUTHOR)
    if body.body is None and body.anchor is None:
        raise CommentInvalidError(messages.COMMENT_NOTHING_TO_CHANGE, field="body")
    changes: dict[str, Any] = {}
    if body.body is not None:
        text = _clean_body(body.body, settings)
        if text != comment.body:
            changes["body"] = text
    if body.anchor is not None:
        columns = _anchor_columns(await _validated_place(session, access, body.anchor, settings))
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
    if comment.author_id != account.id and not access.can_delete_any:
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


async def comments_marker(session: AsyncSession, check_run_id: int) -> tuple[int, Any]:
    """Changes whenever a comment on the run is added, edited or deleted, so
    a prepared PDF is never reused after its comments changed."""
    row = (
        await session.execute(
            select(
                func.count(),
                func.max(
                    func.greatest(
                        ManuscriptComment.created_at,
                        ManuscriptComment.edited_at,
                        ManuscriptComment.deleted_at,
                    )
                ),
            ).where(ManuscriptComment.check_run_id == check_run_id)
        )
    ).one()
    return row[0], row[1]


def _place_label(comment: ManuscriptComment) -> str:
    anchor = comment.anchor
    if anchor.get("kind") == "docx_paragraph":
        return display_anchor(f"¶{anchor['paragraph_index']}")
    return f"Page {comment.page}"


async def comments_for_export(session: AsyncSession, check_run_id: int) -> list[CommentExportOut]:
    rows: Sequence[tuple[ManuscriptComment, Instructor]] = (
        await session.execute(
            select(ManuscriptComment, Instructor)
            .join(Instructor, Instructor.id == ManuscriptComment.author_id)
            .where(
                ManuscriptComment.check_run_id == check_run_id,
                ManuscriptComment.deleted_at.is_(None),
            )
            .order_by(*_PLACE_ORDER)
        )
    ).all()
    return [
        CommentExportOut(
            author_name=author.display_name,
            author_role=author.role.value,
            place=_place_label(comment),
            quote=comment.anchor.get("quote"),
            body=comment.body,
            created_at=comment.created_at,
            edited=comment.edited_at is not None,
        )
        for comment, author in rows
    ]
