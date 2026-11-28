"""HTTP routes for comments pinned to the manuscript (V-104, F10).

Two doors onto the same service: the instructor's, under the check-run
routes the instructor already uses, and the panelist's, under /panel. Which
comments each account sees and may change is decided by
`app.comments.access.comment_access`, not here.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_instructor, get_current_panelist
from app.comments.access import PanelistReach, get_panelist_reach
from app.comments.schemas import CommentCreateIn, CommentOut, CommentUpdateIn, PaginatedComments
from app.comments.service import create_comment, delete_comment, list_comments, update_comment
from app.config import get_settings
from app.db import DbInt, get_session
from app.models.instructor import Instructor

router = APIRouter(tags=["comments"])

_settings = get_settings()
_DEFAULT_PAGE_SIZE = _settings.comment_list_default_page_size
_MAX_PAGE_SIZE = _settings.list_max_page_size
_MAX_PAGE = _settings.list_max_page

_INSTRUCTOR = "/check-runs/{check_run_id}/comments"
_PANELIST = "/panel/check-runs/{check_run_id}/comments"


# ---- instructor ------------------------------------------------------------


@router.get(_INSTRUCTOR, response_model=PaginatedComments)
async def list_comments_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    page: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE)] = 1,
    page_size: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE_SIZE)] = _DEFAULT_PAGE_SIZE,
) -> PaginatedComments:
    return await list_comments(session, instructor, check_run_id, page=page, page_size=page_size)


@router.post(_INSTRUCTOR, response_model=CommentOut, status_code=201)
async def create_comment_route(
    check_run_id: DbInt,
    body: CommentCreateIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> CommentOut:
    return await create_comment(session, instructor, check_run_id, body, get_settings())


@router.patch(_INSTRUCTOR + "/{comment_id}", response_model=CommentOut)
async def update_comment_route(
    check_run_id: DbInt,
    comment_id: DbInt,
    body: CommentUpdateIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> CommentOut:
    return await update_comment(session, instructor, check_run_id, comment_id, body, get_settings())


@router.delete(_INSTRUCTOR + "/{comment_id}", status_code=204)
async def delete_comment_route(
    check_run_id: DbInt,
    comment_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> Response:
    await delete_comment(session, instructor, check_run_id, comment_id)
    return Response(status_code=204)


# ---- panelist --------------------------------------------------------------


@router.get(_PANELIST, response_model=PaginatedComments)
async def panel_list_comments_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
    reach: Annotated[PanelistReach, Depends(get_panelist_reach)],
    page: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE)] = 1,
    page_size: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE_SIZE)] = _DEFAULT_PAGE_SIZE,
) -> PaginatedComments:
    return await list_comments(
        session, panelist, check_run_id, page=page, page_size=page_size, reach=reach
    )


@router.post(_PANELIST, response_model=CommentOut, status_code=201)
async def panel_create_comment_route(
    check_run_id: DbInt,
    body: CommentCreateIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
    reach: Annotated[PanelistReach, Depends(get_panelist_reach)],
) -> CommentOut:
    return await create_comment(session, panelist, check_run_id, body, get_settings(), reach=reach)


@router.patch(_PANELIST + "/{comment_id}", response_model=CommentOut)
async def panel_update_comment_route(
    check_run_id: DbInt,
    comment_id: DbInt,
    body: CommentUpdateIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
    reach: Annotated[PanelistReach, Depends(get_panelist_reach)],
) -> CommentOut:
    return await update_comment(
        session, panelist, check_run_id, comment_id, body, get_settings(), reach=reach
    )


@router.delete(_PANELIST + "/{comment_id}", status_code=204)
async def panel_delete_comment_route(
    check_run_id: DbInt,
    comment_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
    reach: Annotated[PanelistReach, Depends(get_panelist_reach)],
) -> Response:
    await delete_comment(session, panelist, check_run_id, comment_id, reach=reach)
    return Response(status_code=204)
