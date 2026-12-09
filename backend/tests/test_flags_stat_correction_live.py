"""V-105 over HTTP and a real database: POST /flags/{id}/correct-values.

The arithmetic itself is covered without a database in
test_forensics_stat_correction.py; this file proves what a correction does
to the finding, the report, the correction history and the audit log.
"""

import asyncio
import os
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.auth.service as auth_service
from app.auth.security import hash_password
from app.checks.forensics.correction_inputs import SET_ASIDE_REASON
from app.config import get_settings
from app.db import sqlalchemy_url
from app.models.audit import AuditLog
from app.models.enums import CheckKind, CheckRunStatus, FlagSeverity, ResultOutcome
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckResult, CheckRun, Flag, FlagStatCorrection
from app.report.service import aggregate_and_score
from tests.judgment_lift import lifted_instructor_judgment  # noqa: F401

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = [live, pytest.mark.usefixtures("lifted_instructor_judgment")]

SCRATCH_DB = "veridical_statcorrectiontest"
PASSWORD = "s3cret!"

GRIM = {
    "kind": "grim_inconsistent",
    "reason": "The reported mean (5.19) appears mathematically inconsistent with the sample "
    "size (n = 28), possible rounding error or typo. No integer combination of 28 responses "
    "averages to 5.19 at the reported precision.",
    "n": 28,
    "mean": 5.19,
    "mean_precision": 2,
}
GRIMMER = {
    "kind": "grimmer_inconsistent",
    "reason": "The reported standard deviation (2.47) appears mathematically inconsistent.",
    "n": 18,
    "mean": 3.44,
    "sd": 2.47,
    "mean_precision": 2,
    "sd_precision": 2,
}
P_VALUE = {
    "kind": "p_value_decision_error",
    "reason": "The reported p-value (= 0.500) differs from the recalculated value (0.036).",
    "reported_p": 0.5,
    "computed_p": 0.0362,
    "reported_p_display": "= 0.500",
    "computed_p_display": "≈ 0.036",
    "test_type": "t",
    "test_value_display": "2.20",
    "df1": None,
    "df2": 28.0,
    "one_tailed_in_text": False,
}
PERCENT = {
    "kind": "percentage_sum_off",
    "reason": "The percentages in this table sum to 95.0%, not 100%.",
    "total": 95.0,
    "tolerance": 1.0,
    "parts": [{"label": "Male", "value": 45.0}, {"label": "Female", "value": 50.0}],
}
# (name, severity, excerpt, detail) for the statistics findings of one run.
STAT_FLAGS = [
    ("grim", FlagSeverity.med, "n=28, M=5.19", GRIM),
    ("grimmer", FlagSeverity.med, "n=18, M=3.44, SD=2.47", GRIMMER),
    ("p_value", FlagSeverity.high, "t(28) = 2.20, p = .500", P_VALUE),
    ("percent", FlagSeverity.low, "Male: 45%, Female: 50%", PERCENT),
    # Part of the source was left out, so the test's tail could not be read.
    (
        "p_tail",
        FlagSeverity.high,
        "t(28) = 2.20, p = .500",
        {**P_VALUE, "tail_context_complete": False, "one_tailed_computed_p": 0.0181},
    ),
    # Saved without the inputs its check needs: nothing to recheck from.
    ("sprite", FlagSeverity.low, "n=20, M=3.10, SD=0.20", {"kind": "sprite_no_distribution"}),
]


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
    get_settings.cache_clear()
    db._engine = None
    auth_service._rate_limiter = None
    from app.main import app

    with TestClient(app) as c:
        yield c
    db._engine = None
    auth_service._rate_limiter = None


def _in_db(url, work):
    """Run one coroutine against the scratch database in its own session."""

    async def run():
        engine = create_async_engine(sqlalchemy_url(url))
        try:
            async with async_sessionmaker(engine, expire_on_commit=False)() as session:
                return await work(session)
        finally:
            await engine.dispose()

    return asyncio.run(run())


