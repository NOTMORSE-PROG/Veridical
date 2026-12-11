"""Student Outcome sets HTTP surface (V-101): list, create, import, read,
rename, replace the outcome list, delete, and refreshing one check's copy
of its tags. Instructors only."""

from typing import Annotated

from fastapi import APIRouter, Depends, Form, Query, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app import messages
from app.auth.dependencies import get_current_instructor
from app.config import get_settings
from app.db import DbInt, DbText, get_session
from app.errors import FileTooLargeError
from app.models.instructor import Instructor
from app.so.schemas import (
    OutcomesReplace,
    OutcomesReplaceOut,
    OutcomeTagsRefreshIn,
    OutcomeTagsRefreshOut,
    PaginatedSoSets,
    SoSetCreate,
    SoSetDeleteOut,
    SoSetOut,
    SoSetUpdate,
)
from app.so.service import (
    create_set,
    delete_set,
    get_set,
    import_set,
    list_sets,
    replace_outcomes,
    update_set,
)
from app.so.snapshot import refresh_outcome_tags
from app.so.validate import import_kind

router = APIRouter(tags=["student-outcomes"])
_settings = get_settings()
_LIST_MAX_PAGE = _settings.list_max_page
_DEFAULT_PAGE_SIZE = _settings.so_set_list_default_page_size
_MAX_PAGE_SIZE = _settings.so_set_list_max_page_size
# Read buffer for the import upload; the size limit itself is a setting.
_CHUNK_BYTES = 64 * 1024


@router.get("/so-sets", response_model=PaginatedSoSets)
async def list_so_sets_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    page: Annotated[DbInt, Query(ge=1, le=_LIST_MAX_PAGE)] = 1,
    page_size: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE_SIZE)] = _DEFAULT_PAGE_SIZE,
) -> PaginatedSoSets:
    return await list_sets(session, instructor.id, page=page, page_size=page_size)


@router.post("/so-sets", response_model=SoSetOut, status_code=201)
async def create_so_set_route(
    body: SoSetCreate,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> SoSetOut:
    return await create_set(session, instructor.id, body, get_settings())


@router.post("/so-sets/import", response_model=SoSetOut, status_code=201)
async def import_so_set_route(
    file: UploadFile,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    title: Annotated[DbText | None, Form()] = None,
    program_ids: Annotated[list[DbInt] | None, Form()] = None,
    program_id: Annotated[DbInt | None, Form()] = None,
) -> SoSetOut:
    # `program_ids` (repeat the field) names the programs; the single
    # `program_id` form field is the deprecated way to name one.
    if program_ids is None and program_id is not None:
        program_ids = [program_id]
    settings = get_settings()
    # Refuse a spreadsheet or PDF by name before reading any of it.
    import_kind(file.filename or "", file.content_type)
    limit = settings.so_import_max_bytes
    data = bytearray()
    while chunk := await file.read(_CHUNK_BYTES):
        data.extend(chunk)
        if len(data) > limit:
            raise FileTooLargeError(messages.SO_IMPORT_TOO_LARGE.format(max_bytes=limit))
    return await import_set(
        session,
        instructor.id,
        bytes(data),
        filename=file.filename or "",
        content_type=file.content_type,
        title=title,
        program_ids=program_ids,
        settings=settings,
    )


@router.get("/so-sets/{so_set_id}", response_model=SoSetOut)
async def get_so_set_route(
    so_set_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> SoSetOut:
    return await get_set(session, so_set_id, instructor.id)


@router.patch("/so-sets/{so_set_id}", response_model=SoSetOut)
async def update_so_set_route(
    so_set_id: DbInt,
    body: SoSetUpdate,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> SoSetOut:
    return await update_set(session, so_set_id, instructor.id, body, get_settings())


@router.put("/so-sets/{so_set_id}/outcomes", response_model=OutcomesReplaceOut)
async def replace_outcomes_route(
    so_set_id: DbInt,
    body: OutcomesReplace,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    force: bool = False,
) -> OutcomesReplaceOut:
    return await replace_outcomes(
        session, so_set_id, instructor.id, body.outcomes, get_settings(), force=force
    )


@router.delete("/so-sets/{so_set_id}", response_model=SoSetDeleteOut)
async def delete_so_set_route(
    so_set_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    force: bool = False,
) -> SoSetDeleteOut:
    return await delete_set(session, so_set_id, instructor.id, force=force)


@router.post(
    "/check-runs/{check_run_id}/outcome-tags/refresh", response_model=OutcomeTagsRefreshOut
)
async def refresh_outcome_tags_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    body: OutcomeTagsRefreshIn | None = None,
) -> OutcomeTagsRefreshOut:
    return await refresh_outcome_tags(
        session,
        check_run_id,
        instructor.id,
        confirm_after_decision=body.confirm_after_decision if body else False,
    )
