"""V-018 HTTP surface smoke test: POST/GET /check-runs, auth-gated (same
convention as test_auth_router.py), fake-LLM mode end-to-end through the
real FastAPI app.
"""

import os

import pytest
from fastapi.testclient import TestClient

import app.auth.service as auth_service
from app.auth.security import hash_password
from app.config import get_settings

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = "veridical_pipelineapitest"


@pytest.fixture(scope="module")
def api_scratch_url():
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
def client(api_scratch_url, tmp_path, monkeypatch):
    import app.db as db

    monkeypatch.setenv("DATABASE_URL", api_scratch_url)
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("VERIDICAL_FAKE_LLM", "1")
    get_settings.cache_clear()
    db._engine = None
    auth_service._rate_limiter = None
    import app.ratelimit as ratelimit

    ratelimit._limiters.clear()  # BUG-004: don't leak check-run counts across tests
    from app.main import app

    with TestClient(app) as c:
        yield c
    db._engine = None
    auth_service._rate_limiter = None


@pytest.fixture()
def logged_in(client, api_scratch_url, tmp_path):
    """Seeds an instructor + a REALLY ingested manuscript (V-029: the
    background check-run advance now always inspects the raw extraction
    store for citation integrity, so `ingest_status=done` must be backed
    by a real store the same way production guarantees — a manuscript row
    faked as "done" without one is a fixture bug, not a case the pipeline
    should silently tolerate) + an active rubric, logs in, and returns
    (client, manuscript_id, rubric_id)."""
    import asyncio

    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.config import get_settings as _get_settings
    from app.db import sqlalchemy_url
    from app.ingest.service import ingest_manuscript
    from app.models.instructor import Instructor
    from app.models.manuscript import Manuscript
    from app.models.rubric import Rubric
    from tests.test_ingest_pdf import PdfBuilder

    pdf_builder = PdfBuilder()
    pdf_builder.new_page().line("A STUDY OF THINGS", size=16, bold=True)
    pdf_builder.new_page().line("ABSTRACT", bold=True)
    pdf_builder.line("This is a test sentence used as evidence.")
    pdf_path = pdf_builder.save(tmp_path / "seed.pdf")

    async def seed():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            factory = async_sessionmaker(engine, expire_on_commit=False)
            async with factory() as session:
                await session.execute(
                    text(
                        "TRUNCATE check_run, criterion, rubric, manuscript, "
                        "instructor RESTART IDENTITY CASCADE"
                    )
                )
                instructor = Instructor(
                    email="prof@tip.edu.ph",
                    display_name="Prof",
                    password_hash=hash_password("s3cret!"),
                )
                session.add(instructor)
                await session.commit()
                manuscript = Manuscript(
                    instructor_id=instructor.id,
                    group_label="G-11",
                    file_ref=str(pdf_path),
                    original_filename="G-11-Thesis.pdf",
                )
                session.add(manuscript)
                await session.commit()
                await ingest_manuscript(session, manuscript, pdf_path, _get_settings())
                rubric = Rubric(
                    instructor_id=instructor.id,
                    title="Format",
                    source_file="r.pdf",
                    is_active=True,
                )
                session.add(rubric)
                await session.commit()
                return manuscript.id, rubric.id
        finally:
            await engine.dispose()

    manuscript_id, rubric_id = asyncio.run(seed())
    client.post("/auth/login", json={"email": "prof@tip.edu.ph", "password": "s3cret!"})
    return client, manuscript_id, rubric_id


def test_create_check_run_requires_auth(client):
    resp = client.post("/check-runs", json={"manuscript_id": 1, "rubric_id": 1})
    assert resp.status_code == 401


