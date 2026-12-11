"""V-040: instructor-side share-link management (screens 4k) and the
public, unauthenticated adviser view (screen 4l). Needs a live Postgres
(same convention as test_report_router_live.py).
"""

import logging
import os
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

import app.auth.service as auth_service
from app.auth.security import hash_password
from app.config import get_settings
from app.report.agreement_scope import agreement_scope_copy
from app.share.router import PUBLIC_SHARE_SERVER_ERROR_BODY
from tests.judgment_lift import lifted_instructor_judgment  # noqa: F401

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = [live, pytest.mark.usefixtures("lifted_instructor_judgment")]

SCRATCH_DB = "veridical_shareapitest"


def _assert_public_share_security_headers(response) -> None:
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-robots-tag"] == "noindex, nofollow"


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
def logged_in_with_a_done_run(client, api_scratch_url):
    import asyncio

    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.models.enums import CheckKind, CheckRunStatus, ResultOutcome
    from app.models.instructor import Instructor
    from app.models.manuscript import Manuscript
    from app.models.rubric import Criterion, Rubric
    from app.models.run import CheckResult, CheckRun
    from app.report.service import aggregate_and_score

    async def seed():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            factory = async_sessionmaker(engine, expire_on_commit=False)
            async with factory() as session:
                await session.execute(
                    text(
                        "TRUNCATE share_link, readiness_report, check_result, check_run, "
                        "criterion, rubric, manuscript, instructor RESTART IDENTITY CASCADE"
                    )
                )
                owner = Instructor(
                    email="prof@tip.edu.ph",
                    display_name="Prof",
                    password_hash=hash_password("s3cret!"),
                )
                stranger = Instructor(
                    email="stranger@tip.edu.ph",
                    display_name="Stranger",
                    password_hash=hash_password("other!"),
                )
                session.add_all([owner, stranger])
                await session.commit()
                manuscript = Manuscript(
                    instructor_id=owner.id, group_label="G-11", file_ref="x.pdf"
                )
                rubric = Rubric(
                    instructor_id=owner.id, title="Format", source_file="r.pdf", is_active=True
                )
                session.add_all([manuscript, rubric])
                await session.commit()
                criterion = Criterion(
                    rubric_id=rubric.id,
                    type="structural",
                    text="Has an abstract",
                    evidence=None,
                    weight=Decimal("100"),
                    position=0,
                )
                session.add(criterion)
                await session.commit()
                check_run = CheckRun(manuscript_id=manuscript.id, rubric_id=rubric.id)
                session.add(check_run)
                await session.commit()
                session.add(
                    CheckResult(
                        check_run_id=check_run.id,
                        criterion_id=criterion.id,
                        kind=CheckKind.structural,
                        outcome=ResultOutcome.passed,
                        score=100.0,
                        detail={"rule_id": "required_section_present", "anchor": "page 2"},
                    )
                )
                check_run.status = CheckRunStatus.done
                await session.commit()
                await aggregate_and_score(session, check_run.id, commit=True)
                return check_run.id
        finally:
            await engine.dispose()

    check_run_id = asyncio.run(seed())
    client.post("/auth/login", json={"email": "prof@tip.edu.ph", "password": "s3cret!"})
    return client, check_run_id


def test_share_management_requires_auth(client):
    assert client.get("/check-runs/1/share").status_code == 401
    assert client.post("/check-runs/1/share", json={}).status_code == 401
    assert client.delete("/check-runs/1/share").status_code == 401


def test_no_active_link_by_default(logged_in_with_a_done_run):
    client, check_run_id = logged_in_with_a_done_run
    resp = client.get(f"/check-runs/{check_run_id}/share")
    assert resp.status_code == 200
    assert resp.json() is None


def test_creating_a_link_makes_it_active_and_the_shared_report_reachable(
    logged_in_with_a_done_run,
):
    client, check_run_id = logged_in_with_a_done_run
    created = client.post(f"/check-runs/{check_run_id}/share", json={})
    assert created.status_code == 200
    token = created.json()["token"]
    assert len(token) >= 32  # secrets.token_urlsafe(32) -- comfortably >=128 bits

    active = client.get(f"/check-runs/{check_run_id}/share")
    assert active.status_code == 200
    assert active.json()["token"] == token

    # The public route must work with NO session cookie at all -- same
    # TestClient (a separate instance would spawn a second event loop,
    # incompatible with the shared app's loop-bound asyncpg engine on
    # Windows, per this project's own established test-fixture precedent),
    # cookie cleared instead. The route has no auth dependency in its
    # signature at all, so this is a real "logged out" request, not just
    # an unused cookie sitting there.
    client.cookies.clear()
    shared = client.get(f"/shared/{token}/report")
    assert shared.status_code == 200
    assert shared.json()["report"]["check_run_id"] == check_run_id
    _assert_public_share_security_headers(shared)


