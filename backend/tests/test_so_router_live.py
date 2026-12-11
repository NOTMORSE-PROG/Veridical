"""V-101 HTTP tests for /so-sets: the error envelope and status codes of
every route, imports through a real multipart upload, ownership across two
instructors, and tags through PUT /rubrics/{id}/criteria. Own scratch
database per process."""

import asyncio
import json
import os
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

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

SCRATCH_DB = f"veridical_v101api_{os.getpid()}"
FIXTURE = Path(__file__).parent / "fixtures" / "so_placeholder.csv"
# Check ids made by the `seeded` fixture.
RUNS: dict[str, int] = {}


@pytest.fixture(scope="module")
def api_scratch_url():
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
    monkeypatch.setenv("SO_IMPORT_MAX_BYTES", "2048")
    get_settings.cache_clear()
    db._engine = None
    auth_service._rate_limiter = None
    from app.main import app

    with TestClient(app) as c:
        yield c
    db._engine = None
    auth_service._rate_limiter = None


@pytest.fixture()
def seeded(client, api_scratch_url):
    """Two instructors with passwords, and a rubric with two criteria owned
    by the first. Returns (client, rubric_id, criterion_ids)."""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.models.enums import ReadinessStatus, ReportDecision
    from app.models.instructor import Instructor
    from app.models.manuscript import Manuscript
    from app.models.rubric import Criterion, Rubric
    from app.models.run import CheckRun, ReadinessReport

    async def seed():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            factory = async_sessionmaker(engine, expire_on_commit=False)
            async with factory() as session:
                await session.execute(
                    text(
                        "TRUNCATE check_run_outcome_tag, criterion_student_outcome, "
                        "student_outcome, so_set, audit_log, readiness_report, check_run, "
                        "manuscript, criterion, rubric, session, instructor "
                        "RESTART IDENTITY CASCADE"
                    )
                )
                owner = Instructor(
                    email="owner@test.local",
                    display_name="Owner",
                    password_hash=hash_password("s3cret!"),
                )
                stranger = Instructor(
                    email="stranger@test.local",
                    display_name="Stranger",
                    password_hash=hash_password("other!"),
                )
                session.add_all([owner, stranger])
                await session.commit()
                rubric = Rubric(instructor_id=owner.id, title="Format", source_file="r.pdf")
                session.add(rubric)
                await session.commit()
                rows = [
                    Criterion(
                        rubric_id=rubric.id,
                        type="semantic",
                        text=text_,
                        weight=Decimal("1"),
                        position=i,
                    )
                    for i, text_ in enumerate(["First", "Second"])
                ]
                session.add_all(rows)
                await session.commit()
                manuscript = Manuscript(instructor_id=owner.id, group_label="G", file_ref="x.pdf")
                session.add(manuscript)
                await session.commit()
                used = Rubric(instructor_id=owner.id, title="Used", source_file="u.pdf")
                session.add(used)
                await session.commit()
                used_row = Criterion(
                    rubric_id=used.id, type="semantic", text="Used", weight=Decimal("1"), position=0
                )
                session.add(used_row)
                await session.commit()
                RUNS["used_rubric"], RUNS["used_criterion"] = used.id, used_row.id
                open_run = CheckRun(manuscript_id=manuscript.id, rubric_id=used.id)
                decided_run = CheckRun(manuscript_id=manuscript.id, rubric_id=used.id)
                session.add_all([open_run, decided_run])
                await session.commit()
                session.add(
                    ReadinessReport(
                        check_run_id=decided_run.id,
                        status=ReadinessStatus.not_ready,
                        decision=ReportDecision.returned,
                        decided_at=datetime.now(UTC),
                    )
                )
                await session.commit()
                RUNS["open"], RUNS["decided"] = open_run.id, decided_run.id
                return rubric.id, [row.id for row in rows]
        finally:
            await engine.dispose()

    rubric_id, criterion_ids = asyncio.run(seed())
    _login(client, "owner@test.local", "s3cret!")
    return client, rubric_id, criterion_ids


