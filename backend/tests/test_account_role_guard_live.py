"""V-100: a panelist's session is refused on every instructor route. The
routes are read from the app itself, so a route added later is covered
without being listed here. Needs a live Postgres for the sweep.
"""

import asyncio
import os
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from app.auth.dependencies import (
    get_current_account,
    get_current_instructor,
    get_current_panelist,
)
from app.config import get_settings
from app.errors import ForbiddenError
from app.main import app as veridical_app
from app.models.enums import AccountRole
from app.models.instructor import Instructor

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)

# The process id keeps two test runs on one Postgres server from sharing,
# and emptying, each other's scratch database.
SCRATCH_DB = f"veridical_v100_roleguardtest_{os.getpid()}"


# ---- routes, read from the app itself --------------------------------------


def _api_routes(routes):
    """Every API route, including those inside included routers."""
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
        else:
            nested = getattr(route, "original_router", None)
            if nested is not None:
                yield from _api_routes(nested.routes)


def _depends_on(dependant, guard) -> bool:
    return dependant.call is guard or any(
        _depends_on(child, guard) for child in dependant.dependencies
    )


def _operations(guard, *, wanted: bool):
    found = []
    for route in _api_routes(veridical_app.routes):
        if _depends_on(route.dependant, guard) is wanted:
            found.extend((method, route.path) for method in sorted(route.methods))
    return sorted(set(found))


INSTRUCTOR_ONLY = _operations(get_current_instructor, wanted=True)

# Routes a panelist session is allowed to reach. Anything new that is not
# instructor-only has to be added here on purpose.
OPEN_TO_ANY_ACCOUNT = {("GET", "/auth/me"), ("POST", "/auth/password")}
PANELIST_ONLY = {
    ("GET", "/panel/check-runs/{check_run_id}/comments"),
    ("POST", "/panel/check-runs/{check_run_id}/comments"),
    ("PATCH", "/panel/check-runs/{check_run_id}/comments/{comment_id}"),
    ("DELETE", "/panel/check-runs/{check_run_id}/comments/{comment_id}"),
    ("GET", "/panel/home"),
    ("GET", "/panel/check-runs/{check_run_id}/sheet"),
    ("PUT", "/panel/check-runs/{check_run_id}/sheet/entries/{criterion_id}"),
    ("POST", "/panel/check-runs/{check_run_id}/sheet/accept-all"),
    ("POST", "/panel/check-runs/{check_run_id}/sheet/submit"),
    ("GET", "/panel/check-runs/{check_run_id}/report"),
    ("GET", "/panel/check-runs/{check_run_id}/evidence"),
    ("GET", "/panel/check-runs/{check_run_id}/evidence/{reference_id}/page"),
    ("GET", "/panel/check-runs/{check_run_id}/document"),
    ("GET", "/panel/check-runs/{check_run_id}/document/file"),
    ("GET", "/panel/check-runs/{check_run_id}/document/paragraphs"),
    ("GET", "/panel/check-runs/{check_run_id}/document/images/{image_index}"),
    ("POST", "/panel/check-runs/{check_run_id}/findings/{flag_id}/annotate"),
    ("POST", "/panel/check-runs/{check_run_id}/findings/{flag_id}/override"),
    ("POST", "/panel/check-runs/{check_run_id}/findings/{flag_id}/restore"),
    ("POST", "/panel/check-runs/{check_run_id}/findings/{flag_id}/confirm-finding"),
    ("POST", "/panel/check-runs/{check_run_id}/findings/{flag_id}/confirm-source"),
    ("POST", "/panel/check-runs/{check_run_id}/findings/{flag_id}/correct-values"),
    ("GET", "/panel/check-runs/{check_run_id}/findings/{flag_id}/history"),
    ("POST", "/panel/check-runs/{check_run_id}/findings/bulk-resolve"),
    ("POST", "/panel/check-runs/{check_run_id}/decision"),
    ("POST", "/panel/check-runs/{check_run_id}/reopen"),
    ("GET", "/panel/check-runs/{check_run_id}/panel"),
}
NO_SESSION_NEEDED = {
    ("GET", "/health"),
    ("POST", "/auth/login"),
    ("POST", "/auth/logout"),
    ("GET", "/auth/session"),
    ("GET", "/auth/invite/{token}"),
    ("POST", "/auth/invite/{token}"),
    ("GET", "/shared/{token}/report"),
    ("GET", "/shared/{token}/evidence"),
    ("GET", "/shared/{token}/evidence/{reference_id}/page"),
}


def test_the_route_walk_found_the_instructor_routes():
    # Guards the sweep below against passing because it walked nothing.
    assert len(INSTRUCTOR_ONLY) > 80
    assert ("GET", "/panelists") in INSTRUCTOR_ONLY
    assert ("POST", "/panelists/{panelist_id}/deactivate") in INSTRUCTOR_ONLY
    assert ("PUT", "/groups/{group_id}/panel") in INSTRUCTOR_ONLY
    assert ("GET", "/check-runs/{check_run_id}/panel") in INSTRUCTOR_ONLY
    assert ("POST", "/check-runs/{check_run_id}/panel/sheets/{sheet_id}/reopen") in INSTRUCTOR_ONLY