def test_regenerating_replaces_the_token_and_kills_the_old_one(logged_in_with_a_done_run):
    client, check_run_id = logged_in_with_a_done_run
    first = client.post(f"/check-runs/{check_run_id}/share", json={}).json()["token"]
    second = client.post(f"/check-runs/{check_run_id}/share", json={}).json()["token"]
    assert first != second

    client.cookies.clear()
    old = client.get(f"/shared/{first}/report")
    assert old.status_code == 410
    assert old.json()["error"]["code"] == "gone"
    _assert_public_share_security_headers(old)
    new = client.get(f"/shared/{second}/report")
    assert new.status_code == 200
    _assert_public_share_security_headers(new)


def test_revoking_returns_410_not_a_generic_404(logged_in_with_a_done_run):
    client, check_run_id = logged_in_with_a_done_run
    token = client.post(f"/check-runs/{check_run_id}/share", json={}).json()["token"]

    revoke = client.delete(f"/check-runs/{check_run_id}/share")
    assert revoke.status_code == 200

    after = client.get(f"/check-runs/{check_run_id}/share")
    assert after.json() is None

    client.cookies.clear()
    resp = client.get(f"/shared/{token}/report")
    assert resp.status_code == 410
    assert resp.json()["error"]["code"] == "gone"
    _assert_public_share_security_headers(resp)


def test_revoking_with_nothing_active_is_a_clear_error_not_a_silent_noop(
    logged_in_with_a_done_run,
):
    client, check_run_id = logged_in_with_a_done_run
    resp = client.delete(f"/check-runs/{check_run_id}/share")
    assert resp.status_code == 404


def test_an_unknown_token_is_404_not_410(logged_in_with_a_done_run):
    client, _check_run_id = logged_in_with_a_done_run
    client.cookies.clear()
    resp = client.get("/shared/this-token-was-never-issued/report")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"
    _assert_public_share_security_headers(resp)


def test_an_unhandled_public_share_error_is_generic_and_uncacheable(client, monkeypatch, caplog):
    private_detail = "private-diagnostic-detail"

    async def raise_unexpected_error(*_args, **_kwargs):
        raise RuntimeError(private_detail)

    monkeypatch.setattr("app.share.router.get_shared_report", raise_unexpected_error)
    with caplog.at_level(logging.ERROR, logger="app.main"):
        response = client.get("/shared/review-control/report")

    assert response.status_code == 500
    assert response.text == PUBLIC_SHARE_SERVER_ERROR_BODY
    assert private_detail not in response.text
    _assert_public_share_security_headers(response)
    assert private_detail in caplog.text
    assert "RuntimeError" in caplog.text


def test_a_stranger_cannot_manage_another_instructors_share_link(logged_in_with_a_done_run):
    client, check_run_id = logged_in_with_a_done_run
    client.post("/auth/logout")
    client.post("/auth/login", json={"email": "stranger@tip.edu.ph", "password": "other!"})

    assert client.get(f"/check-runs/{check_run_id}/share").status_code == 404
    assert client.post(f"/check-runs/{check_run_id}/share", json={}).status_code == 404
    assert client.delete(f"/check-runs/{check_run_id}/share").status_code == 404


