"""Panelist management for instructors (F9, V-100). Every route here is
instructor-only; the public half of an invite lives under /auth/invite."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_instructor
from app.config import get_settings
from app.db import DbInt, get_session
from app.models.instructor import Instructor
from app.panel.accounts import (
    create_panelist,
    deactivate_panelist,
    list_panelists,
    reactivate_panelist,
    reissue_invite,
    revoke_invite,
)
from app.panel.schemas import (
    PaginatedPanelists,
    PanelistCreateIn,
    PanelistInviteOut,
    PanelistOut,
)

router = APIRouter(prefix="/panelists", tags=["panel"])

_settings = get_settings()
_DEFAULT_PAGE_SIZE = _settings.panelist_list_default_page_size
_MAX_PAGE_SIZE = _settings.list_max_page_size
_MAX_PAGE = _settings.list_max_page


def _never_store(response: Response) -> None:
    # These two responses carry the link, which works as a password until
    # it is used; no cache may keep a copy.
    response.headers["Cache-Control"] = "no-store"


@router.post("", response_model=PanelistInviteOut, status_code=201)
async def create_panelist_route(
    body: PanelistCreateIn,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> PanelistInviteOut:
    _never_store(response)
    return await create_panelist(session, instructor, body, get_settings())


@router.get("", response_model=PaginatedPanelists)
async def list_panelists_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    page: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE)] = 1,
    page_size: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE_SIZE)] = _DEFAULT_PAGE_SIZE,
) -> PaginatedPanelists:
    return await list_panelists(session, instructor.id, page=page, page_size=page_size)


@router.post("/{panelist_id}/invite", response_model=PanelistInviteOut)
async def reissue_invite_route(
    panelist_id: DbInt,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> PanelistInviteOut:
    _never_store(response)
    return await reissue_invite(session, instructor.id, panelist_id, get_settings())


@router.delete("/{panelist_id}/invite", response_model=PanelistOut)
async def revoke_invite_route(
    panelist_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> PanelistOut:
    return await revoke_invite(session, instructor.id, panelist_id)


@router.post("/{panelist_id}/deactivate", response_model=PanelistOut)
async def deactivate_panelist_route(
    panelist_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> PanelistOut:
    return await deactivate_panelist(session, instructor.id, panelist_id)


@router.post("/{panelist_id}/reactivate", response_model=PanelistOut)
async def reactivate_panelist_route(
    panelist_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> PanelistOut:
    return await reactivate_panelist(session, instructor.id, panelist_id)
