"""Flag evidence/annotation/override HTTP surface (F8.2/F8.4, screen 4i)."""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_instructor
from app.db import DbInt, get_session
from app.flags.schemas import (
    AnnotateFlagIn,
    ConfirmCitationSourceIn,
    ConfirmCitationSourceOut,
    ConfirmFindingIn,
    ConfirmFindingOut,
    CorrectStatValuesIn,
    CorrectStatValuesOut,
    FlagOut,
    OverrideFlagIn,
    OverrideFlagOut,
)
from app.flags.service import (
    annotate_flag,
    confirm_citation_source,
    confirm_finding,
    correct_flag_values,
    get_flag,
    override_flag,
    owned_flag_run_id,
)
from app.models.instructor import Instructor
from app.panel.findings_read import finding_history
from app.panel.refusal import refuse_instructor_judgment
from app.panel.sheet_schemas import FindingHistoryOut
from app.report.service import attach_report_figures

router = APIRouter(prefix="/flags", tags=["flags"])


@router.get("/{flag_id}", response_model=FlagOut)
async def get_flag_route(
    flag_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> FlagOut:
    return await get_flag(session, flag_id, instructor.id)


@router.get("/{flag_id}/history", response_model=FindingHistoryOut)
async def flag_history_route(
    flag_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> FindingHistoryOut:
    """Who did what to this finding, oldest first: panel members' actions and
    any recorded earlier by an instructor. Read only."""
    run_id = await owned_flag_run_id(session, flag_id, instructor.id)
    return await finding_history(session, run_id, flag_id, for_panelist=False)


@router.post(
    "/{flag_id}/annotate",
    response_model=FlagOut,
    dependencies=[Depends(refuse_instructor_judgment)],
)
async def annotate_flag_route(
    flag_id: DbInt,
    body: AnnotateFlagIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> FlagOut:
    # Once the chair records a result, findings are frozen for everyone.
    return await annotate_flag(
        session, flag_id, instructor.id, body.annotation, require_open_result=True
    )


@router.post(
    "/{flag_id}/override",
    response_model=OverrideFlagOut,
    dependencies=[Depends(refuse_instructor_judgment)],
)
async def override_flag_route(
    flag_id: DbInt,
    body: OverrideFlagIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> OverrideFlagOut:
    out = await override_flag(
        session, flag_id, instructor.id, body.reason, expected_revision=body.expected_revision
    )
    out.report = await attach_report_figures(session, out.report)
    return out


@router.post(
    "/{flag_id}/confirm-finding",
    response_model=ConfirmFindingOut,
    dependencies=[Depends(refuse_instructor_judgment)],
)
async def confirm_finding_route(
    flag_id: DbInt,
    body: ConfirmFindingIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> ConfirmFindingOut:
    out = await confirm_finding(
        session, flag_id, instructor.id, body.note, expected_revision=body.expected_revision
    )
    out.report = await attach_report_figures(session, out.report)
    return out


@router.post(
    "/{flag_id}/confirm-source",
    response_model=ConfirmCitationSourceOut,
    dependencies=[Depends(refuse_instructor_judgment)],
)
async def confirm_citation_source_route(
    flag_id: DbInt,
    body: ConfirmCitationSourceIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> ConfirmCitationSourceOut:
    out = await confirm_citation_source(
        session, flag_id, instructor.id, body.reason, expected_revision=body.expected_revision
    )
    out.report = await attach_report_figures(session, out.report)
    return out


@router.post(
    "/{flag_id}/correct-values",
    response_model=CorrectStatValuesOut,
    dependencies=[Depends(refuse_instructor_judgment)],
)
async def correct_flag_values_route(
    flag_id: DbInt,
    body: CorrectStatValuesIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> CorrectStatValuesOut:
    out = await correct_flag_values(
        session,
        flag_id,
        instructor.id,
        body.values,
        body.note,
        expected_revision=body.expected_revision,
    )
    out.report = await attach_report_figures(session, out.report)
    return out
