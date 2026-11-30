"""Correcting a saved group's name or title (F1).

A title read from the title page can be wrong ("Chapter 1: Introduction"),
and until now nothing could fix it, so every report kept it. The owner can
now change the name and the title. Members and program are left alone: they
are changed by assigning manuscripts, as before.

The title is identity, not a judgment, so reports show the group's current
title and say when it differs from the one recorded when the check began
(`app/report/subject_identity.py`).
"""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import messages
from app.audit.service import write_audit_event
from app.db import DbText
from app.errors import ConflictError, FileMalformedError, NotFoundError
from app.groups.selection import SavedGroupOut, get_saved_group
from app.groups.service import DEFAULT_GROUP_LABEL, normalize_group_name, validate_group_fields
from app.models.group import Group
from app.models.manuscript import Manuscript

# DbText refuses text Postgres cannot store (a NUL character, say) with a 422.
GroupNameIn = Annotated[
    DbText, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
GroupTitleIn = Annotated[DbText, StringConstraints(strip_whitespace=True, max_length=500)]


class GroupUpdateIn(BaseModel):
    """Only the fields sent are changed. An empty title clears it, which the
    screens show as "Not recorded"."""

    model_config = ConfigDict(extra="forbid")

    name: GroupNameIn | None = None
    title: GroupTitleIn | None = Field(default=None)


async def edit_group(
    session: AsyncSession, group_id: int, instructor_id: int, body: GroupUpdateIn
) -> SavedGroupOut:
    group = await session.scalar(
        select(Group)
        .where(Group.id == group_id, Group.instructor_id == instructor_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if group is None:
        raise NotFoundError(f"No saved group with id {group_id}.")
    default_key = normalize_group_name(DEFAULT_GROUP_LABEL)
    if group.name_normalized == default_key:
        # The "Ungrouped" record holds manuscripts that have no group yet; it
        # is not a team, so it has no name or title to correct.
        raise ConflictError(messages.GROUP_EDIT_UNGROUPED)

    sent = body.model_fields_set
    name = body.name if "name" in sent and body.name is not None else group.name
    title = group.title
    if "title" in sent:
        title = body.title or None
    validate_group_fields(name, [], title)
    normalized = normalize_group_name(name)
    if normalized == default_key:
        raise FileMalformedError(messages.GROUP_NAME_RESERVED.format(name=DEFAULT_GROUP_LABEL))

    changed = []
    previous = {"name": group.name, "title": group.title}
    if name != group.name:
        if normalized != group.name_normalized:
            taken = await session.scalar(
                select(Group.id).where(
                    Group.instructor_id == instructor_id,
                    Group.name_normalized == normalized,
                    Group.id != group.id,
                )
            )
            if taken is not None:
                raise ConflictError(messages.GROUP_NAME_TAKEN.format(name=name))
        group.name = name
        group.name_normalized = normalized
        changed.append("name")
        # Manuscript lists and History read the group's name from each
        # manuscript's copy of it, so the copies follow the new name.
        await session.execute(
            update(Manuscript)
            .where(Manuscript.group_id == group.id, Manuscript.instructor_id == instructor_id)
            .values(group_label=name)
        )
    if title != group.title:
        group.title = title
        changed.append("title")
    if not changed:
        await session.commit()
        return await get_saved_group(session, group_id, instructor_id)

    await write_audit_event(
        session,
        event_type="group_details_edited",
        check_run_id=None,
        instructor_id=instructor_id,
        payload={
            "instructor_id": instructor_id,
            "group_id": group.id,
            "fields": changed,
            "before": {field: previous[field] for field in changed},
            "after": {field: getattr(group, field) for field in changed},
        },
    )
    try:
        await session.commit()
    except IntegrityError as exc:
        # Another tab took the same name between the check and the save.
        await session.rollback()
        raise ConflictError(messages.GROUP_NAME_TAKEN.format(name=name)) from exc
    return await get_saved_group(session, group_id, instructor_id)
