"""Which audit rows outside any manuscript belong to an instructor, and what
each one is about.

Most audit rows reach their instructor through a check run or a manuscript.
Account and set events (panel members, group panels, Student Outcome sets,
outcome tags, rubric renames, group edits) have neither. Since migration
0059 those rows carry `instructor_id`. Rows written before it are matched
through the ids in their payload, and only through a table that records who
owns that id today: a payload's own `instructor_id` is never taken at its
word. A row whose id no longer resolves (a deleted Student Outcome set, say)
stays out of every instructor's History rather than being guessed into one.
"""

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any

from sqlalchemy import (
    BigInteger,
    ColumnElement,
    String,
    and_,
    case,
    cast,
    exists,
    false,
    or_,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.audit import AuditLog
from app.models.group import Group
from app.models.instructor import Instructor
from app.models.rubric import Rubric
from app.models.student_outcome import SoSet

PANELIST_EVENTS = frozenset(
    {
        "panelist_created",
        "panelist_invite_issued",
        "panelist_invite_revoked",
        "panelist_invite_accepted",
        "panelist_deactivated",
        "panelist_reactivated",
    }
)
GROUP_EVENTS = frozenset({"panel_assignment_changed", "group_details_edited"})
SO_SET_EVENTS = frozenset({"so_set_created", "so_set_changed", "so_set_deleted"})
RUBRIC_EVENTS = frozenset({"so_tags_changed"})
RUBRIC_FAMILY_EVENTS = frozenset({"rubric_renamed"})

# Shown in place of a name when the thing an entry is about is gone. Plain
# words, so History never falls back to a bare "Group #12".
MISSING_SUBJECT = {
    "group": "a group that no longer exists",
    "panelist": "a panel member who is no longer listed",
    "so_set": "a Student Outcome set that was deleted",
    "rubric": "a rubric that no longer exists",
}


def _payload_id(key: str) -> ColumnElement[int | None]:
    """The payload's integer id under `key`, or NULL. Guarded, so one odd
    stored value cannot fail the whole History query."""
    text_value = AuditLog.payload[key].astext
    return case((text_value.op("~")("^[0-9]{1,18}$"), cast(text_value, BigInteger)))


def _legacy_owned(instructor_id: int) -> ColumnElement[bool]:
    """Rows written before `instructor_id` existed, matched through the
    current owner of the id in their payload."""
    panelist = exists().where(
        Instructor.id == _payload_id("panelist_id"),
        Instructor.created_by_instructor_id == instructor_id,
    )
    group = exists().where(
        Group.id == _payload_id("group_id"), Group.instructor_id == instructor_id
    )
    so_set = exists().where(
        SoSet.id == _payload_id("so_set_id"), SoSet.instructor_id == instructor_id
    )
    rubric = exists().where(
        Rubric.id == _payload_id("rubric_id"), Rubric.instructor_id == instructor_id
    )
    family = exists().where(
        cast(Rubric.rubric_family_id, String) == AuditLog.payload["rubric_family_id"].astext,
        Rubric.instructor_id == instructor_id,
    )
    return and_(
        AuditLog.instructor_id.is_(None),
        AuditLog.check_run_id.is_(None),
        AuditLog.manuscript_id.is_(None),
        or_(
            and_(AuditLog.event_type.in_(PANELIST_EVENTS), panelist),
            and_(AuditLog.event_type.in_(GROUP_EVENTS), group),
            and_(AuditLog.event_type.in_(SO_SET_EVENTS), so_set),
            and_(AuditLog.event_type.in_(RUBRIC_EVENTS), rubric),
            and_(AuditLog.event_type.in_(RUBRIC_FAMILY_EVENTS), family),
        ),
    )


def owned_without_manuscript(instructor_id: int) -> ColumnElement[bool]:
    """The condition for an audit row that reaches no manuscript but
    belongs to this instructor."""
    if instructor_id <= 0:
        return false()
    return or_(AuditLog.instructor_id == instructor_id, _legacy_owned(instructor_id))


def _int(value: Any) -> int | None:
    return value if type(value) is int and value > 0 else None


@dataclass(frozen=True)
class _Lookup:
    events: frozenset[str]
    key: str
    missing: str
    load: Callable[[AsyncSession, int, set[Any]], Any]


async def _group_names(session: AsyncSession, instructor_id: int, ids: set[Any]) -> dict:
    rows = await session.execute(
        select(Group.id, Group.name).where(Group.id.in_(ids), Group.instructor_id == instructor_id)
    )
    return dict(rows.tuples().all())


async def _panelist_names(session: AsyncSession, instructor_id: int, ids: set[Any]) -> dict:
    rows = await session.execute(
        select(Instructor.id, Instructor.display_name).where(
            Instructor.id.in_(ids), Instructor.created_by_instructor_id == instructor_id
        )
    )
    return dict(rows.tuples().all())


async def _so_set_titles(session: AsyncSession, instructor_id: int, ids: set[Any]) -> dict:
    rows = await session.execute(
        select(SoSet.id, SoSet.title).where(SoSet.id.in_(ids), SoSet.instructor_id == instructor_id)
    )
    return dict(rows.tuples().all())


async def _rubric_titles(session: AsyncSession, instructor_id: int, ids: set[Any]) -> dict:
    rows = await session.execute(
        select(Rubric.id, Rubric.title).where(
            Rubric.id.in_(ids), Rubric.instructor_id == instructor_id
        )
    )
    return dict(rows.tuples().all())


async def _family_titles(session: AsyncSession, instructor_id: int, ids: set[Any]) -> dict:
    rows = await session.execute(
        select(cast(Rubric.rubric_family_id, String), Rubric.title).where(
            cast(Rubric.rubric_family_id, String).in_(ids), Rubric.instructor_id == instructor_id
        )
    )
    return dict(rows.tuples().all())


_LOOKUPS = (
    _Lookup(GROUP_EVENTS, "group_id", MISSING_SUBJECT["group"], _group_names),
    _Lookup(PANELIST_EVENTS, "panelist_id", MISSING_SUBJECT["panelist"], _panelist_names),
    _Lookup(SO_SET_EVENTS, "so_set_id", MISSING_SUBJECT["so_set"], _so_set_titles),
    _Lookup(RUBRIC_EVENTS, "rubric_id", MISSING_SUBJECT["rubric"], _rubric_titles),
    _Lookup(RUBRIC_FAMILY_EVENTS, "rubric_family_id", MISSING_SUBJECT["rubric"], _family_titles),
)


def _key_value(lookup: _Lookup, payload: dict[str, Any]) -> Any:
    value = payload.get(lookup.key)
    if lookup.key == "rubric_family_id":
        return value if isinstance(value, str) and value else None
    return _int(value)


async def subject_labels(
    session: AsyncSession, instructor_id: int, rows: Iterable[AuditLog]
) -> dict[int, str]:
    """Audit row id to the current name of what it is about, for account and
    set events. One query per kind of subject on the page, never per row.
    Names are read only from the signed-in instructor's own records."""
    rows = list(rows)
    labels: dict[int, str] = {}
    for lookup in _LOOKUPS:
        wanted = [
            (row.id, value)
            for row in rows
            if row.event_type in lookup.events
            and (value := _key_value(lookup, row.payload or {})) is not None
        ]
        if not wanted:
            continue
        names = await lookup.load(session, instructor_id, {value for _, value in wanted})
        for row_id, value in wanted:
            labels[row_id] = names.get(value) or lookup.missing
    return labels