def test_an_expired_link_is_410(logged_in_with_a_done_run, api_scratch_url):
    """BUG-062: creating a link with a past `expires_at` is now itself
    rejected (422, see `test_a_past_dated_expiry_is_rejected` below) --
    this test now simulates the real way a link actually expires (time
    passing on a link that was valid when created), by creating it with a
    real future expiry and then advancing it into the past directly in
    the database, rather than at creation."""
    import asyncio
    from datetime import UTC, datetime

    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url

    client, check_run_id = logged_in_with_a_done_run
    created = client.post(
        f"/check-runs/{check_run_id}/share",
        json={"expires_at": "2099-01-01T00:00:00Z"},
    )
    assert created.status_code == 200
    token = created.json()["token"]

    async def expire_it():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            factory = async_sessionmaker(engine, expire_on_commit=False)
            async with factory() as session:
                await session.execute(
                    text("UPDATE share_link SET expires_at = :expires_at WHERE token = :t"),
                    {"expires_at": datetime(2020, 1, 1, tzinfo=UTC), "t": token},
                )
                await session.commit()
        finally:
            await engine.dispose()

    asyncio.run(expire_it())

    client.cookies.clear()
    resp = client.get(f"/shared/{token}/report")
    assert resp.status_code == 410
    assert resp.json()["error"]["code"] == "gone"
    _assert_public_share_security_headers(resp)


def test_a_past_dated_expiry_is_rejected(logged_in_with_a_done_run):
    """BUG-062: a past-dated `expires_at` used to be accepted (HTTP 200),
    creating a link "born dead" -- a footgun (the instructor sees a
    working create flow with no signal anything is wrong) even though the
    link does correctly 410 rather than serving stale content. Now
    rejected outright."""
    client, check_run_id = logged_in_with_a_done_run
    resp = client.post(
        f"/check-runs/{check_run_id}/share",
        json={"expires_at": "2020-01-01T00:00:00Z"},
    )
    assert resp.status_code == 422


def test_a_naive_past_dated_expiry_is_also_rejected(logged_in_with_a_done_run):
    """backend review finding (BUG-062 review): an earlier version of the
    validator compared a naive (no UTC offset) `expires_at` against
    `datetime.now()` -- the deploying CONTAINER's own ambient OS timezone,
    unpinned anywhere in this stack -- live-reproduced to silently accept
    an already-past UTC instant (or wrongly reject a genuinely future one)
    depending on `TZ`. This offset-less shape isn't reachable through the
    shipped frontend today (it always sends `.toISOString()`), but this is
    a public API any other caller can reach. A naive input must be treated
    as UTC, not ambient local time, regardless of the deploying host's
    own clock configuration."""
    client, check_run_id = logged_in_with_a_done_run
    resp = client.post(
        f"/check-runs/{check_run_id}/share",
        json={"expires_at": "2020-01-01T00:00:00"},  # no "Z" -- naive
    )
    assert resp.status_code == 422


def test_a_link_created_with_an_explicit_null_expiry_still_works(logged_in_with_a_done_run):
    """BUG-062 changed the FRONTEND's own default selection, not the
    backend's contract -- `expires_at: null` (an explicit "no expiry"
    choice) must remain valid at the API layer. Sends the exact JSON shape
    the real frontend actually produces (`expiryFromSelection("none", ...)`
    returns `null`, which `JSON.stringify` always serializes as an explicit
    key, never an omission) -- backend review finding: the previous
    version of this test sent `{}` (an omitted key), which happens to be
    equivalent today (pydantic v2 doesn't validate an omitted field's
    default by, well, default) but doesn't match the real request shape."""
    client, check_run_id = logged_in_with_a_done_run
    resp = client.post(f"/check-runs/{check_run_id}/share", json={"expires_at": None})
    assert resp.status_code == 200
    assert resp.json()["expires_at"] is None


def test_shared_report_exposes_zero_mutating_endpoints(logged_in_with_a_done_run):
    """AC: the adviser view must expose zero mutating endpoints -- the
    ENTIRE public surface is one GET route; nothing to POST/PUT/DELETE
    reaches this data at all without a real instructor session."""
    client, check_run_id = logged_in_with_a_done_run
    client.post(f"/check-runs/{check_run_id}/share", json={})

    client.cookies.clear()
    for method, path in [
        ("post", f"/check-runs/{check_run_id}/decision"),
        ("post", f"/check-runs/{check_run_id}/reopen"),
        ("post", f"/check-runs/{check_run_id}/escalated/1/resolve"),
        ("get", f"/check-runs/{check_run_id}/escalated"),
        ("get", "/audit"),
        ("get", "/stats"),
    ]:
        resp = getattr(client, method)(path, json={}) if method == "post" else client.get(path)
        assert resp.status_code == 401, (
            f"{method.upper()} {path} should require auth, got {resp.status_code}"
        )
    # The token itself grants no access to any OTHER endpoint either.
    assert client.get(f"/check-runs/{check_run_id}/report").status_code == 401


