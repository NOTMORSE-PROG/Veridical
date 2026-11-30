"""Account and set events in History: they reach no manuscript, so they are
shown only to the instructor who owns them, through the recorded owner on
new rows and through owned records for rows written before that existed.
Another instructor never sees them, and a payload naming an instructor is
never taken at its word."""

import os

import pytest
from sqlalchemy import text

from app.audit.ownership import MISSING_SUBJECT
from app.audit.service import get_audit_log_detail, list_audit_log, write_audit_event
from app.config import get_settings
from app.errors import NotFoundError
from app.groups.service import normalize_group_name
from app.models.audit import AuditLog
from app.models.enums import AccountRole
from app.models.group import Group
from app.models.instructor import Instructor
from app.models.rubric import Rubric
from app.models.student_outcome import SoSet
from app.panel.accounts import create_panelist, deactivate_panelist
from app.panel.schemas import PanelistCreateIn

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = "veridical_auditownertest"


@pytest.fixture(scope="module")
def scratch_url():
    import asyncio

    from alembic import command
    from tests.test_schema import _admin_execute, _alembic_config, _swap_db

    base = os.environ["DATABASE_URL"]
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}"'))
    asyncio.run(_admin_execute(base, f'CREATE DATABASE "{SCRATCH_DB}"'))
    url = _swap_db(base, SCRATCH_DB)
    command.upgrade(_alembic_config(url), "head")
    yield url
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}" WITH (FORCE)'))


@pytest.fixture()
def session_factory(scratch_url):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url

    engine = create_async_engine(sqlalchemy_url(scratch_url))
    yield async_sessionmaker(engine, expire_on_commit=False)


@pytest.fixture(autouse=True)
async def _clean_tables(session_factory):
    async with session_factory() as session:
        await session.execute(
            text(
                "TRUNCATE audit_log, so_set, rubric, manuscript_group, account_invite, "
                "instructor RESTART IDENTITY CASCADE"
            )
        )
        await session.commit()
    yield


async def _two_instructors(session):
    mine = Instructor(email="mine@demo.local", display_name="Mine")
    theirs = Instructor(email="theirs@demo.local", display_name="Theirs")
    session.add_all([mine, theirs])
    await session.flush()
    return mine, theirs


async def test_new_rows_with_an_owner_are_shown_to_that_instructor_only(session_factory):
    async with session_factory() as session:
        mine, theirs = await _two_instructors(session)
        await write_audit_event(
            session,
            event_type="rubric_renamed",
            check_run_id=None,
            instructor_id=mine.id,
            payload={"instructor_id": mine.id, "rubric_family_id": "not-a-family"},
        )
        await session.commit()
        mine_page = await list_audit_log(session, mine.id)
        assert [item.event_type for item in mine_page.items] == ["rubric_renamed"]
        # The rubric is gone, so plain words say so instead of an id.
        assert mine_page.items[0].subject_label == MISSING_SUBJECT["rubric"]
        assert (await list_audit_log(session, theirs.id)).total == 0
        with pytest.raises(NotFoundError):
            await get_audit_log_detail(session, theirs.id, mine_page.items[0].id)


async def test_panel_member_events_written_by_the_service_reach_history(session_factory):
    settings = get_settings()
    async with session_factory() as session:
        mine, theirs = await _two_instructors(session)
        await session.commit()
        created = await create_panelist(
            session,
            mine,
            PanelistCreateIn(display_name="Prof. Reyes", email="owner.panel@demo.local"),
            settings,
        )
        await deactivate_panelist(session, mine.id, created.panelist.id)
        page = await list_audit_log(session, mine.id)
        assert sorted(item.event_type for item in page.items) == [
            "panelist_created",
            "panelist_deactivated",
            "panelist_invite_issued",
        ]
        assert {item.subject_label for item in page.items} == {"Prof. Reyes"}
        assert (await list_audit_log(session, theirs.id)).total == 0


async def test_rows_from_before_the_owner_column_resolve_through_owned_records(
    session_factory,
):
    async with session_factory() as session:
        mine, theirs = await _two_instructors(session)
        panelist = Instructor(
            email="p@demo.local",
            display_name="Panel One",
            role=AccountRole.panelist,
            created_by_instructor_id=mine.id,
        )
        group = Group(instructor_id=mine.id, name="Team A", name_normalized="team a")
        so_set = SoSet(instructor_id=mine.id, title="BSIT outcomes")
        rubric = Rubric(instructor_id=mine.id, title="Format", source_file="r.pdf")
        session.add_all([panelist, group, so_set, rubric])
        await session.flush()
        legacy = [
            ("panelist_invite_accepted", {"panelist_id": panelist.id}),
            ("panel_assignment_changed", {"group_id": group.id, "added": [panelist.id]}),
            ("so_set_changed", {"so_set_id": so_set.id}),
            ("so_tags_changed", {"rubric_id": rubric.id}),
            ("rubric_renamed", {"rubric_family_id": str(rubric.rubric_family_id)}),
            # Deleted set: no owned record says whose it was, so nobody sees it.
            ("so_set_deleted", {"so_set_id": 999_999, "instructor_id": mine.id}),
            # A payload's own instructor id is not ownership.
            ("panelist_created", {"panelist_id": 888_888, "instructor_id": mine.id}),
            # An odd stored value must not break the query.
            ("panel_assignment_changed", {"group_id": "12abc"}),
        ]
        for event_type, payload in legacy:
            session.add(AuditLog(event_type=event_type, check_run_id=None, payload=payload))
        await session.commit()

        page = await list_audit_log(session, mine.id)
        labels = {item.event_type: item.subject_label for item in page.items}
        assert labels == {
            "panelist_invite_accepted": "Panel One",
            "panel_assignment_changed": "Team A",
            "so_set_changed": "BSIT outcomes",
            "so_tags_changed": "Format",
            "rubric_renamed": "Format",
        }
        assert page.total == 5
        assert (await list_audit_log(session, theirs.id)).total == 0


async def test_a_deleted_group_is_named_in_plain_words(session_factory):
    async with session_factory() as session:
        mine, _ = await _two_instructors(session)
        group = Group(
            instructor_id=mine.id, name="Gone Team", name_normalized=normalize_group_name("Gone")
        )
        session.add(group)
        await session.flush()
        await write_audit_event(
            session,
            event_type="panel_assignment_changed",
            check_run_id=None,
            instructor_id=mine.id,
            payload={"group_id": group.id, "instructor_id": mine.id, "added": [], "removed": []},
        )
        await session.commit()
        await session.delete(group)
        await session.commit()
        page = await list_audit_log(session, mine.id)
        assert page.items[0].subject_label == MISSING_SUBJECT["group"]
        detail = await get_audit_log_detail(session, mine.id, page.items[0].id)
        assert detail.subject_label == MISSING_SUBJECT["group"]


async def test_another_instructors_record_is_never_used_for_a_label(session_factory):
    """An owner-stamped row whose payload names someone else's group shows
    the missing-record words, never the other instructor's group name."""
    async with session_factory() as session:
        mine, theirs = await _two_instructors(session)
        their_group = Group(instructor_id=theirs.id, name="Private", name_normalized="private")
        session.add(their_group)
        await session.flush()
        await write_audit_event(
            session,
            event_type="panel_assignment_changed",
            check_run_id=None,
            instructor_id=mine.id,
            payload={"group_id": their_group.id},
        )
        await session.commit()
        page = await list_audit_log(session, mine.id)
        assert page.items[0].subject_label == MISSING_SUBJECT["group"]
        assert (await list_audit_log(session, theirs.id)).total == 0
