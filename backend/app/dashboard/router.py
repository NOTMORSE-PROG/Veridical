"""Dashboard KPI HTTP surface (screen 4e)."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_instructor
from app.config import get_settings
from app.dashboard.originality import get_originality_overview
from app.dashboard.rubric_pass import get_rubric_pass_overview
from app.dashboard.schemas import (
    DashboardStats,
    OriginalityBand,
    OriginalityOverview,
    OriginalitySort,
    RubricPassOverview,
)
from app.dashboard.service import get_dashboard_stats
from app.db import DbInt, DbText, get_session
from app.models.instructor import Instructor

router = APIRouter(tags=["dashboard"])

_settings = get_settings()
_LIST_MAX_PAGE = _settings.list_max_page
_ORIGINALITY_DEFAULT_PAGE_SIZE = _settings.originality_overview_default_page_size
_ORIGINALITY_MAX_PAGE_SIZE = _settings.originality_overview_max_page_size


@router.get("/stats", response_model=DashboardStats)
async def get_stats_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    # A program name, or "__unset__" for manuscripts with no program set: the
    # same values the Review Desk's program filter takes.
    program: DbText | None = None,
) -> DashboardStats:
    return await get_dashboard_stats(session, instructor.id, program=program)


@router.get("/stats/rubrics", response_model=RubricPassOverview)
async def get_rubric_pass_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    program: DbText | None = None,
) -> RubricPassOverview:
    return await get_rubric_pass_overview(session, instructor.id, program)


@router.get("/stats/originality", response_model=OriginalityOverview)
async def get_originality_overview_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    page: Annotated[DbInt, Query(ge=1, le=_LIST_MAX_PAGE)] = 1,
    page_size: Annotated[DbInt, Query(ge=1, le=_ORIGINALITY_MAX_PAGE_SIZE)] = (
        _ORIGINALITY_DEFAULT_PAGE_SIZE
    ),
    # A program name, or "__unset__" for manuscripts with no program set: the
    # same values the Review Desk's program filter takes.
    program: DbText | None = None,
    band: OriginalityBand | None = None,
    sort: OriginalitySort = OriginalitySort.most_matched,
    # The Overview's page-level program filter: narrows the counts as well
    # as the list, unlike `program`, which narrows the list only.
    scope_program: DbText | None = None,
) -> OriginalityOverview:
    return await get_originality_overview(
        session,
        instructor.id,
        page=page,
        page_size=page_size,
        program=program,
        band=band,
        sort=sort,
        scope_program=scope_program,
    )