@pytest.fixture()
def logged_in_with_a_resolved_and_prior_run(client, api_scratch_url):
    """BUG-044 (High, live-reproduced): seeds the exact scenario that
    leaked -- a criterion the instructor resolved out of escalation
    (carries `resolution.reason`, their own private override reasoning)
    AND an earlier DONE run for the same manuscript+rubric family (so
    `previous_status`/`previous_composite_score` are real, non-null
    values, not just absent-by-coincidence). The current (second) run is
    the one shared."""
    import asyncio

    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.models.enums import CheckKind, CheckRunStatus, ResultOutcome
    from app.models.instructor import Instructor
    from app.models.manuscript import Manuscript
    from app.models.rubric import Criterion, Rubric
    from app.models.run import CheckResult, CheckRun
    from app.report.service import aggregate_and_score

    async def seed():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            factory = async_sessionmaker(engine, expire_on_commit=False)
            async with factory() as session:
                await session.execute(
                    text(
                        "TRUNCATE share_link, readiness_report, check_result, check_run, "
                        "criterion, rubric, manuscript, instructor RESTART IDENTITY CASCADE"
                    )
                )
                owner = Instructor(
                    email="prof2@tip.edu.ph",
                    display_name="Prof",
                    password_hash=hash_password("s3cret!"),
                )
                session.add(owner)
                await session.commit()
                manuscript = Manuscript(
                    instructor_id=owner.id, group_label="G-12", file_ref="x.pdf"
                )
                rubric = Rubric(
                    instructor_id=owner.id, title="Format", source_file="r.pdf", is_active=True
                )
                session.add_all([manuscript, rubric])
                await session.commit()
                criterion = Criterion(
                    rubric_id=rubric.id,
                    type="structural",
                    text="Has an abstract",
                    evidence=None,
                    weight=Decimal("100"),
                    position=0,
                )
                session.add(criterion)
                await session.commit()

                # Run 1: an earlier DONE + reported run -- the "previous"
                # run this instructor never shared.
                run1 = CheckRun(manuscript_id=manuscript.id, rubric_id=rubric.id)
                session.add(run1)
                await session.commit()
                session.add(
                    CheckResult(
                        check_run_id=run1.id,
                        criterion_id=criterion.id,
                        kind=CheckKind.structural,
                        outcome=ResultOutcome.failed,
                        score=0.0,
                        detail={"reason": "No abstract found."},
                    )
                )
                run1.status = CheckRunStatus.done
                await session.commit()
                await aggregate_and_score(session, run1.id, commit=True)

                # Run 2: the run actually shared -- one criterion resolved
                # out of escalation, carrying the instructor's own
                # private override reasoning.
                run2 = CheckRun(manuscript_id=manuscript.id, rubric_id=rubric.id)
                session.add(run2)
                await session.commit()
                session.add(
                    CheckResult(
                        check_run_id=run2.id,
                        criterion_id=criterion.id,
                        kind=CheckKind.structural,
                        outcome=ResultOutcome.passed,
                        score=100.0,
                        detail={
                            "resolution": {
                                "type": "mark_pass",
                                "reason": "Verified manually for review testing.",
                                "ai_majority_verdict": "fail",
                            }
                        },
                    )
                )
                run2.status = CheckRunStatus.done
                await session.commit()
                await aggregate_and_score(session, run2.id, commit=True)
                return run2.id
        finally:
            await engine.dispose()

    check_run_id = asyncio.run(seed())
    client.post("/auth/login", json={"email": "prof2@tip.edu.ph", "password": "s3cret!"})
    return client, check_run_id


