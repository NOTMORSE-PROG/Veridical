"""V-099 HTTP contract for starting a check on several rubrics: the request
and response shapes a client depends on, through the real FastAPI app in
fake-LLM mode. Same fixture convention as `test_pipeline_router_live.py`.
"""

import asyncio
import os
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

import app.auth.service as auth_service
from app.auth.security import hash_password
from app.config import get_settings
from app.pipeline.schemas import CreateCheckRunRequest

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)

SCRATCH_DB = "veridical_v099apitest"


def test_request_with_only_the_older_rubric_id_selects_that_one_rubric():
    body = CreateCheckRunRequest(manuscript_id=1, rubric_id=5)
    assert body.selected_rubric_ids() == [5]


def test_request_with_rubric_ids_keeps_their_order():
    body = CreateCheckRunRequest(manuscript_id=1, rubric_ids=[7, 5])
    assert body.selected_rubric_ids() == [7, 5]


def test_request_naming_no_rubric_at_all_is_invalid():
    with pytest.raises(ValueError):
        CreateCheckRunRequest(manuscript_id=1)


def test_request_whose_rubric_id_is_not_the_first_of_rubric_ids_is_invalid():
    with pytest.raises(ValueError):
        CreateCheckRunRequest(manuscript_id=1, rubric_id=5, rubric_ids=[7, 5])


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
    import app.llm as llm
    import app.ratelimit as ratelimit

    monkeypatch.setenv("DATABASE_URL", api_scratch_url)
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("VERIDICAL_FAKE_LLM", "1")
    # The checks only need to be created here, not run.
    monkeypatch.setenv("PIPELINE_WORKER_AUTOSTART", "false")
    get_settings.cache_clear()
    db._engine = None
    auth_service._rate_limiter = None
    ratelimit._limiters.clear()
    # A model client cached by an earlier test is tied to that test's event
    # loop, so a machine with a model key configured would read the quota
    # through a closed loop and get no answer.
    llm._real_client = None
    llm._instructor_clients.clear()
    from app.main import app

    with TestClient(app) as c:
        yield c
    db._engine = None
    auth_service._rate_limiter = None
    llm._real_client = None
    llm._instructor_clients.clear()