async def _seed_run(session, instructor, label):
    manuscript = Manuscript(instructor_id=instructor.id, group_label=label, file_ref="x.pdf")
    rubric = Rubric(instructor_id=instructor.id, title="Format", source_file="r.pdf")
    session.add_all([manuscript, rubric])
    await session.commit()
    check_run = CheckRun(
        manuscript_id=manuscript.id, rubric_id=rubric.id, status=CheckRunStatus.done
    )
    session.add(check_run)
    await session.commit()
    # One fully met criterion, so the report has a score for a finding to move.
    criterion = Criterion(
        rubric_id=rubric.id, type="structural", text="C", weight=Decimal("100"), position=0
    )
    session.add(criterion)
    await session.commit()
    met = CheckResult(
        check_run_id=check_run.id,
        criterion_id=criterion.id,
        kind=CheckKind.structural,
        outcome=ResultOutcome.passed,
        score=100.0,
        detail={"basis": "deterministic"},
    )
    statistics = CheckResult(
        check_run_id=check_run.id,
        criterion_id=None,
        kind=CheckKind.statistical_forensics,
        outcome=ResultOutcome.failed,
        score=None,
        detail={"basis": "deterministic"},
    )
    citations = CheckResult(
        check_run_id=check_run.id,
        criterion_id=None,
        kind=CheckKind.citation_integrity,
        outcome=ResultOutcome.failed,
        score=None,
        detail={"basis": "external-api"},
    )
    session.add_all([met, statistics, citations])
    await session.commit()
    ids = {"run": check_run.id}
    for name, severity, excerpt, detail in STAT_FLAGS:
        flag = Flag(
            check_result_id=statistics.id,
            severity=severity,
            evidence_excerpt=excerpt,
            page_anchor="p. 41",
            detail=detail,
        )
        session.add(flag)
        await session.commit()
        ids[name] = flag.id
    citation = Flag(
        check_result_id=citations.id,
        severity=FlagSeverity.med,
        evidence_excerpt="Some claim.",
        page_anchor="p. 12",
        detail={"kind": "unverifiable_not_found", "reason": "No record was found."},
    )
    session.add(citation)
    await session.commit()
    ids["citation"] = citation.id
    await aggregate_and_score(session, check_run.id, commit=True)
    return ids


@pytest.fixture()
def seeded(client, api_scratch_url):
    """Two identical runs for one instructor (to compare a correction with a
    manual dismissal), one run for another instructor, first one logged in."""

    async def seed(session):
        await session.execute(
            text(
                "TRUNCATE audit_log, flag, readiness_report, check_result, "
                "check_run, rubric, manuscript, instructor RESTART IDENTITY CASCADE"
            )
        )
        owner = Instructor(
            email="stats@tip.edu.ph",
            display_name="Stats Prof",
            password_hash=hash_password(PASSWORD),
        )
        other = Instructor(
            email="other@tip.edu.ph",
            display_name="Other Prof",
            password_hash=hash_password(PASSWORD),
        )
        session.add_all([owner, other])
        await session.commit()
        return {
            "owner_id": owner.id,
            "a": await _seed_run(session, owner, "G-1"),
            "b": await _seed_run(session, owner, "G-2"),
            "foreign": await _seed_run(session, other, "G-9"),
        }

    ids = _in_db(api_scratch_url, seed)
    assert (
        client.post(
            "/auth/login", json={"email": "stats@tip.edu.ph", "password": PASSWORD}
        ).status_code
        == 200
    )
    return client, ids


def _revision(client, flag_id):
    return client.get(f"/flags/{flag_id}").json()["assessment_revision"]


def _reading(client, flag_id):
    """The finding's values as read, the way a form would be filled in."""
    stat_values = client.get(f"/flags/{flag_id}").json()["stat_values"]
    return {field["key"]: field["value"] for field in (stat_values or {}).get("fields", [])}


