"""V-021 HTTP surface smoke test: GET /stats + the paginated GET
/manuscripts, auth-gated, same convention as the other router smoke tests.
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

SCRATCH_DB = "veridical_dashboardapitest"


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
    from app.main import app

    with TestClient(app) as c:
        yield c
    db._engine = None
    auth_service._rate_limiter = None


@pytest.fixture()
def logged_in(client, api_scratch_url):
    import asyncio

    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.models.instructor import Instructor

    async def seed():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            factory = async_sessionmaker(engine, expire_on_commit=False)
            async with factory() as session:
                await session.execute(
                    text("TRUNCATE manuscript, instructor RESTART IDENTITY CASCADE")
                )
                session.add(
                    Instructor(
                        email="prof@tip.edu.ph",
                        display_name="Prof",
                        password_hash=hash_password("s3cret!"),
                    )
                )
                await session.commit()
        finally:
            await engine.dispose()

    asyncio.run(seed())
    client.post("/auth/login", json={"email": "prof@tip.edu.ph", "password": "s3cret!"})
    return client


def test_stats_requires_auth(client):
    assert client.get("/stats").status_code == 401


def test_stats_returns_honest_zeros_for_a_fresh_instructor(logged_in):
    resp = logged_in.get("/stats")
    assert resp.status_code == 200
    body = resp.json()
    assert body["manuscripts_checked"] == 0
    assert body["escalation_rate"] is None
    assert body["system_underperforming"] is False
    assert body["not_checked_count"] == 0
    assert body["complete_queue_count"] == 0


def test_manuscripts_list_is_paginated(logged_in):
    resp = logged_in.get("/manuscripts?page=1&page_size=5")
    assert resp.status_code == 200
    body = resp.json()
    assert body["page"] == 1
    assert body["page_size"] == 5
    assert body["items"] == []
    assert body["total"] == 0


def test_manuscripts_list_preserves_existing_page_size_200_contract(logged_in):
    """V-071 critic regression: New Check already requests 200 rows."""
    accepted = logged_in.get("/manuscripts?page=1&page_size=200")
    assert accepted.status_code == 200
    assert accepted.json()["page_size"] == 200
    assert logged_in.get("/manuscripts?page_size=201").status_code == 422


def test_originality_overview_requires_auth(client):
    assert client.get("/stats/originality").status_code == 401


def _keys(value) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {key for item in value.values() for key in _keys(item)}
    if isinstance(value, list):
        return {key for item in value for key in _keys(item)}
    return set()


def test_originality_overview_is_zeros_and_bands_for_a_fresh_instructor(logged_in):
    resp = logged_in.get("/stats/originality")
    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {
        "summary",
        "not_included",
        "distribution",
        "by_program",
        "top_matched_records",
        "manuscripts",
    }
    assert body["summary"]["manuscripts_checked"] == 0
    assert body["summary"]["nothing_to_compare"] == {"total": 0, "reasons": []}
    assert body["summary"]["findings"] == {"total": 0, "open": 0, "confirmed": 0, "set_aside": 0}
    assert body["not_included"] == {"total": 0, "reasons": []}
    assert [band["band"] for band in body["distribution"]] == [
        "none",
        "low",
        "medium",
        "high",
        "not_compared",
    ]
    assert [band["label"] for band in body["distribution"]] == [
        "None",
        "Low",
        "Medium",
        "High",
        "Not compared",
    ]
    settings = get_settings()
    assert body["distribution"][3]["min_passages"] == (
        settings.originality_overview_high_min_passages
    )
    assert body["manuscripts"] == {
        "items": [],
        "total": 0,
        "page": 1,
        "page_size": settings.originality_overview_default_page_size,
    }
    # Overlap is reported as bands and counts, never as a share or a score.
    assert not [
        key
        for key in _keys(body)
        if any(word in key for word in ("percent", "similarity", "score", "ratio", "share"))
    ]


def test_originality_overview_validates_paging_and_filters(logged_in):
    max_size = get_settings().originality_overview_max_page_size
    accepted = logged_in.get(f"/stats/originality?page=2&page_size={max_size}&band=high")
    assert accepted.status_code == 200
    assert accepted.json()["manuscripts"]["page"] == 2
    assert logged_in.get(f"/stats/originality?page_size={max_size + 1}").status_code == 422
    assert logged_in.get("/stats/originality?page=0").status_code == 422
    assert logged_in.get("/stats/originality?band=severe").status_code == 422
    assert logged_in.get("/stats/originality?sort=by_percentage").status_code == 422
    unset = logged_in.get("/stats/originality?program=__unset__&sort=group_asc")
    assert unset.status_code == 200