def _login(client, email, password):
    response = client.post("/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200


def _create(client, codes=("SO1", "SO2"), title="Outcomes"):
    response = client.post(
        "/so-sets",
        json={"title": title, "outcomes": [{"code": c, "title": f"T {c}"} for c in codes]},
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_routes_need_a_signed_in_instructor(client):
    assert client.get("/so-sets").status_code == 401
    assert client.post("/so-sets", json={"title": "x"}).status_code == 401


def test_create_get_list_update_and_delete_round_trip(seeded):
    client, _, _ = seeded

    created = _create(client)
    got = client.get(f"/so-sets/{created['id']}").json()
    listed = client.get("/so-sets", params={"page": 1, "page_size": 10}).json()
    renamed = client.patch(f"/so-sets/{created['id']}", json={"title": "Renamed"}).json()
    deleted = client.delete(f"/so-sets/{created['id']}")

    assert set(got) == {
        "id",
        "title",
        "program_id",
        "program",
        "program_ids",
        "programs",
        "created_at",
        "updated_at",
        "outcomes",
    }
    assert [(o["code"], o["position"], o["tagged_criteria_count"]) for o in got["outcomes"]] == [
        ("SO1", 0, 0),
        ("SO2", 1, 0),
    ]
    assert listed["total"] == 1
    assert listed["items"][0]["outcome_count"] == 2
    assert renamed["title"] == "Renamed"
    assert deleted.status_code == 200
    assert deleted.json() == {"deleted_so_set_id": created["id"], "removed_tag_count": 0}
    assert client.get(f"/so-sets/{created['id']}").status_code == 404


def test_another_instructors_set_is_404_on_every_route(seeded):
    client, _, _ = seeded
    created = _create(client)
    _login(client, "stranger@test.local", "other!")
    set_id = created["id"]

    responses = [
        client.get(f"/so-sets/{set_id}"),
        client.patch(f"/so-sets/{set_id}", json={"title": "x"}),
        client.put(f"/so-sets/{set_id}/outcomes", json={"outcomes": []}),
        client.delete(f"/so-sets/{set_id}", params={"force": "true"}),
    ]

    assert [r.status_code for r in responses] == [404, 404, 404, 404]
    assert responses[0].json()["error"]["code"] == "not_found"
    assert client.get("/so-sets").json()["total"] == 0


def test_import_csv_with_a_byte_order_mark(seeded):
    client, _, _ = seeded
    data = b"\xef\xbb\xbf" + FIXTURE.read_bytes()

    response = client.post(
        "/so-sets/import",
        files={"file": ("outcomes.csv", data, "text/csv")},
        data={"title": "Placeholder"},
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["title"] == "Placeholder"
    assert [o["code"] for o in body["outcomes"]] == ["SO1", "SO2", "SO3", "SO4", "SO5"]


def test_import_json(seeded):
    client, _, _ = seeded
    data = json.dumps([{"code": "A", "title": "One"}, {"code": "B", "title": "Two"}]).encode()

    response = client.post(
        "/so-sets/import", files={"file": ("list.json", data, "application/json")}
    )

    assert response.status_code == 201
    assert response.json()["title"] == "list"


def test_import_with_bad_rows_lists_each_one_in_the_error_envelope(seeded):
    client, _, _ = seeded
    data = b"code,title\nA,One\n,Missing code\nA,Duplicate\n"

    response = client.post("/so-sets/import", files={"file": ("bad.csv", data, "text/csv")})

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "invalid_student_outcomes"
    assert [(e["row"], e["field"]) for e in error["details"]["errors"]] == [
        (3, "code"),
        (4, "code"),
    ]
    assert client.get("/so-sets").json()["total"] == 0


def test_an_oversize_import_is_refused(seeded):
    client, _, _ = seeded
    data = b"code,title\n" + b"A,x\n" * 1000

    response = client.post("/so-sets/import", files={"file": ("big.csv", data, "text/csv")})

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"
    assert "2048 bytes" in response.json()["error"]["message"]


def test_a_spreadsheet_import_is_refused_naming_csv_and_json(seeded):
    client, _, _ = seeded

    response = client.post(
        "/so-sets/import",
        files={"file": ("outcomes.xlsx", b"PK\x03\x04", "application/octet-stream")},
    )

    assert response.status_code == 415
    assert response.json()["error"]["code"] == "unsupported_import_format"
    assert "CSV and JSON" in response.json()["error"]["message"]


def test_tags_through_the_criteria_save_and_the_409_force_flow(seeded):
    client, rubric_id, (first_id, second_id) = seeded
    so_set = _create(client)
    so1, so2 = (o["id"] for o in so_set["outcomes"])
    rubric = client.get(f"/rubrics/{rubric_id}").json()
    criteria = [
        {k: c[k] for k in ("id", "type", "text", "evidence", "weight")} for c in rubric["criteria"]
    ]
    criteria[0]["so_outcome_ids"] = [so1, so2]
    criteria[1]["so_outcome_ids"] = [so2]

    saved = client.put(f"/rubrics/{rubric_id}/criteria", json={"criteria": criteria})

    assert saved.status_code == 200, saved.text
    assert [[t["code"] for t in c["student_outcomes"]] for c in saved.json()["criteria"]] == [
        ["SO1", "SO2"],
        ["SO2"],
    ]
    assert set(saved.json()["criteria"][0]["student_outcomes"][0]) == {
        "id",
        "code",
        "title",
        "so_set_id",
    }

    keep_first = {"outcomes": [{"id": so1, "code": "SO1", "title": "T SO1"}]}
    refused = client.put(f"/so-sets/{so_set['id']}/outcomes", json=keep_first)
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "student_outcome_in_use"
    assert refused.json()["error"]["details"] == {"outcome_ids": [so2], "tag_count": 2}

    forced = client.put(
        f"/so-sets/{so_set['id']}/outcomes", params={"force": "true"}, json=keep_first
    )
    assert forced.status_code == 200
    assert forced.json()["removed_outcome_ids"] == [so2]
    assert forced.json()["removed_tag_count"] == 2
    after = client.get(f"/rubrics/{rubric_id}").json()
    assert [[t["code"] for t in c["student_outcomes"]] for c in after["criteria"]] == [
        ["SO1"],
        [],
    ]


def test_tagging_with_another_instructors_outcome_is_422(seeded):
    client, rubric_id, _ = seeded
    _login(client, "stranger@test.local", "other!")
    theirs = _create(client, codes=("X",))
    _login(client, "owner@test.local", "s3cret!")
    rubric = client.get(f"/rubrics/{rubric_id}").json()
    criteria = [
        {k: c[k] for k in ("id", "type", "text", "evidence", "weight")} for c in rubric["criteria"]
    ]
    criteria[0]["so_outcome_ids"] = [theirs["outcomes"][0]["id"]]

    response = client.put(f"/rubrics/{rubric_id}/criteria", json={"criteria": criteria})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_outcome_tags"
    assert response.json()["error"]["details"]["reason"] == "not_found"


def test_deeply_nested_json_import_is_a_file_error(seeded):
    client, _, _ = seeded
    data = b"[" * 1000 + b"]" * 1000

    response = client.post(
        "/so-sets/import", files={"file": ("deep.json", data, "application/json")}
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_student_outcomes"


def test_tags_endpoint_and_refresh_endpoint(seeded):
    client, _, _ = seeded
    # A format version two checks already use: tags stay editable on it.
    rubric_id, first_id = RUNS["used_rubric"], RUNS["used_criterion"]
    so_set = _create(client)
    so1 = so_set["outcomes"][0]["id"]

    tagged = client.put(
        f"/rubrics/{rubric_id}/outcome-tags",
        json={"criteria": [{"criterion_id": first_id, "so_outcome_ids": [so1]}]},
    )
    assert tagged.status_code == 200, tagged.text
    assert [t["code"] for t in tagged.json()["criteria"][0]["student_outcomes"]] == ["SO1"]

    refreshed = client.post(f"/check-runs/{RUNS['open']}/outcome-tags/refresh")
    assert refreshed.status_code == 200, refreshed.text
    body = refreshed.json()
    assert set(body) == {
        "check_run_id",
        "rows_before",
        "rows_after",
        "refreshed_at",
        "after_decision",
    }
    assert (body["rows_before"], body["rows_after"], body["after_decision"]) == (0, 1, False)

    refused = client.post(f"/check-runs/{RUNS['decided']}/outcome-tags/refresh", json={})
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "outcome_tags_after_decision"
    confirmed = client.post(
        f"/check-runs/{RUNS['decided']}/outcome-tags/refresh",
        json={"confirm_after_decision": True},
    )
    assert confirmed.status_code == 200
    assert confirmed.json()["after_decision"] is True

    _login(client, "stranger@test.local", "other!")
    assert client.post(f"/check-runs/{RUNS['open']}/outcome-tags/refresh").status_code == 404
    assert (
        client.put(
            f"/rubrics/{rubric_id}/outcome-tags",
            json={"criteria": [{"criterion_id": first_id, "so_outcome_ids": []}]},
        ).status_code
        == 404
    )


# --- sets and formats for several programs -----------------------------------


def _program_ids(client):
    return {p["name"]: p["id"] for p in client.get("/programs").json()}


def test_a_set_can_be_for_several_programs_and_back_to_every_program(seeded):
    client, _, _ = seeded
    ids = _program_ids(client)
    both = sorted(ids.values())

    created = client.post(
        "/so-sets",
        json={"title": "Both", "program_ids": both, "outcomes": [{"code": "A", "title": "One"}]},
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["program_ids"] == both
    assert sorted(body["programs"]) == sorted(ids)
    assert body["program_id"] == both[0]
    listed = client.get("/so-sets").json()["items"][0]
    assert (listed["program_ids"], sorted(listed["programs"])) == (both, sorted(ids))

    cleared = client.patch(f"/so-sets/{body['id']}", json={"program_ids": []}).json()
    assert (cleared["program_ids"], cleared["programs"], cleared["program_id"]) == ([], [], None)
    one = client.patch(f"/so-sets/{body['id']}", json={"program_id": both[1]}).json()
    assert one["program_ids"] == [both[1]]

    unknown = client.patch(f"/so-sets/{body['id']}", json={"program_ids": [999_999]})
    assert unknown.status_code == 404


def test_an_import_takes_several_programs_or_the_old_single_one(seeded):
    client, _, _ = seeded
    both = sorted(_program_ids(client).values())
    data = FIXTURE.read_bytes()

    several = client.post(
        "/so-sets/import",
        files={"file": ("a.csv", data, "text/csv")},
        data={"program_ids": [str(p) for p in both]},
    )
    single = client.post(
        "/so-sets/import",
        files={"file": ("b.csv", data, "text/csv")},
        data={"program_id": str(both[0])},
    )

    assert several.status_code == 201, several.text
    assert several.json()["program_ids"] == both
    assert single.json()["program_ids"] == [both[0]]


def test_a_format_for_both_programs_accepts_tags_from_either_programs_set(seeded):
    client, rubric_id, _ = seeded
    ids = _program_ids(client)
    first, second = sorted(ids.values())
    family = client.get(f"/rubrics/{rubric_id}").json()["rubric_family_id"]
    only_second = client.post(
        "/so-sets",
        json={
            "title": "Second",
            "program_ids": [second],
            "outcomes": [{"code": "S", "title": "S"}],
        },
    ).json()
    tag = only_second["outcomes"][0]["id"]
    rubric = client.get(f"/rubrics/{rubric_id}").json()
    criteria = [
        {k: c[k] for k in ("id", "type", "text", "evidence", "weight")} for c in rubric["criteria"]
    ]
    criteria[0]["so_outcome_ids"] = [tag]

    client.put(f"/rubric-families/{family}/program", json={"program_ids": [first]})
    refused = client.put(f"/rubrics/{rubric_id}/criteria", json={"criteria": criteria})
    assert refused.status_code == 422
    assert refused.json()["error"]["details"]["reason"] == "program_mismatch"

    widened = client.put(
        f"/rubric-families/{family}/program", json={"program_ids": [first, second]}
    )
    assert widened.status_code == 200, widened.text
    assert widened.json()[0]["program_ids"] == [first, second]
    assert sorted(widened.json()[0]["programs"]) == sorted(ids)
    saved = client.put(f"/rubrics/{rubric_id}/criteria", json={"criteria": criteria})
    assert saved.status_code == 200, saved.text
    assert saved.json()["program_ids"] == [first, second]

    # Narrowing to a program the tagged set does not cover is refused until
    # the tag is removed; an empty list (every program) is always allowed.
    conflict = client.put(f"/rubric-families/{family}/program", json={"program_ids": [first]})
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "outcome_program_conflict"
    every = client.put(f"/rubric-families/{family}/program", json={"program_ids": []})
    assert every.status_code == 200 and every.json()[0]["programs"] == []
    old_form = client.put(f"/rubric-families/{family}/program", json={"program_id": second})
    assert old_form.json()[0]["program_ids"] == [second]
    assert client.put(f"/rubric-families/{family}/program", json={}).status_code == 422