def _correct(client, flag_id, changed, **extra):
    """Send the full value set: the reading, with some values changed."""
    return client.post(
        f"/flags/{flag_id}/correct-values",
        json={
            "values": {**_reading(client, flag_id), **changed},
            "expected_revision": _revision(client, flag_id),
            **extra,
        },
    )


def _corrections(url, flag_id):
    async def read(session):
        return list(
            await session.scalars(
                select(FlagStatCorrection)
                .where(FlagStatCorrection.flag_id == flag_id)
                .order_by(FlagStatCorrection.id)
            )
        )

    return _in_db(url, read)


def _audit(url, run_id):
    async def read(session):
        rows = await session.scalars(
            select(AuditLog).where(AuditLog.check_run_id == run_id).order_by(AuditLog.id)
        )
        # Every rescore also logs its verdict; only the finding's own events here.
        return [(row.event_type, row.payload) for row in rows if row.event_type.startswith("flag_")]

    return _in_db(url, read)


def _flag_row(url, flag_id):
    async def read(session):
        return await session.get(Flag, flag_id)

    return _in_db(url, read)


def _report(client, run_id):
    response = client.get(f"/check-runs/{run_id}/report")
    assert response.status_code == 200, response.text
    return response.json()


def _readiness(report):
    """What a report says about readiness, without the run's own identity."""
    return {
        "status": report["status"],
        "composite_score": report["composite_score"],
        "reason": report["reason"],
        "modules": [
            {key: value for key, value in module.items() if "id" not in key}
            for module in report["integrity_modules"]
        ],
    }


def test_a_statistics_finding_shows_the_values_it_was_checked_with(seeded):
    client, ids = seeded
    body = client.get(f"/flags/{ids['a']['grim']}").json()
    assert body["stat_values"] == {
        "kind": "grim_inconsistent",
        "fields": [
            {
                "key": "n",
                "label": "Sample size (n)",
                "value": 28,
                "value_type": "integer",
                "minimum": 1.0,
                "maximum": float(get_settings().forensics_grimmer_max_observations),
                "exclusive_minimum": False,
            },
            {
                "key": "mean",
                "label": "Mean",
                "value": 5.19,
                "value_type": "number",
                "minimum": -1000000000.0,
                "maximum": 1000000000.0,
                "exclusive_minimum": False,
            },
            {
                "key": "mean_precision",
                "label": "Decimal places printed for the mean",
                "value": 2,
                "value_type": "integer",
                "minimum": 0.0,
                "maximum": 6.0,
                "exclusive_minimum": False,
            },
        ],
        "correction_count": 0,
        "latest_correction": None,
    }
    # Nothing to correct on a statistics finding without stored inputs, or on
    # a finding of another check.
    assert client.get(f"/flags/{ids['a']['sprite']}").json()["stat_values"] is None
    assert client.get(f"/flags/{ids['a']['citation']}").json()["stat_values"] is None


def test_consistent_values_set_the_finding_aside_like_a_manual_dismissal(seeded, api_scratch_url):
    client, ids = seeded
    flag_id = ids["a"]["grim"]
    before = _report(client, ids["a"]["run"])
    revision = _revision(client, flag_id)

    response = _correct(client, flag_id, {"mean": 5.21}, note="  Table 4 prints 5.21.  ")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["overridden"] is True
    assert body["override_reason"] == SET_ASIDE_REASON
    assert body["assessment_revision"] == revision + 1
    latest = body["stat_values"]["latest_correction"]
    assert latest["values"] == {"n": 28, "mean": 5.21, "mean_precision": 2}
    assert latest["note"] == "Table 4 prints 5.21."
    assert latest["result"]["state"] == "consistent"
    assert latest["result"]["kind"] is None
    assert latest["result"]["set_aside"] is True and latest["result"]["reopened"] is False
    assert latest["result"]["arithmetic"] == {"n": 28, "mean": 5.21, "mean_precision": 2}
    assert body["stat_values"]["correction_count"] == 1

    # The original reading is still what the finding shows and stores.
    assert [field["value"] for field in body["stat_values"]["fields"]] == [28, 5.19, 2]
    assert _flag_row(api_scratch_url, flag_id).detail == GRIM
    [row] = _corrections(api_scratch_url, flag_id)
    assert row.original_values == {"n": 28, "mean": 5.19, "mean_precision": 2}
    assert row.instructor_id == ids["owner_id"]

    # Readiness is exactly what dismissing the same finding by hand gives.
    manual = client.post(
        f"/flags/{ids['b']['grim']}/override",
        json={"reason": "Misread.", "expected_revision": _revision(client, ids["b"]["grim"])},
    )
    assert manual.status_code == 200
    assert _readiness(body["report"]) == _readiness(manual.json()["report"])
    assert _readiness(body["report"]) != _readiness(before)