def test_shared_report_never_leaks_resolution_reasoning_or_a_prior_runs_score(
    logged_in_with_a_resolved_and_prior_run,
):
    """BUG-044 (High): live-reproduces the exact leak and proves the fix.
    Before the fix, `resolution.reason` and `previous_status`/
    `previous_composite_score` were all present in this exact response."""
    client, check_run_id = logged_in_with_a_resolved_and_prior_run

    # Confirm the leak-worthy data is REAL on the authenticated side first
    # -- this test would be meaningless if the seed never produced it.
    authed = client.get(f"/check-runs/{check_run_id}/report").json()
    assert authed["previous_status"] == "not_ready"
    assert authed["results"][0]["resolution"]["reason"] == "Verified manually for review testing."

    client.post(f"/check-runs/{check_run_id}/share", json={})
    token = client.get(f"/check-runs/{check_run_id}/share").json()["token"]

    client.cookies.clear()
    shared = client.get(f"/shared/{token}/report").json()

    assert "resolution" not in shared["report"]["results"][0]
    assert "previous_status" not in shared["report"]
    assert "previous_composite_score" not in shared["report"]
    assert "pending_review_count" not in shared["report"]

    # Belt-and-suspenders: the leaked text must not appear ANYWHERE in the
    # raw response, not just be absent from the specific key it used to
    # live under (guards against it resurfacing under a different key).
    import json as _json

    raw = _json.dumps(shared)
    assert "Verified manually for review testing" not in raw


def test_shared_report_public_schema_is_an_exact_allow_list(
    logged_in_with_a_resolved_and_prior_run,
):
    """The cheapest structural guard available (BUG-044's own
    recommendation): assert the EXACT key set, so a future field added to
    `ReportOut`/`CriterionResultOut` fails this test instead of silently
    reaching an anonymous reader the moment someone reuses that model."""
    client, check_run_id = logged_in_with_a_resolved_and_prior_run
    client.post(f"/check-runs/{check_run_id}/share", json={})
    token = client.get(f"/check-runs/{check_run_id}/share").json()["token"]

    client.cookies.clear()
    shared = client.get(f"/shared/{token}/report").json()

    assert set(shared["report"].keys()) == {
        "check_run_id",
        "panel_assigned",
        "panel_submitted",
        "result_record",
        "system_reading_note",
        # V-081 official sharing: explicit revision fence and NEW-link detail only.
        "assessment_revision",
        "subject",
        "integrity_modules",
        "manuscript_group_label",
        "manuscript_original_filename",
        "rubric_title",
        "status",
        "composite_score",
        "thresholds",
        "reason",
        "flag_deduction",
        "unresolved_high_flag_count",
        "results",
        "decision",
        "decided_at",
        "decision_note",
        "rubric_is_current",
        # BUG-049: deliberately published -- the adviser reading a shared
        # link has no other context to catch a fake-mode fixture finding
        # presented as real.
        "llm_mode",
        # BUG-052: deliberately published -- the adviser needs to know the
        # measuring instrument (the rubric) was flagged too, not just the
        # instructor.
        "rubric_needs_review",
        "rubric_parse_issues",
        # V-069 AC5: the rubric's own RATING, deliberately published too --
        # same transcription-only treatment the instructor's own report
        # view gets, and `None` for the common (non-levelled) case this
        # fixture actually seeds.
        "levelled_rating",
        # V-077: deliberately published -- a count, not an identity, and
        # without it an adviser could read "no reuse found" over an empty
        # Library as a clean result.
        "originality_scope",
        # V-081: public coverage fact only, not private source details.
        "assessment_incomplete",
        "historical_citation_title_unverified",
        "semantic_support_unverified",
        # Public uncertainty only; no source inventory or equation content.
        "historical_native_math_unverified",
        "statistical_check_scope",
        # BUG-676: what each check left out, as codes, page numbers and counts.
        "integrity_coverage",
        # V-099: deliberately published, like `levelled_rating`: each
        # applied rubric's own points and pass mark, with public rows only.
        "rubric_sections",
        # V-099: one sentence naming the rubrics the band is based on; null
        # for a one-rubric check like this one.
        "readiness_basis",
        # V-101: points per Student Outcome, keyed by code with no ids; the
        # untagged count and the note on criteria counted twice.
        "so_rollup",
        "so_untagged_criteria",
        "so_rollup_note",
        # V-101: a dated line when the check's tags were refreshed after
        # the final decision; null otherwise.
        "so_tags_refreshed_note",
    }
    section = shared["report"]["rubric_sections"][0]
    # Keyed by position: the internal rubric id is not published, and
    # neither is the suggested result of unconfirmed automatic points.
    assert set(section.keys()) == {
        "title",
        "kind",
        "position",
        "counts_toward_readiness",
        "panel_max_points",
        "panel_state",
        "panel_points",
        "panel_sheets",
        "panel_assigned",
        "achieved_points",
        "max_points",
        "rating_percent",
        "suggested_points",
        "suggestion_label",
        "rating_basis",
        "rating_basis_label",
        "pass_mark",
        "meets_pass_mark",
        "n_decided",
        "n_levelled",
        "pending_presentation_points",
        "n_presentation_criteria",
        "is_current",
        "needs_review",
        "criteria",
    }
    # A section's rows are the same public rows as the flat list, so the
    # instructor's private resolution cannot be read through a section.
    assert section["criteria"] == shared["report"]["results"]
    assert type(shared["report"]["assessment_incomplete"]) is bool
    for coverage in shared["report"]["integrity_coverage"]:
        assert set(coverage) == {
            "check_kind",
            "coverage_reason",
            "n_pages_not_read",
            "pages_not_read",
            "pages_not_compared",
            "not_compared_from",
            "n_skipped_service",
            "n_skipped_capacity",
            "n_skipped_unreadable",
            "n_references_unverified",
            "n_citation_links_unchecked",
            "n_claims_unchecked",
            "n_images_unchecked",
            "n_tables_unchecked",
            "n_equations_unchecked",
        }
    assert shared["detail_snapshot"] == "current"
    # title_at_check: the title recorded when the check began, kept beside a
    # corrected group title. Group identity, not student or grading data.
    assert set(shared["report"]["subject"]) == {
        "basis",
        "title",
        "member_names",
        "title_at_check",
    }
    assert shared["report"]["subject"]["basis"] == "not_recorded"
    assert type(shared["report"]["historical_native_math_unverified"]) is bool
    assert shared["report"]["statistical_check_scope"] == {
        "state": "not_recorded",
        "unassessed_descriptive_rows": 0,
    }
    assert set(shared["report"]["results"][0].keys()) == {
        "criterion_id",
        "text",
        "type",
        "weight",
        # D-023: the Low/Medium/High importance bucket, deliberately
        # published too -- the adviser reads the same criteria table.
        "weight_importance",
        "kind",
        "outcome",
        "score",
        "basis",
        "anchor",
        "reasoning",
        # Explicitly approved structural observations, including saved headings.
        "rule_facts",
        "rule_scope_unconfirmed",
        "reason",
        "evidence",
        # V-069 AC5: the decided level IS the judgment for a levelled
        # criterion's row -- deliberately published, `None` here since
        # this fixture's rubric has no levelled criteria.
        "level",
        # V-069 (UX review finding, live-reproduced): the bare FACT of
        # being resolved, safe to publish even though the private
        # reasoning (`resolution`, excluded above) isn't -- without this,
        # a hand-resolved criterion had no signal at all on the public
        # view and fell through to "AI-graded."
        "resolved",
        "level_label",
        # V-087: how an automatic grade was chosen and any caution about its
        # evidence, deliberately published to the adviser view. They describe
        # the system's grading, never the instructor's private reasoning.
        "decision_basis",
        "support_caution",
        "support_caution_scope",
        # Whether the quote check finished for this criterion; it only picks
        # which caution sentence is shown, and says nothing private.
        "support_check_incomplete",
        "later_note",
        "agreeing_passes",
        "grading_passes",
    }