def test_create_get_and_list_check_run(logged_in):
    client, manuscript_id, rubric_id = logged_in
    created = client.post(
        "/check-runs", json={"manuscript_id": manuscript_id, "rubric_id": rubric_id}
    )
    assert created.status_code == 201
    body = created.json()
    assert body["status"] == "queued"
    assert body["queue_position"] is None  # BUG-352: creation order is not execution order.

    # Display-only fields for screen 4g — so an instructor never has to
    # hold a manuscript/rubric ID number in their head to tell two check
    # runs apart.
    assert body["manuscript_group_label"] == "G-11"
    # BUG-022 review (backend review): the 3-tuple/attribute plumbing for
    # this field is easy to get subtly wrong (e.g. swapped with
    # group_label) with zero existing test to catch it — assert it's the
    # ACTUAL filename, not a copy of the label.
    assert body["manuscript_original_filename"] == "G-11-Thesis.pdf"
    assert body["rubric_title"] == "Format"

    fetched = client.get(f"/check-runs/{body['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["manuscript_id"] == manuscript_id

    listed = client.get("/check-runs")
    assert listed.status_code == 200
    assert any(r["id"] == body["id"] for r in listed.json())


def test_cancel_queued_run_is_terminal_idempotent_and_audited(
    logged_in, monkeypatch, api_scratch_url
):
    import asyncio

    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    import app.pipeline.router as pipeline_router
    from app.db import sqlalchemy_url
    from app.models.audit import AuditLog

    def do_not_advance(*_args, **_kwargs):
        return None

    # Hold the newly-created run in the queued state so this test exercises
    # the immediate-cancel branch deterministically instead of racing the
    # background worker.
    monkeypatch.setattr(pipeline_router, "wake_pipeline", do_not_advance)

    client, manuscript_id, rubric_id = logged_in
    created = client.post(
        "/check-runs", json={"manuscript_id": manuscript_id, "rubric_id": rubric_id}
    )
    assert created.status_code == 201
    run_id = created.json()["id"]

    cancelled = client.post(f"/check-runs/{run_id}/cancel")
    assert cancelled.status_code == 200
    body = cancelled.json()
    assert body["status"] == "cancelled"
    assert body["cancel_requested_at"] is not None
    assert body["finished_at"] is not None
    assert body["queue_position"] is None
    assert body["stage_status"]["cancellation"]["stopped_before"] == "ingesting"

    repeated = client.post(f"/check-runs/{run_id}/cancel")
    assert repeated.status_code == 200
    assert repeated.json()["status"] == "cancelled"

    async def audit_types():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            factory = async_sessionmaker(engine, expire_on_commit=False)
            async with factory() as session:
                return list(
                    (
                        await session.scalars(
                            select(AuditLog.event_type)
                            .where(
                                AuditLog.check_run_id == run_id,
                                AuditLog.event_type.in_(
                                    (
                                        "check_run_cancel_requested",
                                        "check_run_cancelled",
                                    )
                                ),
                            )
                            .order_by(AuditLog.id)
                        )
                    ).all()
                )
        finally:
            await engine.dispose()

    assert asyncio.run(audit_types()) == [
        "check_run_cancel_requested",
        "check_run_cancelled",
    ]


def test_create_check_run_rejects_unconfirmed_rubric(logged_in):
    client, manuscript_id, _ = logged_in
    resp = client.post("/check-runs", json={"manuscript_id": manuscript_id, "rubric_id": 999999})
    assert resp.status_code == 404


def test_rerun_estimate_requires_auth(client):
    resp = client.get("/check-runs/rerun-estimate")
    assert resp.status_code == 401


def test_rerun_estimate_route_is_not_swallowed_by_the_int_path_param(logged_in):
    """V-041: `/check-runs/rerun-estimate` must be registered BEFORE
    `/check-runs/{check_run_id}` -- a literal path segment always has to
    win over a dynamic one, never the reverse (a real, easy-to-get-wrong
    FastAPI route-ordering trap)."""
    client, manuscript_id, rubric_id = logged_in
    resp = client.get(
        f"/check-runs/rerun-estimate?rubric_id={rubric_id}&manuscript_id={manuscript_id}"
    )
    assert resp.status_code == 200
    body = resp.json()
    # A manuscript with no prior DONE run has nothing to estimate from.
    # (V-099 added per-item fields; the two this test is about are unchanged.)
    assert [(item["manuscript_id"], item["estimated_calls"]) for item in body["items"]] == [
        (manuscript_id, None)
    ]
    assert body["total_estimated_calls"] == 0
    assert body["manuscripts_with_no_estimate"] == 1


def test_rerun_estimate_requires_a_rubric_id(logged_in):
    client, manuscript_id, _ = logged_in
    resp = client.get(f"/check-runs/rerun-estimate?manuscript_id={manuscript_id}")
    assert resp.status_code == 422