@pytest.mark.parametrize(
    ("name", "values", "state", "kind", "arithmetic"),
    [
        (
            "grimmer",
            {"n": 28, "mean": 5.21, "sd": 1.6, "sd_precision": 1},
            "consistent",
            None,
            None,
        ),
        ("grimmer", {"sd": 2.46}, "still_inconsistent", "grimmer_inconsistent", None),
        ("p_value", {"p_value": 0.036}, "consistent", None, None),
        (
            "p_value",
            {"p_value": 0.05, "p_value_precision": 2},
            "still_inconsistent",
            "p_value_mismatch",
            None,
        ),
        (
            "percent",
            {"part_2": 55},
            "consistent",
            None,
            {"total": 100.0, "tolerance": 1.0, "whole": 100.0},
        ),
        (
            "percent",
            {"part_2": 60},
            "still_inconsistent",
            "percentage_sum_off",
            {"total": 105.0, "tolerance": 1.0, "whole": 100.0},
        ),
    ],
)
def test_each_kind_is_rechecked_with_its_own_check(seeded, name, values, state, kind, arithmetic):
    client, ids = seeded
    response = _correct(client, ids["a"][name], values)
    assert response.status_code == 200, response.text
    body = response.json()
    result = body["stat_values"]["latest_correction"]["result"]
    assert (result["state"], result["kind"]) == (state, kind)
    assert body["overridden"] is (state == "consistent")
    if arithmetic is not None:
        assert result["arithmetic"] == arithmetic


def test_values_that_stay_inconsistent_keep_the_finding_open(seeded):
    client, ids = seeded
    flag_id = ids["a"]["grim"]
    open_report = _readiness(_report(client, ids["a"]["run"]))
    response = _correct(client, flag_id, {"n": 25})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["overridden"] is False and body["override_reason"] is None
    result = body["stat_values"]["latest_correction"]["result"]
    assert (result["state"], result["kind"]) == ("still_inconsistent", "grim_inconsistent")
    # The arithmetic shown is for the corrected values, not the first reading.
    assert result["arithmetic"] == {"n": 25, "mean": 5.19, "mean_precision": 2}
    assert "n = 25" in result["summary"]
    assert "possible rounding error or typo" in result["summary"]
    assert result["set_aside"] is False and result["reopened"] is False
    assert _readiness(body["report"]) == open_report