def test_new_link_details_are_allowlisted_and_revision_bound(
    logged_in_with_a_done_run,
    api_scratch_url,
):
    import asyncio

    from sqlalchemy import select, update
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.models.enums import CheckKind, FlagSeverity, ResultOutcome
    from app.models.run import CheckResult, Flag, ReadinessReport

    client, run_id = logged_in_with_a_done_run

    async def change(*, revision=False):
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            async with async_sessionmaker(engine, expire_on_commit=False)() as session:
                if revision:
                    await session.execute(
                        update(ReadinessReport)
                        .where(
                            ReadinessReport.check_run_id == run_id,
                        )
                        .values(assessment_revision=ReadinessReport.assessment_revision + 1)
                    )
                else:
                    result = CheckResult(
                        check_run_id=run_id,
                        criterion_id=None,
                        kind=CheckKind.internal_agreement,
                        outcome=ResultOutcome.escalated,
                        score=None,
                        detail={
                            "undetermined": {
                                "count": 1,
                                "compared_count": 2,
                                "pairs": [
                                    {
                                        "intent_text": "The saved objective.",
                                        "intent_anchor": "page 1",
                                        "outcome_text": "The saved result.",
                                        "outcome_anchor": "page 3",
                                        "reason": "PRIVATE_UNDECIDED_REASON_NEVER_SHARED",
                                    }
                                ],
                            }
                        },
                    )
                    session.add(result)
                    await session.flush()
                    session.add(
                        Flag(
                            check_result_id=result.id,
                            severity=FlagSeverity.low,
                            confidence=None,
                            evidence_excerpt="The saved manuscript statement.",
                            page_anchor="page 2",
                            overridden=True,
                            annotation="PRIVATE_ANNOTATION_NEVER_SHARED",
                            override_reason="PRIVATE_DISMISSAL_NEVER_SHARED",
                            detail={
                                "kind": "agreement_contradictory",
                                "reasoning": "The recorded system explanation.",
                                "private_nested": {"comment": "PRIVATE_NESTED_NEVER_SHARED"},
                            },
                        )
                    )
                await session.commit()
                return await session.scalar(
                    select(ReadinessReport.assessment_revision).where(
                        ReadinessReport.check_run_id == run_id,
                    )
                )
        finally:
            await engine.dispose()

    revision = asyncio.run(change())
    token = client.post(f"/check-runs/{run_id}/share", json={}).json()["token"]
    response = client.get(f"/shared/{token}/report")
    assert response.status_code == 200
    body = response.json()
    assert body["detail_snapshot"] == "current"
    assert body["report"]["assessment_revision"] == revision
    assert len(body["finding_details"]) == 1
    assert body["finding_details"][0]["ai_reasoning"] == "The recorded system explanation."
    assert set(body["finding_details"][0]) == {
        "id",
        "ai_verdict_summary",
        "ai_reasoning",
        "agreement_pair",
        "passage_pair",
        "p_value_comparison",
        "citation_metadata_comparison",
        "citation_source_locator",
        "citation_metadata_review_warning",
    }
    assert "PRIVATE_" not in response.text
    assert len(body["report"]["integrity_modules"]) == 4
    agreement = next(
        module
        for module in body["report"]["integrity_modules"]
        if module["check_kind"] == "internal_agreement"
    )
    assert agreement["undetermined"]["pairs"][0]["intent_text"] == "The saved objective."
    # The model's own reasoning never crosses; the adviser gets the fixed line.
    assert (
        agreement["undetermined"]["pairs"][0]["reason"]
        == agreement_scope_copy()["undecided_reason_withheld"]
    )
    asyncio.run(change(revision=True))
    stale = client.get(f"/shared/{token}/report").json()
    assert stale["detail_snapshot"] == "stale"
    assert stale["finding_details"] == []
    # A stale link still says whether each check ran, but only that: the
    # state and a coverage code, never the counts, pairs or statements.
    stale_modules = stale["report"]["integrity_modules"]
    assert len(stale_modules) == 4
    for module in stale_modules:
        assert set(module) == {
            "check_kind",
            "state",
            "undetermined",
            "agreement_scope",
            "coverage_reason",
        }
        assert module["undetermined"] is None
        assert module["agreement_scope"] is None
    assert stale["report"]["subject"]["basis"] == "not_recorded"


