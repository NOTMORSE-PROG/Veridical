"""V-100: panelist accounts, roles and one-time invite links, through the
HTTP surface. Needs a live Postgres (same convention as test_auth_router.py).
"""

import asyncio
import hashlib
import logging
import os
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

import app.auth.service as auth_service
import app.panel.invites as invites
from app.auth.security import hash_password
from app.config import get_settings
from app.main import app as veridical_app

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)

# The process id keeps two test runs on one Postgres server from sharing,
# and emptying, each other's scratch database.
SCRATCH_DB = f"veridical_v100_paneltest_{os.getpid()}"
INVITE_INVALID = {
    "error": {
        "code": "invite_invalid",
        "message": "This link is no longer valid. Ask your instructor for a new one.",
    }
}
INSTRUCTOR_A = ("prof.a@tip.edu.ph", "instructor-a-pass")
INSTRUCTOR_B = ("prof.b@tip.edu.ph", "instructor-b-pass")
PANELIST_PASSWORD = "panelist-first-pass"


# ---- database and client fixtures ------------------------------------------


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
    """Run one statement on its own connection (the app's engine belongs to
    the test client's event loop and must not be shared with this one)."""
    import asyncpg

    async def go():
        conn = await asyncpg.connect(url)
        try:
            return await conn.fetch(sql, *args)
        finally:
            await conn.close()

    return asyncio.run(go())


def _reset_limiters():
    auth_service._rate_limiter = None
    auth_service._password_change_limiter = None
    invites._invite_limiter = None


@pytest.fixture()
def client(scratch_url, tmp_path, monkeypatch):
    import app.db as db

    monkeypatch.setenv("DATABASE_URL", scratch_url)
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("VERIDICAL_FAKE_LLM", "1")
    monkeypatch.setenv("FRONTEND_BASE_URL", "https://veridical.test")
    get_settings.cache_clear()
    db._engine = None
    _reset_limiters()
    _run_sql(scratch_url, "TRUNCATE account_invite, session, instructor RESTART IDENTITY CASCADE")
    for email, password in (INSTRUCTOR_A, INSTRUCTOR_B):
        _run_sql(
            scratch_url,
            "INSERT INTO instructor (email, display_name, password_hash) VALUES ($1, $2, $3)",
            email,
            email.split("@")[0],
            hash_password(password),
        )
    with TestClient(veridical_app) as c:
        yield c
    db._engine = None
    _reset_limiters()


def _cookie(token: str) -> dict[str, str]:
    return {"Cookie": f"{get_settings().session_cookie_name}={token}"}


def _session_token(client, response) -> str:
    """The session the response just set, taken out of the client's jar so
    each later request states whose session it is using."""
    token = response.cookies[get_settings().session_cookie_name]
    client.cookies.clear()
    return token