def test_a_later_correction_supersedes_and_history_is_kept_in_order(seeded, api_scratch_url):
    client, ids = seeded
    flag_id, run_id = ids["a"]["grim"], ids["a"]["run"]

    first = _correct(client, flag_id, {"mean": 5.21}).json()
    assert first["overridden"] is True

    # The instructor finds the first correction was itself wrong.
    second = _correct(client, flag_id, {"n": 25}, note="n is 25, mean was right.").json()
    assert second["overridden"] is False and second["override_reason"] is None
    result = second["stat_values"]["latest_correction"]["result"]
    assert result["state"] == "still_inconsistent" and result["reopened"] is True
    assert second["stat_values"]["correction_count"] == 2
    # The full set sent is what is stored: the mean is the reading again.
    assert second["stat_values"]["latest_correction"]["values"]["mean"] == 5.19

    # Sending what is already in force is refused; nothing is added.
    repeat = _correct(client, flag_id, {"n": 25})
    assert repeat.status_code == 422
    assert repeat.json()["error"]["code"] == "stat_correction_invalid"

    third = _correct(client, flag_id, {"n": 28}).json()
    restored = third["stat_values"]["latest_correction"]["result"]
    assert restored["state"] == "original_restored" and restored["kind"] == "grim_inconsistent"
    assert GRIM["reason"] in restored["summary"]
    assert third["overridden"] is False

    rows = _corrections(api_scratch_url, flag_id)
    assert [row.values["n"] for row in rows] == [28, 25, 28]
    assert [row.values["mean"] for row in rows] == [5.21, 5.19, 5.19]
    assert [row.result["state"] for row in rows] == [
        "consistent",
        "still_inconsistent",
        "original_restored",
    ]
    assert [row.id for row in rows] == sorted(row.id for row in rows)
    assert all(row.original_values == {"n": 28, "mean": 5.19, "mean_precision": 2} for row in rows)
    assert rows[1].note == "n is 25, mean was right."

    events = [event for event, _ in _audit(api_scratch_url, run_id)]
    assert events == [
        "flag_overridden",
        "flag_values_corrected",
        "flag_reopened_by_correction",
        "flag_values_corrected",
        "flag_values_corrected",
    ]


def test_every_correction_is_audited_with_numbers_and_no_manuscript_text(seeded, api_scratch_url):
    client, ids = seeded
    flag_id, run_id = ids["a"]["percent"], ids["a"]["run"]
    revision = _revision(client, flag_id)
    assert _correct(client, flag_id, {"part_2": 55}, note="Checked Table 2.").status_code == 200
    [row] = _corrections(api_scratch_url, flag_id)

    dismissed, corrected = _audit(api_scratch_url, run_id)
    assert dismissed[0] == "flag_overridden"
    assert dismissed[1]["reason"] == SET_ASIDE_REASON
    assert dismissed[1]["stat_correction_id"] == row.id
    assert corrected[0] == "flag_values_corrected"
    assert corrected[1] == {
        "flag_id": flag_id,
        "check_result_id": _flag_row(api_scratch_url, flag_id).check_result_id,
        "instructor_id": ids["owner_id"],
        "actor_id": ids["owner_id"],
        "actor_role": "instructor",
        "finding_kind": "percentage_sum_off",
        "original_values": {"part_1": 45.0, "part_2": 50.0},
        "values": {"part_1": 45.0, "part_2": 55.0},
        "result": {
            "state": "consistent",
            "kind": None,
            "arithmetic": {"total": 100.0, "tolerance": 1.0, "whole": 100.0},
        },
        "set_aside": True,
        "reopened": False,
        "note": "Checked Table 2.",
        "policy_version": "stat_correction_v1",
        "assessment_revision_before": revision,
        "assessment_revision": revision + 1,
        "stat_correction_id": row.id,
    }
    # Row labels and the excerpt come from the manuscript; neither is logged.
    assert "Male" not in str(corrected[1]) and "Female" not in str(corrected[1])


def test_a_dismissal_the_instructor_wrote_is_never_replaced_or_withdrawn(seeded):
    client, ids = seeded
    flag_id = ids["a"]["grim"]
    reason = "The adviser confirmed the scale is not integer."
    client.post(
        f"/flags/{flag_id}/override",
        json={"reason": reason, "expected_revision": _revision(client, flag_id)},
    )
    consistent = _correct(client, flag_id, {"mean": 5.21}).json()
    assert (consistent["overridden"], consistent["override_reason"]) == (True, reason)
    assert consistent["stat_values"]["latest_correction"]["result"]["set_aside"] is False
    still = _correct(client, flag_id, {"n": 25}).json()
    assert (still["overridden"], still["override_reason"]) == (True, reason)
    assert still["stat_values"]["latest_correction"]["result"]["reopened"] is False


def _rejected(response, code, status):
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    return response.json()["error"]