@pytest.mark.parametrize("action", ["revoke", "expire"])
def test_public_projection_rechecks_token_after_inflight_database_change(
    logged_in_with_a_done_run,
    api_scratch_url,
    monkeypatch,
    action,
):
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import update
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    import app.share.service as service
    from app.db import sqlalchemy_url
    from app.models.share import ShareLink

    client, run_id = logged_in_with_a_done_run
    token = client.post(f"/check-runs/{run_id}/share", json={}).json()["token"]
    original = service.flags_for_check_run

    async def project_then_change(session, check_run_id):
        flags = await original(session, check_run_id)
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            async with async_sessionmaker(engine)() as other:
                now = datetime.now(UTC)
                values = (
                    {"revoked_at": now}
                    if action == "revoke"
                    else {
                        "expires_at": now - timedelta(seconds=1),
                    }
                )
                await other.execute(
                    update(ShareLink).where(ShareLink.token == token).values(**values)
                )
                await other.commit()
        finally:
            await engine.dispose()
        return flags

    monkeypatch.setattr(service, "flags_for_check_run", project_then_change)
    client.cookies.clear()
    response = client.get(f"/shared/{token}/report")
    assert response.status_code == 410
    assert response.json()["error"]["code"] == "gone"
    assert "finding_details" not in response.text


