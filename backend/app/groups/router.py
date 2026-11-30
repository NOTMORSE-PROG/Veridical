"""Groups/programs HTTP surface (V-062). `program` rows are seeded once
(migration 0025) and `Group` rows are created implicitly by
`POST /manuscripts/ingest`'s resolve-or-create, never through a dedicated
create endpoint. The owner can correct a group's name and title with
`PATCH /groups/{id}`."""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_instructor
from app.db import DbInt, DbText, get_session
from app.groups.edit import GroupUpdateIn, edit_group
from app.groups.schemas import GroupCollisionOut, GroupOut, ProgramOut
from app.groups.selection import SavedGroupOut, get_saved_group
from app.groups.service import find_rule3_collision, list_groups, list_programs
from app.models.instructor import Instructor

router = APIRouter(tags=["groups"])


@router.get("/programs", response_model=list[ProgramOut])
async def list_programs_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    # Auth-only: every instructor sees the same program list (it isn't
    # instructor-scoped data), but this is still an authenticated route
    # like every other manuscript-adjacent endpoint (BUG-002/D-020).
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> list[ProgramOut]:
    programs = await list_programs(session)
    return [ProgramOut.model_validate(p) for p in programs]


@router.get("/groups", response_model=list[GroupOut])
async def list_groups_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> list[GroupOut]:
    rows = await list_groups(session, instructor.id)
    return [
        GroupOut(id=group.id, name=group.name, program=program_name, title=group.title)
        for group, program_name in rows
    ]


# V-063 (owner's call, 2026-08-19): a read-only pre-check the confirm form
# calls WHILE the instructor is editing -- never writes anything, matching
# rule 3's own "propose, do not apply" wording (`find_rule3_collision`'s
# own docstring has the full account).
@router.get("/groups/collision-check", response_model=GroupCollisionOut)
async def check_group_collision_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    short_name: Annotated[DbText, Query()],
    member_names: Annotated[list[DbText] | None, Query()] = None,
    exclude_group_id: Annotated[DbInt | None, Query(gt=0)] = None,
) -> GroupCollisionOut:
    collision = await find_rule3_collision(
        session, instructor.id, short_name, member_names or [], exclude_group_id
    )
    if collision is None:
        return GroupCollisionOut(collision=False)
    return GroupCollisionOut(collision=True, existing_group_name=collision.name)


@router.get("/groups/{group_id}", response_model=SavedGroupOut)
async def get_saved_group_route(
    group_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> SavedGroupOut:
    return await get_saved_group(session, group_id, instructor.id)


@router.patch("/groups/{group_id}", response_model=SavedGroupOut)
async def edit_group_route(
    group_id: DbInt,
    body: Annotated[GroupUpdateIn, Body()],
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> SavedGroupOut:
    """Correct the name or title of one of the signed-in instructor's own
    groups. Another instructor's group answers 404, as if it did not exist."""
    return await edit_group(session, group_id, instructor.id, body)