def _raw_body(client, flag_id, key, token):
    """A request body with one value written exactly as given, so that tokens
    a JSON library would refuse to produce (NaN, 1e999) can be sent."""
    import json

    values = {name: json.dumps(value) for name, value in _reading(client, flag_id).items()}
    values[key] = token
    body = ", ".join(f"{json.dumps(name)}: {text}" for name, text in values.items())
    return f'{{"values": {{{body}}}, "expected_revision": {_revision(client, flag_id)}}}'


LONG_KEY = "k" * 5000


@pytest.mark.parametrize(
    ("name", "key", "token", "field"),
    [
        ("grim", "mean", "NaN", "mean"),
        ("grim", "mean", "Infinity", "mean"),
        ("grim", "mean", "-Infinity", "mean"),
        ("grim", "mean", "1e999", "mean"),
        ("grim", "mean", "1" + "0" * 400, "mean"),
        ("grim", "n", "1" + "0" * 400, "n"),
        ("grim", "n", "-5", "n"),
        ("grim", "n", "27.5", "n"),
        ("grim", "sd", "1.2", "sd"),
        ("grim", LONG_KEY, "1", "k" * 40 + "..."),
        ("p_value", "p_value", "1.5", "p_value"),
        ("p_value", "p_value", "-0.2", "p_value"),
        ("percent", "part_1", "250", "part_1"),
    ],
)
def test_an_unusable_value_is_refused_with_a_typed_error(
    seeded, api_scratch_url, name, key, token, field
):
    client, ids = seeded
    flag_id = ids["a"][name]
    revision = _revision(client, flag_id)
    response = client.post(
        f"/flags/{flag_id}/correct-values",
        content=_raw_body(client, flag_id, key, token),
        headers={"content-type": "application/json"},
    )
    error = _rejected(response, "stat_correction_invalid", 422)
    assert [entry["field"] for entry in error["details"]["fields"]] == [field]
    assert LONG_KEY not in response.text
    # Nothing saved, nothing changed.
    assert _corrections(api_scratch_url, flag_id) == []
    assert _audit(api_scratch_url, ids["a"]["run"]) == []
    assert _revision(client, flag_id) == revision
    assert client.get(f"/flags/{flag_id}").json()["overridden"] is False


def test_a_number_too_long_to_read_is_a_client_error_not_a_crash(seeded, api_scratch_url):
    client, ids = seeded
    flag_id = ids["a"]["grim"]
    response = client.post(
        f"/flags/{flag_id}/correct-values",
        content=_raw_body(client, flag_id, "n", "1" + "0" * 6000),
        headers={"content-type": "application/json"},
    )
    assert 400 <= response.status_code < 500, response.status_code
    assert _corrections(api_scratch_url, flag_id) == []


def test_a_partial_value_set_is_refused_and_names_what_is_missing(seeded, api_scratch_url):
    client, ids = seeded
    flag_id = ids["a"]["grim"]
    response = client.post(
        f"/flags/{flag_id}/correct-values",
        json={"values": {"mean": 5.21}, "expected_revision": _revision(client, flag_id)},
    )
    error = _rejected(response, "stat_correction_invalid", 422)
    assert [entry["field"] for entry in error["details"]["fields"]] == ["n", "mean_precision"]
    assert all("missing" in entry["message"] for entry in error["details"]["fields"])
    assert _corrections(api_scratch_url, flag_id) == []
    assert client.get(f"/flags/{flag_id}").json()["overridden"] is False


