"""The instructor's panel routes (V-103): who sits on each group's panel,
an overview across groups, and the panel's sheets for one check."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_instructor
from app.config import get_settings
from app.db import DbInt, DbText, get_session
from app.models.instructor import Instructor
from app.panel.assignment import get_group_panel, panel_overview, set_group_chair, set_group_panel
from app.panel.comparison import panel_comparison, reopen_sheet
from app.panel.sheet_schemas import (
    ComparisonPanelistOut,
    GroupChairIn,
    GroupPanelIn,
    GroupPanelOut,
    PaginatedPanelOverview,
    PanelComparisonOut,
    SheetRevisionIn,
)

router = APIRouter(tags=["panel"])

_settings = get_settings()
_DEFAULT_PAGE_SIZE = _settings.panel_list_default_page_size
_MAX_PAGE_SIZE = _settings.list_max_page_size
_MAX_PAGE = _settings.list_max_page


@router.get("/groups/{group_id}/panel", response_model=GroupPanelOut)
async def get_group_panel_route(
    group_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> GroupPanelOut:
    return await get_group_panel(session, instructor.id, group_id)


@router.put("/groups/{group_id}/panel", response_model=GroupPanelOut)
async def set_group_panel_route(
    group_id: DbInt,
    body: GroupPanelIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> GroupPanelOut:
    return await set_group_panel(
        session, instructor.id, group_id, body.panelist_ids, get_settings()
    )


@router.put("/groups/{group_id}/panel/chair", response_model=GroupPanelOut)
async def set_group_chair_route(
    group_id: DbInt,
    body: GroupChairIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> GroupPanelOut:
    """Name the panelist who records this group's final result, or clear it."""
    return await set_group_chair(session, instructor.id, group_id, body.panelist_id)


@router.get("/panel-overview", response_model=PaginatedPanelOverview)
async def panel_overview_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    page: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE)] = 1,
    page_size: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE_SIZE)] = _DEFAULT_PAGE_SIZE,
    # A program name, or "__unset__" for groups with no program set.
    program: DbText | None = None,
) -> PaginatedPanelOverview:
    return await panel_overview(
        session, instructor.id, page=page, page_size=page_size, program=program
    )


@router.get("/check-runs/{check_run_id}/panel", response_model=PanelComparisonOut)
async def panel_comparison_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> PanelComparisonOut:
    return await panel_comparison(session, instructor.id, check_run_id, get_settings())


@router.post(
    "/check-runs/{check_run_id}/panel/sheets/{sheet_id}/reopen",
    response_model=ComparisonPanelistOut,
)
async def reopen_sheet_route(
    check_run_id: DbInt,
    sheet_id: DbInt,
    body: SheetRevisionIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> ComparisonPanelistOut:
    return await reopen_sheet(
        session, instructor.id, check_run_id, sheet_id, body.expected_revision
    )