def test_a_link_saved_before_pair_reasons_were_withheld_still_hides_them(
    logged_in_with_a_done_run, api_scratch_url, monkeypatch
):
    import asyncio

    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    import app.share.service as share_service
    from app.db import sqlalchemy_url
    from app.models.enums import CheckKind, ResultOutcome
    from app.models.run import CheckResult

    client, run_id = logged_in_with_a_done_run

    async def add_pair():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            async with async_sessionmaker(engine, expire_on_commit=False)() as session:
                session.add(
                    CheckResult(
                        check_run_id=run_id,
                        criterion_id=None,
                        kind=CheckKind.internal_agreement,
                        outcome=ResultOutcome.passed,
                        score=None,
                        detail={
                            "undetermined": {
                                "count": 1,
                                "compared_count": 1,
                                "pairs": [
                                    {
                                        "intent_text": "Objective.",
                                        "intent_anchor": "page 1",
                                        "outcome_text": "Result.",
                                        "outcome_anchor": "page 2",
                                        "reason": "PRIVATE_SAVED_BY_AN_OLDER_LINK",
                                    }
                                ],
                            }
                        },
                    )
                )
                await session.commit()
        finally:
            await engine.dispose()

    asyncio.run(add_pair())
    # The link is saved the way it was before the reason was withheld.
    original = share_service.public_modules
    monkeypatch.setattr(share_service, "public_modules", lambda modules: modules)
    token = client.post(f"/check-runs/{run_id}/share", json={}).json()["token"]
    monkeypatch.setattr(share_service, "public_modules", original)
    response = client.get(f"/shared/{token}/report")
    assert response.status_code == 200
    assert response.json()["detail_snapshot"] == "current"
    assert "PRIVATE_SAVED_BY_AN_OLDER_LINK" not in response.text


def test_a_link_shows_a_fixed_pair_reason_and_withholds_the_model_reasoning(
    logged_in_with_a_done_run, api_scratch_url
):
    import asyncio

    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.checks.agreement.cues import load_cues
    from app.db import sqlalchemy_url
    from app.models.enums import CheckKind, ResultOutcome
    from app.models.run import CheckResult

    client, run_id = logged_in_with_a_done_run
    fixed = load_cues().phase_guard_reason

    async def add_pairs():
        engine = create_async_engine(sqlalchemy_url(api_scratch_url))
        try:
            async with async_sessionmaker(engine, expire_on_commit=False)() as session:
                session.add(
                    CheckResult(
                        check_run_id=run_id,
                        criterion_id=None,
                        kind=CheckKind.internal_agreement,
                        outcome=ResultOutcome.passed,
                        score=None,
                        detail={
                            "undetermined": {
                                "count": 2,
                                "compared_count": 1,
                                "locally_unassessed_count": 1,
                                "pairs": [
                                    {
                                        "intent_text": "Objective one.",
                                        "intent_anchor": "page 1",
                                        "outcome_text": "Result one.",
                                        "outcome_anchor": "page 2",
                                        "reason": fixed,
                                        "comparison_method": "phase_guard",
                                    },
                                    {
                                        "intent_text": "Objective two.",
                                        "intent_anchor": "page 1",
                                        "outcome_text": "Result two.",
                                        "outcome_anchor": "page 3",
                                        "reason": "PRIVATE_MODEL_REASONING_TEXT",
                                        "comparison_method": "generation",
                                    },
                                ],
                            }
                        },
                    )
                )
                await session.commit()
        finally:
            await engine.dispose()

    asyncio.run(add_pairs())
    token = client.post(f"/check-runs/{run_id}/share", json={}).json()["token"]
    response = client.get(f"/shared/{token}/report")
    assert response.status_code == 200
    assert "PRIVATE_MODEL_REASONING_TEXT" not in response.text
    agreement = next(
        module
        for module in response.json()["report"]["integrity_modules"]
        if module["check_kind"] == "internal_agreement"
    )
    reasons = [pair["reason"] for pair in agreement["undetermined"]["pairs"]]
    assert reasons == [fixed, agreement_scope_copy()["undecided_reason_withheld"]]