def _sign_in(client, email: str, password: str) -> dict[str, str]:
    response = client.post("/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    return _cookie(_session_token(client, response))


def _token_of(invite_url: str) -> str:
    assert invite_url.startswith("https://veridical.test/invite/")
    return invite_url.rsplit("/", 1)[-1]


def _create_panelist(client, instructor, email="panelist@tip.edu.ph", name="Dr. Reyes"):
    response = client.post(
        "/panelists", json={"display_name": name, "email": email}, headers=instructor
    )
    assert response.status_code == 201, response.text
    return response.json()


def _accept(client, token: str, password: str = PANELIST_PASSWORD) -> dict[str, str]:
    response = client.post(f"/auth/invite/{token}", json={"password": password})
    assert response.status_code == 200, response.text
    return _cookie(_session_token(client, response))


@pytest.fixture()
def instructor_a(client):
    return _sign_in(client, *INSTRUCTOR_A)


@pytest.fixture()
def instructor_b(client):
    return _sign_in(client, *INSTRUCTOR_B)


# ---- invite flow ------------------------------------------------------------


@live
def test_existing_accounts_are_instructors(client, instructor_a):
    me = client.get("/auth/me", headers=instructor_a)
    assert me.json()["role"] == "instructor"
    login = client.post("/auth/login", json={"email": INSTRUCTOR_A[0], "password": INSTRUCTOR_A[1]})
    assert login.json()["role"] == "instructor"


@live
def test_invite_happy_path_ends_signed_in_as_a_panelist(client, instructor_a, scratch_url):
    created = _create_panelist(client, instructor_a)
    token = _token_of(created["invite_url"])
    assert created["panelist"]["invite_state"] == "pending"
    assert created["panelist"]["has_password"] is False
    assert created["invite_expires_at"] == created["panelist"]["invite_expires_at"]

    preview = client.get(f"/auth/invite/{token}")
    assert preview.status_code == 200
    assert preview.headers["cache-control"] == "no-store"
    assert preview.json() == {
        "display_name": "Dr. Reyes",
        "email": "panelist@tip.edu.ph",
        "expires_at": created["invite_expires_at"],
    }

    accepted = client.post(f"/auth/invite/{token}", json={"password": PANELIST_PASSWORD})
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["role"] == "panelist"
    assert accepted.json()["email"] == "panelist@tip.edu.ph"
    panelist = _cookie(_session_token(client, accepted))

    assert client.get("/auth/me", headers=panelist).json()["role"] == "panelist"
    assert client.get("/panelists", headers=panelist).status_code == 403
    # Later sign-ins use the normal page.
    assert client.post("/auth/logout", headers=panelist).status_code == 200
    client.cookies.clear()
    again = client.post(
        "/auth/login", json={"email": "panelist@tip.edu.ph", "password": PANELIST_PASSWORD}
    )
    assert again.status_code == 200
    assert again.json()["role"] == "panelist"
    client.cookies.clear()

    listed = client.get("/panelists", headers=instructor_a).json()
    assert listed["total"] == 1
    assert listed["items"][0]["invite_state"] == "accepted"
    assert listed["items"][0]["has_password"] is True
    assert "invite_url" not in listed["items"][0]

    # Only the hash of the token is stored.
    stored = _run_sql(scratch_url, "SELECT token_hash FROM account_invite")
    assert [row["token_hash"] for row in stored] == [hashlib.sha256(token.encode()).hexdigest()]


@live
def test_invite_expiry_comes_from_config(client, instructor_a, monkeypatch):
    monkeypatch.setenv("ACCOUNT_INVITE_TTL_HOURS", "5")
    get_settings.cache_clear()

    created = _create_panelist(client, instructor_a)

    expires = datetime.fromisoformat(created["invite_expires_at"])
    remaining = expires - datetime.now(UTC)
    assert timedelta(hours=4, minutes=55) < remaining <= timedelta(hours=5)


@live
def test_account_without_a_password_cannot_sign_in(client, instructor_a):
    _create_panelist(client, instructor_a)

    no_password = client.post(
        "/auth/login", json={"email": "panelist@tip.edu.ph", "password": "anything-at-all"}
    )
    wrong_password = client.post(
        "/auth/login", json={"email": INSTRUCTOR_A[0], "password": "not-the-password"}
    )

    assert no_password.status_code == wrong_password.status_code == 401
    assert no_password.json() == wrong_password.json()


@live
def test_short_password_is_refused_and_leaves_the_link_usable(client, instructor_a):
    token = _token_of(_create_panelist(client, instructor_a)["invite_url"])

    assert client.post(f"/auth/invite/{token}", json={"password": "short"}).status_code == 422
    assert client.get(f"/auth/invite/{token}").status_code == 200


def _dead_links(client, instructor, scratch_url) -> dict[str, str]:
    """One link in each state that must no longer work."""
    used = _create_panelist(client, instructor, "used@tip.edu.ph")
    _accept(client, _token_of(used["invite_url"]))

    expired = _create_panelist(client, instructor, "expired@tip.edu.ph")
    _run_sql(
        scratch_url,
        "UPDATE account_invite SET expires_at = $1 WHERE account_id = $2",
        datetime.now(UTC) - timedelta(seconds=1),
        expired["panelist"]["id"],
    )

    revoked = _create_panelist(client, instructor, "revoked@tip.edu.ph")
    withdrawn = client.delete(f"/panelists/{revoked['panelist']['id']}/invite", headers=instructor)
    assert withdrawn.status_code == 200
    assert withdrawn.json()["invite_state"] == "revoked"

    replaced = _create_panelist(client, instructor, "replaced@tip.edu.ph")
    reissued = client.post(f"/panelists/{replaced['panelist']['id']}/invite", headers=instructor)
    assert reissued.status_code == 200

    switched_off = _create_panelist(client, instructor, "off@tip.edu.ph")
    off = client.post(f"/panelists/{switched_off['panelist']['id']}/deactivate", headers=instructor)
    assert off.status_code == 200

    return {
        "unknown": "no-such-token",
        "used": _token_of(used["invite_url"]),
        "expired": _token_of(expired["invite_url"]),
        "revoked": _token_of(revoked["invite_url"]),
        "replaced by a newer link": _token_of(replaced["invite_url"]),
        "account deactivated": _token_of(switched_off["invite_url"]),
    }


@live
def test_dead_links_all_give_the_same_answer(client, instructor_a, scratch_url, monkeypatch):
    # Twelve refusals follow; keep the attempt limit out of this comparison.
    monkeypatch.setenv("INVITE_RATE_LIMIT_MAX_ATTEMPTS", "100")
    get_settings.cache_clear()
    invites._invite_limiter = None
    links = _dead_links(client, instructor_a, scratch_url)

    for state, token in links.items():
        opened = client.get(f"/auth/invite/{token}")
        accepted = client.post(f"/auth/invite/{token}", json={"password": PANELIST_PASSWORD})
        for response in (opened, accepted):
            assert response.status_code == 410, state
            assert response.json() == INVITE_INVALID, state
            assert response.headers["cache-control"] == "no-store", state
            assert get_settings().session_cookie_name not in response.cookies, state

    listed = client.get("/panelists", headers=instructor_a).json()["items"]
    states = {item["email"]: item["invite_state"] for item in listed}
    assert states == {
        "used@tip.edu.ph": "accepted",
        "expired@tip.edu.ph": "expired",
        "revoked@tip.edu.ph": "revoked",
        "replaced@tip.edu.ph": "pending",
        "off@tip.edu.ph": "revoked",
    }


@live
def test_reissue_kills_the_old_link_and_resets_the_password(client, instructor_a):
    created = _create_panelist(client, instructor_a)
    panelist_id = created["panelist"]["id"]
    first_session = _accept(client, _token_of(created["invite_url"]), "the-first-password")

    reissued = client.post(f"/panelists/{panelist_id}/invite", headers=instructor_a)
    assert reissued.status_code == 200
    assert reissued.headers["cache-control"] == "no-store"
    new_token = _token_of(reissued.json()["invite_url"])
    assert reissued.json()["panelist"]["invite_state"] == "pending"
    # Until the new link is used the panelist keeps working as before.
    assert client.get("/auth/me", headers=first_session).status_code == 200

    _accept(client, new_token, "the-second-password")

    assert client.get("/auth/me", headers=first_session).status_code == 401
    email = "panelist@tip.edu.ph"
    old = client.post("/auth/login", json={"email": email, "password": "the-first-password"})
    new = client.post("/auth/login", json={"email": email, "password": "the-second-password"})
    assert old.status_code == 401
    assert new.status_code == 200


@live
def test_double_accept_race_leaves_one_winner(client, instructor_a, scratch_url):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.errors import InviteInvalidError

    # The audit trail cannot be emptied between tests, so read from here on.
    audit_mark = _run_sql(scratch_url, "SELECT coalesce(max(id), 0) AS id FROM audit_log")[0]["id"]
    created = _create_panelist(client, instructor_a)
    token = _token_of(created["invite_url"])
    settings = get_settings()
    attempts = 8

    async def race():
        engine = create_async_engine(sqlalchemy_url(scratch_url), pool_size=attempts)
        factory = async_sessionmaker(engine, expire_on_commit=False)

        async def one(n: int):
            async with factory() as session:
                try:
                    await invites.accept_invite(
                        session, token, f"racer-password-{n}", settings, f"client-{n}"
                    )
                    return "accepted"
                except InviteInvalidError:
                    return "refused"

        try:
            return await asyncio.gather(*(one(n) for n in range(attempts)))
        finally:
            await engine.dispose()

    outcomes = asyncio.run(race())

    assert outcomes.count("accepted") == 1
    assert outcomes.count("refused") == attempts - 1
    # The one new session, and the one changed password, belong to the
    # panelist the link was made for and to nobody else.
    panelist_id = created["panelist"]["id"]
    signed_in = _run_sql(scratch_url, "SELECT instructor_id FROM session ORDER BY created_at")
    assert [row["instructor_id"] for row in signed_in][-1] == panelist_id
    assert [row["instructor_id"] for row in signed_in].count(panelist_id) == 1
    audited = _run_sql(
        scratch_url,
        "SELECT payload::text AS payload FROM audit_log"
        " WHERE event_type = 'panelist_invite_accepted' AND id > $1",
        audit_mark,
    )
    assert len(audited) == 1
    assert f'"panelist_id": {panelist_id}' in audited[0]["payload"]
    for email, password in (INSTRUCTOR_A, INSTRUCTOR_B):
        kept = client.post("/auth/login", json={"email": email, "password": password})
        assert kept.status_code == 200, email


@live
def test_accepting_while_signed_in_as_someone_else_ends_that_session(client, instructor_a):
    token = _token_of(_create_panelist(client, instructor_a)["invite_url"])

    accepted = client.post(
        f"/auth/invite/{token}", json={"password": PANELIST_PASSWORD}, headers=instructor_a
    )

    assert accepted.status_code == 200
    assert accepted.json()["role"] == "panelist"
    client.cookies.clear()
    assert client.get("/auth/me", headers=instructor_a).status_code == 401


# ---- deactivation -----------------------------------------------------------


@live
def test_deactivated_account_loses_access_until_reactivated(client, instructor_a):
    created = _create_panelist(client, instructor_a)
    panelist_id = created["panelist"]["id"]
    panelist = _accept(client, _token_of(created["invite_url"]))
    credentials = {"email": "panelist@tip.edu.ph", "password": PANELIST_PASSWORD}

    off = client.post(f"/panelists/{panelist_id}/deactivate", headers=instructor_a)
    assert off.status_code == 200
    assert off.json()["deactivated_at"] is not None

    assert client.get("/auth/me", headers=panelist).status_code == 401
    assert client.get("/auth/session", headers=panelist).json() == {"instructor": None}
    refused = client.post("/auth/login", json=credentials)
    assert refused.status_code == 401
    assert refused.json()["error"]["message"] == "Incorrect email or password."
    no_link = client.post(f"/panelists/{panelist_id}/invite", headers=instructor_a)
    assert no_link.status_code == 409
    assert no_link.json()["error"]["code"] == "conflict"

    on = client.post(f"/panelists/{panelist_id}/reactivate", headers=instructor_a)
    assert on.status_code == 200
    assert on.json()["deactivated_at"] is None
    # The old session was ended, not paused.
    assert client.get("/auth/me", headers=panelist).status_code == 401
    assert client.post("/auth/login", json=credentials).status_code == 200


@live
def test_session_of_a_deactivated_account_stops_even_if_its_row_survives(
    client, instructor_a, scratch_url
):
    created = _create_panelist(client, instructor_a)
    panelist = _accept(client, _token_of(created["invite_url"]))

    # Switched off behind the service's back, so the session row is still there.
    _run_sql(
        scratch_url,
        "UPDATE instructor SET deactivated_at = now() WHERE id = $1",
        created["panelist"]["id"],
    )

    assert client.get("/auth/me", headers=panelist).status_code == 401


# ---- ownership --------------------------------------------------------------


@live
def test_an_instructor_cannot_see_or_manage_another_instructors_panelists(
    client, instructor_a, instructor_b
):
    created = _create_panelist(client, instructor_a)
    panelist_id = created["panelist"]["id"]
    token = _token_of(created["invite_url"])

    assert client.get("/panelists", headers=instructor_b).json()["items"] == []
    for method, action in (
        ("POST", "invite"),
        ("DELETE", "invite"),
        ("POST", "deactivate"),
        ("POST", "reactivate"),
    ):
        response = client.request(
            method, f"/panelists/{panelist_id}/{action}", headers=instructor_b
        )
        assert response.status_code == 404, action
        assert response.json()["error"]["code"] == "not_found", action

    # Nothing the other instructor tried took effect.
    assert client.get(f"/auth/invite/{token}").status_code == 200
    mine = client.get("/panelists", headers=instructor_a).json()["items"]
    assert [item["invite_state"] for item in mine] == ["pending"]


@live
def test_an_instructor_account_cannot_be_managed_as_a_panelist(client, instructor_a, scratch_url):
    other = _run_sql(scratch_url, "SELECT id FROM instructor WHERE email = $1", INSTRUCTOR_B[0])

    response = client.post(f"/panelists/{other[0]['id']}/deactivate", headers=instructor_a)

    assert response.status_code == 404
    assert (
        client.post(
            "/auth/login", json={"email": INSTRUCTOR_B[0], "password": INSTRUCTOR_B[1]}
        ).status_code
        == 200
    )


@live
def test_panelist_routes_need_a_session(client):
    assert client.get("/panelists").status_code == 401
    created = client.post("/panelists", json={"display_name": "X", "email": "x@tip.edu.ph"})
    assert created.status_code == 401


# ---- input ------------------------------------------------------------------


@live
def test_email_must_be_unique_across_all_accounts(client, instructor_a, instructor_b):
    _create_panelist(client, instructor_a, "taken@tip.edu.ph")

    for headers, email in (
        (instructor_a, INSTRUCTOR_B[0]),
        (instructor_a, "taken@tip.edu.ph"),
        (instructor_b, "  Taken@TIP.edu.ph "),
    ):
        response = client.post(
            "/panelists", json={"display_name": "Someone", "email": email}, headers=headers
        )
        assert response.status_code == 409, email
        assert response.json()["error"]["code"] == "email_in_use", email

    assert client.get("/panelists", headers=instructor_a).json()["total"] == 1
    assert client.get("/panelists", headers=instructor_b).json()["total"] == 0


@live
@pytest.mark.parametrize(
    "body",
    [
        {"display_name": "Dr. Reyes", "email": "not-an-address"},
        {"display_name": "Dr. Reyes", "email": "two@@tip.edu.ph"},
        {"display_name": "   ", "email": "blank.name@tip.edu.ph"},
        {"display_name": "n" * 201, "email": "long.name@tip.edu.ph"},
        {"email": "missing.name@tip.edu.ph"},
    ],
)
def test_malformed_panelist_details_are_refused(client, instructor_a, body):
    response = client.post("/panelists", json=body, headers=instructor_a)

    assert response.status_code == 422
    assert client.get("/panelists", headers=instructor_a).json()["total"] == 0


@live
def test_panelist_list_is_paginated(client, instructor_a):
    for n in range(3):
        _create_panelist(client, instructor_a, f"p{n}@tip.edu.ph", f"Panelist {n}")

    first = client.get("/panelists", params={"page_size": 2}, headers=instructor_a).json()
    second = client.get("/panelists", params={"page_size": 2, "page": 2}, headers=instructor_a)

    assert (first["total"], first["page"], first["page_size"]) == (3, 1, 2)
    assert [item["display_name"] for item in first["items"]] == ["Panelist 0", "Panelist 1"]
    assert [item["display_name"] for item in second.json()["items"]] == ["Panelist 2"]


# ---- rate limit -------------------------------------------------------------


@live
def test_repeated_bad_links_are_rate_limited_on_both_invite_routes(client, monkeypatch):
    monkeypatch.setenv("INVITE_RATE_LIMIT_MAX_ATTEMPTS", "3")
    get_settings.cache_clear()
    invites._invite_limiter = None

    assert client.get("/auth/invite/wrong-1").status_code == 410
    wrong = client.post("/auth/invite/wrong-2", json={"password": PANELIST_PASSWORD})
    assert wrong.status_code == 410
    assert client.get("/auth/invite/wrong-3").status_code == 410

    blocked_open = client.get("/auth/invite/wrong-4")
    blocked_set = client.post("/auth/invite/wrong-5", json={"password": PANELIST_PASSWORD})
    for response in (blocked_open, blocked_set):
        assert response.status_code == 429
        assert response.json()["error"]["code"] == "rate_limited"


@live
def test_a_working_link_still_opens_and_accepts_after_others_hit_the_limit(
    client, instructor_a, monkeypatch
):
    # Everyone behind one proxy shares a client address, so other people's
    # bad guesses must never be able to shut an invited panelist out.
    monkeypatch.setenv("INVITE_RATE_LIMIT_MAX_ATTEMPTS", "3")
    get_settings.cache_clear()
    invites._invite_limiter = None
    good = _token_of(_create_panelist(client, instructor_a)["invite_url"])
    for n in range(6):
        client.get(f"/auth/invite/junk-{n}")
    assert client.get("/auth/invite/junk-again").status_code == 429

    opened = client.get(f"/auth/invite/{good}")
    accepted = client.post(f"/auth/invite/{good}", json={"password": PANELIST_PASSWORD})

    assert opened.status_code == 200
    assert accepted.status_code == 200
    assert accepted.json()["role"] == "panelist"
    # The limit is still in force for links that do not work.
    client.cookies.clear()
    assert client.get("/auth/invite/junk-after").status_code == 429


@live
def test_a_link_that_does_not_work_never_runs_the_password_hash(client, monkeypatch):
    hashed = []
    monkeypatch.setattr(invites, "hash_password", lambda password: hashed.append(password))

    response = client.post("/auth/invite/no-such-token", json={"password": PANELIST_PASSWORD})

    assert response.status_code == 410
    assert hashed == []


@live
def test_working_links_do_not_count_toward_the_limit(client, instructor_a, monkeypatch):
    monkeypatch.setenv("INVITE_RATE_LIMIT_MAX_ATTEMPTS", "2")
    get_settings.cache_clear()
    invites._invite_limiter = None
    good = _token_of(_create_panelist(client, instructor_a)["invite_url"])

    for _ in range(5):
        assert client.get(f"/auth/invite/{good}").status_code == 200


# ---- the token stays out of logs and the audit trail ------------------------


@live
def test_raw_token_is_absent_from_audit_payloads_and_logs(
    client, instructor_a, scratch_url, caplog
):
    caplog.set_level(logging.DEBUG)
    before = _run_sql(scratch_url, "SELECT coalesce(max(id), 0) AS id FROM audit_log")[0]["id"]

    created = _create_panelist(client, instructor_a)
    panelist_id = created["panelist"]["id"]
    first = _token_of(created["invite_url"])
    client.get(f"/auth/invite/{first}")
    client.delete(f"/panelists/{panelist_id}/invite", headers=instructor_a)
    client.get(f"/auth/invite/{first}")
    reissued = client.post(f"/panelists/{panelist_id}/invite", headers=instructor_a)
    second = _token_of(reissued.json()["invite_url"])
    _accept(client, second)
    client.post(f"/auth/invite/{second}", json={"password": PANELIST_PASSWORD})
    client.post(f"/panelists/{panelist_id}/deactivate", headers=instructor_a)
    client.post(f"/panelists/{panelist_id}/reactivate", headers=instructor_a)

    rows = _run_sql(
        scratch_url,
        "SELECT event_type, payload::text AS payload FROM audit_log WHERE id > $1 ORDER BY id",
        before,
    )
    assert [row["event_type"] for row in rows] == [
        "panelist_created",
        "panelist_invite_issued",
        "panelist_invite_revoked",
        "panelist_invite_issued",
        "panelist_invite_accepted",
        "panelist_deactivated",
        "panelist_reactivated",
    ]
    secrets_seen = [
        first,
        second,
        *(hashlib.sha256(t.encode()).hexdigest() for t in (first, second)),
    ]
    for row in rows:
        for secret in secrets_seen:
            assert secret not in row["payload"], row["event_type"]
        assert PANELIST_PASSWORD not in row["payload"]
        assert "panelist@tip.edu.ph" not in row["payload"]
    # httpx is this test's own browser writing down the addresses it asked
    # for; everything else is what the server itself logged.
    logging.getLogger("app.panel").debug("capture is on")
    server_log = " | ".join(
        record.getMessage() for record in caplog.records if record.name != "httpx"
    )
    assert "capture is on" in server_log
    for token in (first, second):
        assert token not in server_log


def test_access_log_line_hides_the_invite_token(caplog):
    from app.auth.access_log import hide_invite_tokens_in_access_log
    from app.auth.router import PUBLIC_INVITE_PATH_PREFIX

    hide_invite_tokens_in_access_log(PUBLIC_INVITE_PATH_PREFIX)
    access = logging.getLogger("uvicorn.access")
    line = '%s - "%s %s HTTP/%s" %d'

    with caplog.at_level(logging.INFO, logger="uvicorn.access"):
        access.info(line, "127.0.0.1:5000", "POST", "/auth/invite/s3cr3t-token", "1.1", 200)
        access.info(line, "127.0.0.1:5000", "GET", "/auth/me", "1.1", 200)

    assert "s3cr3t-token" not in caplog.text
    assert "/auth/invite/[hidden]" in caplog.text
    assert '"GET /auth/me HTTP/1.1" 200' in caplog.text


def test_invite_link_uses_the_configured_web_address(monkeypatch):
    from app.config import Settings

    assert Settings(_env_file=None).invite_base_url == "http://localhost:5173"
    from_cors = Settings(_env_file=None, cors_allowed_origins="https://app.example, https://b")
    assert from_cors.invite_base_url == "https://app.example"
    explicit = Settings(
        _env_file=None,
        cors_allowed_origins="https://app.example",
        frontend_base_url="https://panel.example/",
    )
    assert invites.invite_url("abc", explicit) == "https://panel.example/invite/abc"


@live
def test_accounts_that_predate_roles_default_to_instructor(scratch_url):
    row = _run_sql(
        scratch_url,
        "SELECT column_default, is_nullable FROM information_schema.columns"
        " WHERE table_name = 'instructor' AND column_name = 'role'",
    )[0]
    assert "instructor" in row["column_default"]
    assert row["is_nullable"] == "NO"


@live
def test_malformed_token_gets_the_same_answer_as_an_unknown_one(client):
    # %00 is a NUL, which no stored text can hold; the token is only ever
    # hashed, so it is just another link that matches nothing.
    opened = client.get("/auth/invite/a%00b")
    accepted = client.post("/auth/invite/a%00b", json={"password": PANELIST_PASSWORD})

    for response in (opened, accepted):
        assert response.status_code == 410
        assert response.json() == INVITE_INVALID


@live
def test_a_link_attached_to_an_instructor_account_is_not_usable(client, scratch_url):
    # The app never makes such a link; this is the stored row saying otherwise.
    token = "link-for-an-instructor"
    owner = _run_sql(scratch_url, "SELECT id FROM instructor WHERE email = $1", INSTRUCTOR_A[0])
    _run_sql(
        scratch_url,
        "INSERT INTO account_invite (token_hash, account_id, created_by_instructor_id, expires_at)"
        " VALUES ($1, $2, $2, $3)",
        hashlib.sha256(token.encode()).hexdigest(),
        owner[0]["id"],
        datetime.now(UTC) + timedelta(hours=1),
    )

    opened = client.get(f"/auth/invite/{token}")
    accepted = client.post(f"/auth/invite/{token}", json={"password": "a-brand-new-password"})

    for response in (opened, accepted):
        assert response.status_code == 410
        assert response.json() == INVITE_INVALID
    still = client.post("/auth/login", json={"email": INSTRUCTOR_A[0], "password": INSTRUCTOR_A[1]})
    assert still.status_code == 200


# ---- accepting beside an instructor's action ---------------------------------


@live
@pytest.mark.parametrize("rival", ["deactivate", "reissue"])
def test_accept_beside_an_instructor_action_never_fails_and_ends_consistent(
    client, instructor_a, scratch_url, monkeypatch, rival
):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    import app.panel.accounts as accounts
    from app.db import sqlalchemy_url
    from app.errors import InviteInvalidError

    # Dead links are opened below to check them; keep the limit out of it.
    monkeypatch.setenv("INVITE_RATE_LIMIT_MAX_ATTEMPTS", "1000")
    get_settings.cache_clear()
    invites._invite_limiter = None
    settings = get_settings()
    rounds = 15
    owner_id = _run_sql(scratch_url, "SELECT id FROM instructor WHERE email = $1", INSTRUCTOR_A[0])[
        0
    ]["id"]
    created = [
        _create_panelist(client, instructor_a, f"beside{n}@tip.edu.ph") for n in range(rounds)
    ]

    async def run():
        engine = create_async_engine(sqlalchemy_url(scratch_url), pool_size=4)
        factory = async_sessionmaker(engine, expire_on_commit=False)

        async def accept(n: int, token: str):
            async with factory() as session:
                try:
                    _, row = await invites.accept_invite(
                        session, token, PANELIST_PASSWORD, settings, f"beside-{n}"
                    )
                    return row.token
                except InviteInvalidError:
                    return None

        async def act(panelist_id: int):
            async with factory() as session:
                if rival == "deactivate":
                    return await accounts.deactivate_panelist(session, owner_id, panelist_id)
                return await accounts.reissue_invite(session, owner_id, panelist_id, settings)

        try:
            # Anything other than a clean win or a clean refusal (a deadlock,
            # say) is raised here and fails the test.
            return [
                await asyncio.gather(
                    accept(n, _token_of(item["invite_url"])), act(item["panelist"]["id"])
                )
                for n, item in enumerate(created)
            ]
        finally:
            await engine.dispose()

    outcomes = asyncio.run(run())

    for item, (session_token, acted) in zip(created, outcomes, strict=True):
        panelist_id = item["panelist"]["id"]
        old_token = _token_of(item["invite_url"])
        row = _run_sql(
            scratch_url,
            "SELECT deactivated_at, password_hash IS NOT NULL AS has_password,"
            " (SELECT count(*) FROM session WHERE instructor_id = instructor.id) AS sessions"
            " FROM instructor WHERE id = $1",
            panelist_id,
        )[0]
        accepted = session_token is not None
        assert row["has_password"] is accepted
        assert client.get(f"/auth/invite/{old_token}").status_code == 410
        if rival == "deactivate":
            # Whoever went first, the account ends switched off and signed out.
            assert acted.deactivated_at is not None
            assert row["deactivated_at"] is not None
            assert row["sessions"] == 0
            if accepted:
                assert client.get("/auth/me", headers=_cookie(session_token)).status_code == 401
        else:
            # The new link works either way; the old one was used or withdrawn.
            assert client.get(f"/auth/invite/{_token_of(acted.invite_url)}").status_code == 200
            assert row["sessions"] == (1 if accepted else 0)
            if accepted:
                assert client.get("/auth/me", headers=_cookie(session_token)).status_code == 200


# ---- schema ------------------------------------------------------------------


@live
def test_removing_an_instructor_removes_the_panelists_they_invited(scratch_url):
    owner = _run_sql(
        scratch_url,
        "INSERT INTO instructor (email, display_name) VALUES ('leaving@tip.edu.ph', 'Leaving')"
        " RETURNING id",
    )[0]["id"]
    panelist = _run_sql(
        scratch_url,
        "INSERT INTO instructor (email, display_name, password_hash, role,"
        " created_by_instructor_id) VALUES ('orphan@tip.edu.ph', 'Orphan', 'x', 'panelist', $1)"
        " RETURNING id",
        owner,
    )[0]["id"]
    _run_sql(
        scratch_url,
        "INSERT INTO account_invite (token_hash, account_id, created_by_instructor_id, expires_at)"
        " VALUES ('hash-of-orphan-link', $1, $2, now())",
        panelist,
        owner,
    )
    _run_sql(
        scratch_url,
        "INSERT INTO session (token, instructor_id, expires_at) VALUES ('orphan-session', $1, $2)",
        panelist,
        datetime.now(UTC) + timedelta(hours=1),
    )

    _run_sql(scratch_url, "DELETE FROM instructor WHERE id = $1", owner)

    left = _run_sql(
        scratch_url,
        "SELECT (SELECT count(*) FROM instructor WHERE id = $1) AS accounts,"
        " (SELECT count(*) FROM account_invite WHERE account_id = $1) AS invites,"
        " (SELECT count(*) FROM session WHERE instructor_id = $1) AS sessions",
        panelist,
    )[0]
    assert (left["accounts"], left["invites"], left["sessions"]) == (0, 0, 0)


@live
def test_migration_round_trip_never_turns_a_panelist_into_an_instructor():
    from alembic.script import ScriptDirectory

    from alembic import command
    from tests.test_schema import _admin_execute, _alembic_config, _swap_db

    base = os.environ["DATABASE_URL"]
    name = f"veridical_v100_roundtrip_{os.getpid()}"
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{name}"'))
    asyncio.run(_admin_execute(base, f'CREATE DATABASE "{name}"'))
    url = _swap_db(base, name)
    try:
        config = _alembic_config(url)
        command.upgrade(config, "head")
        owner = _run_sql(
            url,
            "INSERT INTO instructor (email, display_name, password_hash)"
            " VALUES ('stays@tip.edu.ph', 'Stays', 'x') RETURNING id",
        )[0]["id"]
        panelist = _run_sql(
            url,
            "INSERT INTO instructor (email, display_name, password_hash, role,"
            " created_by_instructor_id) VALUES ('was.panelist@tip.edu.ph', 'Was', 'x',"
            " 'panelist', $1) RETURNING id",
            owner,
        )[0]["id"]
        _run_sql(
            url,
            "INSERT INTO session (token, instructor_id, expires_at) VALUES ('p-session', $1, $2)",
            panelist,
            datetime.now(UTC) + timedelta(hours=1),
        )

        # Down to the revision just before the one that added roles.
        before_roles = ScriptDirectory.from_config(config).get_revision("0054").down_revision
        command.downgrade(config, before_roles)
        after_down = _run_sql(url, "SELECT email FROM instructor ORDER BY id")
        assert [row["email"] for row in after_down] == ["stays@tip.edu.ph"]
        assert _run_sql(url, "SELECT count(*) AS n FROM session")[0]["n"] == 0

        command.upgrade(config, "head")
        after_up = _run_sql(url, "SELECT email, role FROM instructor ORDER BY id")
        assert [(row["email"], row["role"]) for row in after_up] == [
            ("stays@tip.edu.ph", "instructor")
        ]
    finally:
        asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