@pytest.fixture()
def logged_in(client, api_scratch_url):
    """An instructor with one checkable manuscript and two active rubrics;
    returns (client, manuscript_id, paper_rubric_id, outcomes_rubric_id)."""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.models.enums import IngestStatus, RubricKind
    from app.models.instructor import Instructor
    from app.models.manuscript import Manuscript
    from app.models.rubric import Criterion, Rubric

    async def seed():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            factory = async_sessionmaker(engine, expire_on_commit=False)
            async with factory() as session:
                await session.execute(
                    text(
                        "TRUNCATE check_run_rubric, check_run, criterion, rubric, manuscript, "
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
                    file_ref="x.pdf",
                    ingest_status=IngestStatus.done,
                )
                paper = Rubric(
                    instructor_id=instructor.id, title="Paper", source_file="r.pdf", is_active=True
                )
                outcomes = Rubric(
                    instructor_id=instructor.id,
                    title="Outcomes",
                    source_file="r.pdf",
                    is_active=True,
                    kind=RubricKind.student_outcome,
                )
                session.add_all([manuscript, paper, outcomes])
                await session.commit()
                session.add_all(
                    [
                        Criterion(
                            rubric_id=rubric.id,
                            type="semantic",
                            text="A criterion.",
                            weight=Decimal("1"),
                            position=0,
                        )
                        for rubric in (paper, outcomes)
                    ]
                )
                await session.commit()
                return manuscript.id, paper.id, outcomes.id
        finally:
            await engine.dispose()

    manuscript_id, paper_id, outcomes_id = asyncio.run(seed())
    client.post("/auth/login", json={"email": "prof@tip.edu.ph", "password": "s3cret!"})
    return client, manuscript_id, paper_id, outcomes_id


@live
def test_post_with_rubric_ids_returns_the_rubrics_of_the_check_in_order(logged_in):
    client, manuscript_id, paper_id, outcomes_id = logged_in

    resp = client.post(
        "/check-runs", json={"manuscript_id": manuscript_id, "rubric_ids": [outcomes_id, paper_id]}
    )

    assert resp.status_code == 201
    body = resp.json()
    assert body["rubric_id"] == outcomes_id
    assert body["rubric_title"] == "Outcomes"
    assert body["rubrics"] == [
        {
            "id": outcomes_id,
            "title": "Outcomes",
            "kind": "student_outcome",
            "position": 0,
            "counts_toward_readiness": False,
        },
        {
            "id": paper_id,
            "title": "Paper",
            "kind": "general",
            "position": 1,
            "counts_toward_readiness": True,
        },
    ]


@live
def test_post_with_rubric_roles_overrides_the_default_role_of_a_rubric(logged_in):
    client, manuscript_id, paper_id, outcomes_id = logged_in

    resp = client.post(
        "/check-runs",
        json={
            "manuscript_id": manuscript_id,
            "rubric_ids": [paper_id, outcomes_id],
            "rubric_roles": {str(outcomes_id): "counts", str(paper_id): "reported_only"},
        },
    )

    assert resp.status_code == 201
    assert [(r["id"], r["counts_toward_readiness"]) for r in resp.json()["rubrics"]] == [
        (paper_id, False),
        (outcomes_id, True),
    ]


@live
def test_post_leaving_no_rubric_to_count_answers_422_with_a_plain_message(logged_in):
    client, manuscript_id, paper_id, outcomes_id = logged_in

    resp = client.post(
        "/check-runs",
        json={
            "manuscript_id": manuscript_id,
            "rubric_ids": [paper_id, outcomes_id],
            "rubric_roles": {str(paper_id): "reported_only"},
        },
    )

    assert resp.status_code == 422
    error = resp.json()["error"]
    assert error["code"] == "invalid_rubric_selection"
    assert error["details"]["reason"] == "no_counting_rubric"
    assert error["message"].startswith("At least one rubric must count toward the readiness band.")


@live
def test_post_with_an_unknown_role_word_is_a_validation_error(logged_in):
    client, manuscript_id, paper_id, _ = logged_in

    resp = client.post(
        "/check-runs",
        json={
            "manuscript_id": manuscript_id,
            "rubric_ids": [paper_id],
            "rubric_roles": {str(paper_id): "sometimes"},
        },
    )

    assert resp.status_code == 422


@live
def test_rerun_estimate_takes_role_overrides_and_returns_each_rubrics_role(logged_in):
    client, _, paper_id, outcomes_id = logged_in

    default = client.get(
        "/check-runs/rerun-estimate", params={"rubric_ids": [paper_id, outcomes_id]}
    ).json()
    overridden = client.get(
        "/check-runs/rerun-estimate",
        params={"rubric_ids": [paper_id, outcomes_id], "counts_rubric_ids": [outcomes_id]},
    ).json()
    none_counting = client.get(
        "/check-runs/rerun-estimate",
        params={"rubric_ids": [paper_id, outcomes_id], "reported_only_rubric_ids": [paper_id]},
    )

    assert [r["counts_toward_readiness"] for r in default["rubrics"]] == [True, False]
    assert [r["counts_toward_readiness"] for r in overridden["rubrics"]] == [True, True]
    assert none_counting.status_code == 422
    assert none_counting.json()["error"]["details"]["reason"] == "no_counting_rubric"


@live
def test_post_with_the_older_rubric_id_body_still_starts_a_check(logged_in):
    client, manuscript_id, paper_id, _ = logged_in

    resp = client.post("/check-runs", json={"manuscript_id": manuscript_id, "rubric_id": paper_id})

    assert resp.status_code == 201
    body = resp.json()
    assert body["rubric_id"] == paper_id
    assert body["rubrics"] == [
        {
            "id": paper_id,
            "title": "Paper",
            "kind": "general",
            "position": 0,
            "counts_toward_readiness": True,
        }
    ]


@live
def test_post_listing_a_rubric_twice_answers_422_with_the_typed_error(logged_in):
    client, manuscript_id, paper_id, _ = logged_in

    resp = client.post(
        "/check-runs", json={"manuscript_id": manuscript_id, "rubric_ids": [paper_id, paper_id]}
    )

    assert resp.status_code == 422
    error = resp.json()["error"]
    assert error["code"] == "invalid_rubric_selection"
    assert error["details"] == {"reason": "duplicate_rubric", "rubric_ids": [paper_id]}


@live
def test_post_with_an_empty_rubric_ids_list_is_a_validation_error(logged_in):
    client, manuscript_id, _, _ = logged_in

    resp = client.post("/check-runs", json={"manuscript_id": manuscript_id, "rubric_ids": []})

    assert resp.status_code == 422


@live
def test_get_check_run_lists_its_rubrics(logged_in):
    client, manuscript_id, paper_id, outcomes_id = logged_in
    created = client.post(
        "/check-runs", json={"manuscript_id": manuscript_id, "rubric_ids": [paper_id, outcomes_id]}
    ).json()

    fetched = client.get(f"/check-runs/{created['id']}").json()

    assert [r["id"] for r in fetched["rubrics"]] == [paper_id, outcomes_id]


@live
def test_rerun_estimate_prices_a_selection_against_the_calls_left_today(logged_in):
    client, manuscript_id, paper_id, outcomes_id = logged_in
    allowance = get_settings().check_run_estimate_integrity_calls

    resp = client.get(
        "/check-runs/rerun-estimate",
        params={"rubric_ids": [paper_id, outcomes_id], "manuscript_id": manuscript_id},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert [r["rubric_id"] for r in body["rubrics"]] == [paper_id, outcomes_id]
    priced = sum(
        r["predicted_grading_calls"] + r["predicted_explanation_calls"] for r in body["rubrics"]
    )
    # The manuscript has no earlier check: the integrity allowance is added once.
    assert body["predicted_calls_typical"] == body["predicted_calls"] == priced + allowance
    assert body["integrity_calls_allowance"] == allowance
    assert (
        body["integrity_calls_allowance_worst_case"]
        == get_settings().check_run_estimate_integrity_calls_worst_case
    )
    assert body["predicted_calls_worst_case"] >= body["predicted_calls_typical"]
    assert isinstance(body["calls_remaining"], int)
    assert body["fits_remaining_quota"] == (
        body["predicted_calls_worst_case"] <= body["calls_remaining"]
    )
    assert body["fits_typical"] == (body["predicted_calls_typical"] <= body["calls_remaining"])
    assert body["integrity_checks_included"] is (allowance > 0)
    assert body["items"][0]["estimate_basis"] == "modelled"
    # The fields a client already reads are still there.
    assert body["items"][0]["manuscript_id"] == manuscript_id
    assert body["items"][0]["estimated_calls"] is None
    assert body["manuscripts_with_no_estimate"] == 1


@live
def test_rerun_estimate_answers_with_unknown_quota_when_the_budget_cannot_be_read(
    logged_in, monkeypatch
):
    client, manuscript_id, paper_id, _ = logged_in

    async def unreadable(*_args, **_kwargs):
        raise RuntimeError("budget ledger unavailable")

    monkeypatch.setattr("app.pipeline.service.get_quota_status_for", unreadable)

    resp = client.get(
        "/check-runs/rerun-estimate",
        params={"rubric_ids": [paper_id], "manuscript_id": manuscript_id},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["calls_remaining"] is None and body["daily_limit"] is None
    assert body["fits_remaining_quota"] is None and body["fits_typical"] is None
    assert body["predicted_calls_typical"] > 0


@live
def test_saving_a_pass_mark_with_three_decimal_places_answers_422_with_the_typed_error(
    logged_in,
):
    client, _, _, outcomes_id = logged_in
    loaded = client.get(f"/rubrics/{outcomes_id}").json()

    saved = client.put(
        f"/rubrics/{outcomes_id}/criteria",
        json={"criteria": loaded["criteria"], "pass_mark": 79.995},
    )

    assert saved.status_code == 422
    assert saved.json()["error"]["code"] == "invalid_pass_mark"
    assert client.get(f"/rubrics/{outcomes_id}").json()["pass_mark"] is None


@live
def test_rerun_estimate_still_accepts_the_older_single_rubric_id(logged_in):
    client, manuscript_id, paper_id, _ = logged_in

    resp = client.get(
        f"/check-runs/rerun-estimate?rubric_id={paper_id}&manuscript_id={manuscript_id}"
    )

    assert resp.status_code == 200
    assert [r["rubric_id"] for r in resp.json()["rubrics"]] == [paper_id]


@live
def test_rubric_read_and_save_carry_kind_pass_mark_and_scope_over_http(logged_in):
    client, _, _, outcomes_id = logged_in
    loaded = client.get(f"/rubrics/{outcomes_id}").json()
    assert loaded["kind"] == "student_outcome"
    assert loaded["pass_mark"] is None
    assert loaded["effective_pass_mark"] == 80.0
    assert [c["scope"] for c in loaded["criteria"]] == ["paper"]

    criterion = {**loaded["criteria"][0], "scope": "presentation"}
    saved = client.put(
        f"/rubrics/{outcomes_id}/criteria",
        json={"criteria": [criterion], "kind": "general", "pass_mark": 75},
    )

    assert saved.status_code == 200
    body = saved.json()
    assert (body["kind"], body["pass_mark"], body["effective_pass_mark"]) == ("general", 75.0, 75.0)
    assert [c["scope"] for c in body["criteria"]] == ["presentation"]