def test_a_correction_never_undoes_the_instructors_own_confirmation(seeded, api_scratch_url):
    client, ids = seeded
    flag_id, run_id = ids["a"]["grim"], ids["a"]["run"]
    confirmed = client.post(
        f"/flags/{flag_id}/confirm-finding",
        json={"note": "Checked with the group.", "expected_revision": _revision(client, flag_id)},
    ).json()
    assert confirmed["finding_confirmed"] is True
    counted = _readiness(confirmed["report"])

    body = _correct(client, flag_id, {"mean": 5.21}).json()
    # The recheck is recorded and says the values are consistent ...
    result = body["stat_values"]["latest_correction"]["result"]
    assert result["state"] == "consistent" and result["set_aside"] is False
    # ... but the confirmation, its note and its time are the instructor's.
    assert (body["overridden"], body["override_reason"]) == (False, None)
    assert body["finding_confirmed"] is True
    assert body["finding_confirm_note"] == "Checked with the group."
    assert body["finding_confirmed_at"] == confirmed["finding_confirmed_at"]
    assert _readiness(body["report"]) == counted
    events = [event for event, _ in _audit(api_scratch_url, run_id)]
    assert events == ["flag_finding_confirmed", "flag_values_corrected"]
    assert _audit(api_scratch_url, run_id)[-1][1]["set_aside"] is False

    # The decision stays theirs: dismissing afterwards works as always.
    dismissed = client.post(
        f"/flags/{flag_id}/override",
        json={
            "reason": "Misread, see correction.",
            "expected_revision": _revision(client, flag_id),
        },
    )
    assert dismissed.status_code == 200 and dismissed.json()["overridden"] is True


def test_a_finding_with_unread_tail_context_is_rechecked_under_both_tails(seeded):
    client, ids = seeded
    # t(28) = 2.20: two-tailed p = .036, one-tailed p = .018.
    still = _correct(client, ids["a"]["p_tail"], {"p_value": 0.3}).json()
    result = still["stat_values"]["latest_correction"]["result"]
    assert result["state"] == "still_inconsistent" and still["overridden"] is False
    assert abs(result["arithmetic"]["computed_p"] - 0.0362) < 5e-5
    assert abs(result["arithmetic"]["one_tailed_computed_p"] - 0.0181) < 5e-5
    assert "one-tailed recalculation" in result["summary"]

    # Matching only a one-tailed reading is not a finding when the tail could
    # not be read, and the wording says which reading it matched.
    one_tailed = _correct(client, ids["a"]["p_tail"], {"p_value": 0.018}).json()
    result = one_tailed["stat_values"]["latest_correction"]["result"]
    assert result["state"] == "consistent" and one_tailed["overridden"] is True
    assert "one-tailed recalculation" in result["summary"]
    assert "could not be fully checked" in result["summary"]

    two_tailed = _correct(client, ids["b"]["p_tail"], {"p_value": 0.036}).json()
    result = two_tailed["stat_values"]["latest_correction"]["result"]
    assert result["state"] == "consistent"
    assert "one-tailed" not in result["summary"]


def test_values_beyond_the_sd_work_limit_come_back_not_rechecked(
    seeded, api_scratch_url, monkeypatch
):
    client, ids = seeded
    flag_id = ids["a"]["grimmer"]
    monkeypatch.setenv("FORENSICS_GRIMMER_MAX_CANDIDATE_MEANS", "1")
    get_settings.cache_clear()
    # A mean printed without decimals leaves many possible totals to try.
    response = _correct(client, flag_id, {"n": 500, "mean": 3, "mean_precision": 0})
    assert response.status_code == 200, response.text
    body = response.json()
    result = body["stat_values"]["latest_correction"]["result"]
    assert result["state"] == "not_rechecked" and result["kind"] == "grimmer_inconsistent"
    assert result["arithmetic"]["unassessed_reason"] == "candidate_mean_work_limit"
    assert result["set_aside"] is False
    # Not rechecked is not consistent: the finding stays open and counted.
    assert body["overridden"] is False
    [row] = _corrections(api_scratch_url, flag_id)
    assert row.result["state"] == "not_rechecked"


def test_a_different_remaining_inconsistency_keeps_its_original_severity(seeded):
    client, ids = seeded
    flag_id = ids["a"]["p_value"]
    before = _readiness(_report(client, ids["a"]["run"]))
    body = _correct(client, flag_id, {"p_value": 0.05, "p_value_precision": 2}).json()
    result = body["stat_values"]["latest_correction"]["result"]
    assert result["kind"] == "p_value_mismatch"
    assert "original severity" in result["severity_note"]
    # Scoring is untouched: still the high severity it was first given.
    assert body["severity"] == "high"
    assert _readiness(body["report"]) == before
    same_kind = _correct(client, ids["a"]["grim"], {"n": 25}).json()
    assert same_kind["stat_values"]["latest_correction"]["result"]["severity_note"] is None


