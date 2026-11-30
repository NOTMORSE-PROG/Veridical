"""Correcting a saved group's name and title (F1): owner only, audited, and
reports show the corrected title while saying what was recorded before."""

import os

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select, text

import app.auth.service as auth_service
from app.audit.service import list_audit_log
from app.auth.security import hash_password
from app.config import get_settings
from app.errors import ConflictError, FileMalformedError, NotFoundError
from app.groups.edit import GroupUpdateIn, edit_group
from app.groups.service import DEFAULT_GROUP_LABEL, normalize_group_name
from app.models.audit import AuditLog
from app.models.group import Group
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = "veridical_groupedittest"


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
                "TRUNCATE audit_log, manuscript, group_member, manuscript_group, "
                "instructor RESTART IDENTITY CASCADE"
            )
        )
        await session.commit()
    yield


def _group(instructor_id: int, name: str, title: str | None = None) -> Group:
    return Group(
        instructor_id=instructor_id,
        name=name,
        name_normalized=normalize_group_name(name),
        title=title,
    )


async def _seed(session_factory):
    async with session_factory() as session:
        owner = Instructor(email="owner@demo.local", display_name="Owner")
        other = Instructor(email="other@demo.local", display_name="Other")
        session.add_all([owner, other])
        await session.flush()
        group = _group(owner.id, "VERIDICAL", "Chapter 1: Introduction")
        taken = _group(owner.id, "Atlas")
        ungrouped = _group(owner.id, DEFAULT_GROUP_LABEL)
        session.add_all([group, taken, ungrouped])
        await session.flush()
        session.add(
            Manuscript(
                instructor_id=owner.id,
                group_id=group.id,
                group_label=group.name,
                file_ref="a.pdf",
            )
        )
        await session.commit()
        return owner.id, other.id, group.id, ungrouped.id


async def test_owner_corrects_title_and_name_and_it_is_audited(session_factory):
    owner, _, group_id, _ = await _seed(session_factory)
    async with session_factory() as session:
        saved = await edit_group(
            session,
            group_id,
            owner,
            GroupUpdateIn(name="  VERIDICAL Team  ", title="Readiness Checking for Capstones"),
        )
        assert saved.name == "VERIDICAL Team"
        assert saved.title == "Readiness Checking for Capstones"
        label = await session.scalar(
            select(Manuscript.group_label).where(Manuscript.group_id == group_id)
        )
        assert label == "VERIDICAL Team"
        row = await session.scalar(
            select(AuditLog).where(AuditLog.event_type == "group_details_edited")
        )
        assert row.instructor_id == owner and row.check_run_id is None
        assert row.payload["fields"] == ["name", "title"]
        assert row.payload["before"]["title"] == "Chapter 1: Introduction"
        page = await list_audit_log(session, owner)
        assert [item.event_type for item in page.items] == ["group_details_edited"]
        assert page.items[0].subject_label == "VERIDICAL Team"


async def test_only_sent_fields_change_and_blank_title_clears_it(session_factory):
    owner, _, group_id, _ = await _seed(session_factory)
    async with session_factory() as session:
        saved = await edit_group(session, group_id, owner, GroupUpdateIn(title="  "))
        assert saved.title is None and saved.name == "VERIDICAL"
        again = await edit_group(session, group_id, owner, GroupUpdateIn(title=None))
        assert again.title is None
        rows = (await session.scalars(select(AuditLog))).all()
        # Nothing changed the second time, so nothing more was recorded.
        assert len(rows) == 1


async def test_another_instructors_group_is_not_found(session_factory):
    _, other, group_id, _ = await _seed(session_factory)
    async with session_factory() as session:
        with pytest.raises(NotFoundError):
            await edit_group(session, group_id, other, GroupUpdateIn(title="Taken over"))
        group = await session.get(Group, group_id)
        assert group.title == "Chapter 1: Introduction"


async def test_name_taken_reserved_and_ungrouped_are_refused(session_factory):
    owner, _, group_id, ungrouped_id = await _seed(session_factory)
    async with session_factory() as session:
        with pytest.raises(ConflictError):
            await edit_group(session, group_id, owner, GroupUpdateIn(name="atlas"))
        with pytest.raises(FileMalformedError):
            await edit_group(session, group_id, owner, GroupUpdateIn(name="ungrouped"))
        with pytest.raises(ConflictError):
            await edit_group(session, ungrouped_id, owner, GroupUpdateIn(title="A title"))
    # Too long a title never reaches the service: the request body refuses it.
    with pytest.raises(ValidationError):
        GroupUpdateIn(title="x" * 501)


async def test_case_only_rename_keeps_the_same_group(session_factory):
    owner, _, group_id, _ = await _seed(session_factory)
    async with session_factory() as session:
        saved = await edit_group(session, group_id, owner, GroupUpdateIn(name="Veridical"))
        assert saved.name == "Veridical" and saved.id == group_id


@pytest.fixture()
def client(scratch_url, tmp_path, monkeypatch):
    import app.db as db

    monkeypatch.setenv("DATABASE_URL", scratch_url)
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("VERIDICAL_FAKE_LLM", "1")
    get_settings.cache_clear()
    db._engine = None
    auth_service._rate_limiter = None
    from app.main import app

    with TestClient(app) as c:
        yield c
    db._engine = None
    auth_service._rate_limiter = None


def test_patch_route_is_owner_only(client, scratch_url):
    import asyncio

    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url

    async def seed():
        # Its own engine: this runs on a fresh event loop, not the test's.
        engine = create_async_engine(sqlalchemy_url(scratch_url))
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            owner, other, group_id, _ = await _seed(factory)
            async with factory() as session:
                for account_id in (owner, other):
                    account = await session.get(Instructor, account_id)
                    account.password_hash = hash_password("s3cret!")
                await session.commit()
            return group_id
        finally:
            await engine.dispose()

    group_id = asyncio.run(seed())
    assert client.patch(f"/groups/{group_id}", json={"title": "x"}).status_code == 401

    client.post("/auth/login", json={"email": "other@demo.local", "password": "s3cret!"})
    assert client.patch(f"/groups/{group_id}", json={"title": "x"}).status_code == 404
    client.post("/auth/logout")

    client.post("/auth/login", json={"email": "owner@demo.local", "password": "s3cret!"})
    assert client.patch(f"/groups/{group_id}", json={"colour": "red"}).status_code == 422
    response = client.patch(f"/groups/{group_id}", json={"title": "A corrected title"})
    assert response.status_code == 200
    body = response.json()
    assert body["title"] == "A corrected title" and len(body["fingerprint"]) == 64
    listed = client.get("/groups").json()
    assert {"id": group_id, "name": "VERIDICAL", "program": None, "title": "A corrected title"} in (
        listed
    )