def test_every_route_outside_the_instructor_guard_is_listed_on_purpose():
    not_instructor_only = set(_operations(get_current_instructor, wanted=False))
    assert not_instructor_only == OPEN_TO_ANY_ACCOUNT | NO_SESSION_NEEDED | PANELIST_ONLY
    assert set(_operations(get_current_panelist, wanted=True)) == PANELIST_ONLY
    any_account = (
        set(_operations(get_current_account, wanted=True)) - set(INSTRUCTOR_ONLY) - PANELIST_ONLY
    )
    assert any_account == OPEN_TO_ANY_ACCOUNT


# ---- database ---------------------------------------------------------------


@pytest.fixture(scope="module")
def scratch_url():
    from alembic import command
    from tests.test_schema import _admin_execute, _alembic_config, _swap_db

    base = os.environ["DATABASE_URL"]
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}"'))
    asyncio.run(_admin_execute(base, f'CREATE DATABASE "{SCRATCH_DB}"'))
    url = _swap_db(base, SCRATCH_DB)
    command.upgrade(_alembic_config(url), "head")
    yield url
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}" WITH (FORCE)'))


def _run_sql(url: str, sql: str, *args):
    import asyncpg

    async def go():
        conn = await asyncpg.connect(url)
        try:
            return await conn.fetch(sql, *args)
        finally:
            await conn.close()

    return asyncio.run(go())


def _cookie(token: str) -> dict[str, str]:
    return {"Cookie": f"{get_settings().session_cookie_name}={token}"}


# ---- a panelist is refused on every instructor route ------------------------


@pytest.fixture(scope="module")
def panelist_session(scratch_url):
    """One signed-in panelist for the whole sweep, written straight to the
    database so the sweep does not depend on the invite flow."""
    get_settings.cache_clear()
    owner = _run_sql(
        scratch_url,
        "INSERT INTO instructor (email, display_name, password_hash)"
        " VALUES ('owner@tip.edu.ph', 'Owner', 'x') RETURNING id",
    )[0]["id"]
    panelist = _run_sql(
        scratch_url,
        "INSERT INTO instructor (email, display_name, password_hash, role,"
        " created_by_instructor_id) VALUES ('sweep@tip.edu.ph', 'Sweep', 'x', 'panelist', $1)"
        " RETURNING id",
        owner,
    )[0]["id"]
    token = "sweep-panelist-session"
    _run_sql(
        scratch_url,
        "INSERT INTO session (token, instructor_id, expires_at) VALUES ($1, $2, $3)",
        token,
        panelist,
        datetime.now(UTC) + timedelta(hours=1),
    )
    return token


@pytest.fixture(scope="module")
def sweep_client(scratch_url, panelist_session):
    import app.db as db

    saved = os.environ.get("DATABASE_URL")
    os.environ["DATABASE_URL"] = scratch_url
    get_settings.cache_clear()
    db._engine = None
    with TestClient(veridical_app, raise_server_exceptions=False) as c:
        yield c
    db._engine = None
    os.environ["DATABASE_URL"] = saved
    get_settings.cache_clear()


def _concrete(path: str) -> str:
    """The route with each `{name}` filled by an id-shaped value."""
    out = []
    for part in path.split("/"):
        out.append("1" if part.startswith("{") else part)
    return "/".join(out)


@live
@pytest.mark.parametrize(("method", "path"), INSTRUCTOR_ONLY)
def test_panelist_session_is_refused_on_every_instructor_route(
    sweep_client, panelist_session, scratch_url, monkeypatch, method, path
):
    # The settings cache is cleared around every test, so point each one at
    # the scratch database again.
    monkeypatch.setenv("DATABASE_URL", scratch_url)
    get_settings.cache_clear()

    response = sweep_client.request(method, _concrete(path), headers=_cookie(panelist_session))

    assert response.status_code == 403, f"{method} {path}: {response.status_code} {response.text}"
    assert response.json()["error"]["code"] == "forbidden"


@live
def test_panelist_session_still_reads_its_own_identity(
    sweep_client, panelist_session, scratch_url, monkeypatch
):
    monkeypatch.setenv("DATABASE_URL", scratch_url)
    get_settings.cache_clear()

    me = sweep_client.get("/auth/me", headers=_cookie(panelist_session))
    status = sweep_client.get("/auth/session", headers=_cookie(panelist_session))

    assert me.status_code == 200
    assert me.json()["role"] == "panelist"
    assert status.json()["instructor"]["role"] == "panelist"


@pytest.mark.parametrize(
    ("role", "guard", "allowed"),
    [
        ("instructor", get_current_instructor, True),
        ("panelist", get_current_instructor, False),
        ("panelist", get_current_panelist, True),
        ("instructor", get_current_panelist, False),
    ],
)
def test_each_role_guard_admits_only_its_own_role(role, guard, allowed):
    account = Instructor(email="someone@tip.edu.ph", display_name="Someone", role=AccountRole(role))

    if allowed:
        assert asyncio.run(guard(account)) is account
    else:
        with pytest.raises(ForbiddenError):
            asyncio.run(guard(account))