@pytest.mark.parametrize(
    "body",
    [
        {"values": {"mean": "5.21"}, "expected_revision": 0},
        {"values": {"mean": True}, "expected_revision": 0},
        {"values": {"mean": None}, "expected_revision": 0},
        {"values": {}, "expected_revision": 0},
        {"values": [5.21], "expected_revision": 0},
        {"values": {"mean": 5.21}},
        {"values": {"mean": 5.21}, "expected_revision": 0, "reason": "not a field"},
        {"values": {f"part_{i}": 1 for i in range(200)}, "expected_revision": 0},
        {"values": {"mean": 5.21}, "expected_revision": 0, "note": "x" * 5000},
    ],
)
def test_a_malformed_request_is_refused_before_anything_runs(seeded, api_scratch_url, body):
    client, ids = seeded
    response = client.post(f"/flags/{ids['a']['grim']}/correct-values", json=body)
    assert response.status_code == 422
    assert _corrections(api_scratch_url, ids["a"]["grim"]) == []


@pytest.mark.parametrize("name", ["citation", "sprite"])
def test_a_finding_with_nothing_to_correct_is_refused_clearly(seeded, api_scratch_url, name):
    client, ids = seeded
    response = _correct(client, ids["a"][name], {"mean": 5.21})
    error = _rejected(response, "stat_correction_unavailable", 409)
    assert "no values that can be corrected" in error["message"]
    assert _corrections(api_scratch_url, ids["a"][name]) == []


def test_another_instructors_finding_is_not_found(seeded, api_scratch_url):
    client, ids = seeded
    foreign = ids["foreign"]["grim"]
    assert client.get(f"/flags/{foreign}").status_code == 404
    response = client.post(
        f"/flags/{foreign}/correct-values",
        json={"values": {"mean": 5.21}, "expected_revision": 0},
    )
    _rejected(response, "not_found", 404)
    assert _corrections(api_scratch_url, foreign) == []
    assert _flag_row(api_scratch_url, foreign).overridden is False
    missing = client.post(
        "/flags/999999/correct-values", json={"values": {"mean": 5.21}, "expected_revision": 0}
    )
    assert missing.status_code == 404


def test_correcting_requires_a_session(client):
    response = client.post(
        "/flags/1/correct-values", json={"values": {"mean": 5.21}, "expected_revision": 0}
    )
    assert response.status_code == 401


def test_a_stale_revision_is_refused_and_nothing_is_saved(seeded, api_scratch_url):
    client, ids = seeded
    flag_id = ids["a"]["grim"]
    response = client.post(
        f"/flags/{flag_id}/correct-values",
        json={"values": {"mean": 5.21}, "expected_revision": _revision(client, flag_id) + 7},
    )
    _rejected(response, "conflict", 409)
    assert _corrections(api_scratch_url, flag_id) == []


def test_a_saved_correction_cannot_be_rewritten(seeded, api_scratch_url):
    client, ids = seeded
    flag_id = ids["a"]["grim"]
    assert _correct(client, flag_id, {"mean": 5.21}).status_code == 200

    async def rewrite(session):
        await session.execute(
            text("UPDATE flag_stat_correction SET note = 'rewritten' WHERE flag_id = :flag"),
            {"flag": flag_id},
        )

    with pytest.raises(DBAPIError, match="append-only"):
        _in_db(api_scratch_url, rewrite)

    # Removing the finding (with its manuscript) still removes its corrections.
    async def remove(session):
        await session.execute(text("DELETE FROM flag WHERE id = :flag"), {"flag": flag_id})
        await session.commit()

    _in_db(api_scratch_url, remove)
    assert _corrections(api_scratch_url, flag_id) == []
