"""V-103: panel assignment, pre-filled score sheets, the instructor's
comparison and the panelist's read-only review, through the HTTP surface.
Needs a live Postgres (same convention as test_comments_live.py).

Accounts, groups, rubrics and stored results are written straight to the
database, so these tests do not depend on uploads, grading or sign-in.
"""

import asyncio
import os
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from app import ratelimit
from app.config import get_settings
from app.main import app as veridical_app
from tests.test_ingest_pdf import PdfBuilder

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

# The process id keeps two runs on one Postgres server apart.
SCRATCH_DB = f"veridical_v103_paneltest_{os.getpid()}"
# Words that belong to people and must never reach a panelist or the audit.
DECISION_NOTE = "decision-note-sentinel-4417"
OVERRIDE_REASON = "override-reason-sentinel-9032"
OTHER_COMMENT = "other-panelist-comment-sentinel-2210"
SECRET_GROUP_LABEL = "matched-group-sentinel-5521"

LEVELS = [
    {"level": 1, "name": "Beginning", "descriptor": "Little of it.", "points": 1},
    {"level": 2, "name": "Developing", "descriptor": "Some of it.", "points": 2},
    {"level": 3, "name": "Proficient", "descriptor": "Most of it.", "points": 3},
    {"level": 4, "name": "Exemplary", "descriptor": "All of it.", "points": 4},
]


def _level(name: str) -> dict:
    match = next(level for level in LEVELS if level["name"] == name)
    return {
        "name": name,
        "ordinal": match["level"],
        "points": float(match["points"]),
        "max_points": 4.0,
    }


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


async def _seed(url: str, tmp_path, settings) -> dict:
    """Instructors A and B; A's panelists P1, P2, P3 and a switched-off one;
    B's panelist Q. A's groups G1 and G2, B's group GB. Run 1 (G1, done)
    applies two rubrics: R1 with a decided paper criterion, an escalated one,
    a presentation one and a pass/fail one; R2 with a paper criterion the
    instructor re-graded and a presentation one. Also an unfinished run in G1,
    a done run in G2 and a done run of B's."""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.ingest.pdf import extract_document as extract_pdf
    from app.ingest.service import _write_raw_store, raw_store_path
    from app.models.enums import (
        AccountRole,
        CheckKind,
        CheckRunStatus,
        CriterionScope,
        FlagSeverity,
        ResultOutcome,
        RubricKind,
    )
    from app.models.group import Group
    from app.models.instructor import Instructor
    from app.models.manuscript import Manuscript
    from app.models.rubric import Criterion, Rubric
    from app.models.run import CheckResult, CheckRun, CheckRunRubric, Flag
    from app.models.session import Session
    from app.report.service import aggregate_and_score

    engine = create_async_engine(sqlalchemy_url(url))
    try:
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as session:
            await session.execute(
                text(
                    "TRUNCATE panel_sheet_entry, panel_sheet, panel_assignment, "
                    "manuscript_comment, audit_log, share_link, readiness_report, flag, "
                    "check_result, check_run_rubric, check_run, criterion, rubric, manuscript, "
                    "group_member, manuscript_group, session, account_invite, instructor "
                    "RESTART IDENTITY CASCADE"
                )
            )
            prof_a = Instructor(email="a@tip.edu.ph", display_name="Prof A", password_hash="x")
            prof_b = Instructor(email="b@tip.edu.ph", display_name="Prof B", password_hash="x")
            session.add_all([prof_a, prof_b])
            await session.commit()

            def panelist(email, name, owner, *, off=False):
                return Instructor(
                    email=email,
                    display_name=name,
                    password_hash="x",
                    role=AccountRole.panelist,
                    created_by_instructor_id=owner.id,
                    deactivated_at=datetime.now(UTC) if off else None,
                )

            p1 = panelist("p1@tip.edu.ph", "Dr. One", prof_a)
            p2 = panelist("p2@tip.edu.ph", "Dr. Two", prof_a)
            p3 = panelist("p3@tip.edu.ph", "Dr. Three", prof_a)
            p_off = panelist("off@tip.edu.ph", "Dr. Off", prof_a, off=True)
            q = panelist("q@tip.edu.ph", "Dr. Q", prof_b)
            session.add_all([p1, p2, p3, p_off, q])
            await session.commit()
            expires = datetime.now(UTC) + timedelta(hours=1)
            for account in (prof_a, prof_b, p1, p2, p3, q):
                session.add(
                    Session(
                        token=f"session-{account.id}", instructor_id=account.id, expires_at=expires
                    )
                )
            groups = {
                "g1": Group(instructor_id=prof_a.id, name="Group One", name_normalized="group one"),
                "g2": Group(instructor_id=prof_a.id, name="Group Two", name_normalized="group two"),
                "gb": Group(instructor_id=prof_b.id, name="Group B", name_normalized="group b"),
            }
            session.add_all(groups.values())
            await session.commit()

            builder = PdfBuilder()
            builder.new_page().line("CHAPTER 1 INTRODUCTION", bold=True)
            builder.line("The first page of the manuscript.")
            pdf_path = builder.save(tmp_path / "thesis.pdf")
            manuscripts = {
                "m1": Manuscript(
                    instructor_id=prof_a.id,
                    group_label="Group One",
                    group_id=groups["g1"].id,
                    file_ref=str(pdf_path),
                    original_filename="one.pdf",
                ),
                "m2": Manuscript(
                    instructor_id=prof_a.id,
                    group_label="Group Two",
                    group_id=groups["g2"].id,
                    file_ref=str(pdf_path),
                    original_filename="two.pdf",
                ),
                "mb": Manuscript(
                    instructor_id=prof_b.id,
                    group_label="Group B",
                    group_id=groups["gb"].id,
                    file_ref=str(pdf_path),
                    original_filename="b.pdf",
                ),
            }
            r1 = Rubric(instructor_id=prof_a.id, title="Paper rubric", is_active=True)
            r2 = Rubric(
                instructor_id=prof_a.id,
                title="Outcomes rubric",
                is_active=True,
                kind=RubricKind.student_outcome,
            )
            rb = Rubric(instructor_id=prof_b.id, title="B rubric", is_active=True)
            session.add_all([*manuscripts.values(), r1, r2, rb])
            await session.commit()
            for manuscript in manuscripts.values():
                _write_raw_store(
                    extract_pdf(str(pdf_path), settings), raw_store_path(settings, manuscript.id)
                )

            def criterion(rubric, position, text_, *, scope="paper", levels=True, kind="semantic"):
                return Criterion(
                    rubric_id=rubric.id,
                    type=kind,
                    text=text_,
                    weight=Decimal("1"),
                    position=position,
                    levels=LEVELS if levels else None,
                    scope=CriterionScope(scope),
                )

            c = {
                "decided": criterion(r1, 0, "States the problem clearly"),
                "escalated": criterion(r1, 1, "Reviews related work"),
                "talk": criterion(r1, 2, "Presents with confidence", scope="presentation"),
                "passfail": criterion(r1, 3, "Has an abstract", levels=False, kind="structural"),
                "regraded": criterion(r2, 0, "Applies computing knowledge"),
                "talk2": criterion(r2, 1, "Answers the panel's questions", scope="presentation"),
                "b": criterion(rb, 0, "B's criterion"),
            }
            session.add_all(c.values())
            await session.commit()

            async def done_run(manuscript, rubrics, *, status=CheckRunStatus.done):
                run = CheckRun(manuscript_id=manuscript.id, rubric_id=rubrics[0][0].id)
                session.add(run)
                await session.commit()
                for position, (rubric, pass_mark) in enumerate(rubrics):
                    session.add(
                        CheckRunRubric(
                            check_run_id=run.id,
                            rubric_id=rubric.id,
                            position=position,
                            pass_mark=Decimal(pass_mark),
                            counts_toward_readiness=True,
                        )
                    )
                await session.commit()
                return run

            run1 = await done_run(manuscripts["m1"], [(r1, "80"), (r2, "75")])
            session.add_all(
                [
                    CheckResult(
                        check_run_id=run1.id,
                        criterion_id=c["decided"].id,
                        kind=CheckKind.semantic,
                        outcome=ResultOutcome.passed,
                        score=Decimal("75"),
                        detail={
                            "basis": "llm",
                            "verdict": "Proficient",
                            "reasoning": "The problem statement names who is affected.",
                            "evidence": [{"quote": "The first page", "anchor": "p. 1"}],
                            "level": _level("Proficient"),
                            "ai_suggestion": {"why": "Named stakeholders", "confidence": "high"},
                        },
                    ),
                    CheckResult(
                        check_run_id=run1.id,
                        criterion_id=c["escalated"].id,
                        kind=CheckKind.semantic,
                        outcome=ResultOutcome.escalated,
                        detail={
                            "basis": "llm",
                            "reason": "The grading passes disagreed.",
                            "proposed_level": _level("Developing"),
                        },
                    ),
                    CheckResult(
                        check_run_id=run1.id,
                        criterion_id=c["passfail"].id,
                        kind=CheckKind.structural,
                        outcome=ResultOutcome.passed,
                        score=Decimal("100"),
                        detail={"rule_id": "required_section_present", "anchor": "page 1"},
                    ),
                    CheckResult(
                        check_run_id=run1.id,
                        criterion_id=c["regraded"].id,
                        kind=CheckKind.semantic,
                        outcome=ResultOutcome.passed,
                        score=Decimal("100"),
                        detail={
                            "basis": "llm",
                            "verdict": "Developing",
                            "reasoning": "Some computing knowledge is applied.",
                            "evidence": [],
                            "level": _level("Exemplary"),
                            "original_result": {
                                "outcome": "passed",
                                "score": 50.0,
                                "level": _level("Developing"),
                            },
                            "resolution": {
                                "type": "mark_level",
                                "reason": "Instructor reason",
                                "by_instructor_id": prof_a.id,
                                "at": datetime.now(UTC).isoformat(),
                            },
                        },
                    ),
                ]
            )
            reuse = CheckResult(
                check_run_id=run1.id,
                criterion_id=None,
                kind=CheckKind.originality_reuse,
                outcome=ResultOutcome.failed,
                detail={},
            )
            session.add(reuse)
            await session.commit()
            session.add(
                Flag(
                    check_result_id=reuse.id,
                    severity=FlagSeverity.med,
                    evidence_excerpt="A reused paragraph.",
                    page_anchor="p. 1",
                    detail={
                        "kind": "whole_document_reuse",
                        "matched_ref": 7,
                        "matched_group_label": SECRET_GROUP_LABEL,
                    },
                )
            )
            run1.status = CheckRunStatus.done
            run1.finished_at = datetime.now(UTC)
            await session.commit()
            await aggregate_and_score(session, run1.id, commit=True)

            unfinished = await done_run(manuscripts["m1"], [(r1, "80")])
            unfinished.status = CheckRunStatus.semantic
            run2 = await done_run(manuscripts["m2"], [(r1, "80")])
            run2.status = CheckRunStatus.done
            run2.finished_at = datetime.now(UTC)
            run_b = await done_run(manuscripts["mb"], [(rb, "80")])
            run_b.status = CheckRunStatus.done
            run_b.finished_at = datetime.now(UTC)
            await session.commit()
            for run in (run2, run_b):
                await aggregate_and_score(session, run.id, commit=True)
            return {
                "a": prof_a.id,
                "b": prof_b.id,
                "p1": p1.id,
                "p2": p2.id,
                "p3": p3.id,
                "off": p_off.id,
                "q": q.id,
                **{name: group.id for name, group in groups.items()},
                **{f"c_{name}": crit.id for name, crit in c.items()},
                **{name: manuscript.id for name, manuscript in manuscripts.items()},
                "run1": run1.id,
                "unfinished": unfinished.id,
                "run2": run2.id,
                "run_b": run_b.id,
            }
    finally:
        await engine.dispose()


@pytest.fixture()
def world(scratch_url, tmp_path, monkeypatch):
    import app.db as db

    monkeypatch.setenv("DATABASE_URL", scratch_url)
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("VERIDICAL_FAKE_LLM", "1")
    get_settings.cache_clear()
    ids = asyncio.run(_seed(scratch_url, tmp_path, get_settings()))
    db._engine = None
    ratelimit._limiters.clear()
    with TestClient(veridical_app) as client:
        yield client, ids, scratch_url
    db._engine = None


def _as(account_id: int) -> dict[str, str]:
    return {"Cookie": f"{get_settings().session_cookie_name}=session-{account_id}"}


def _assign(client, ids, group, panelists, instructor="a"):
    return client.put(
        f"/groups/{ids[group]}/panel",
        json={"panelist_ids": [ids[p] for p in panelists]},
        headers=_as(ids[instructor]),
    )


def _sheet(client, ids, panelist, run="run1"):
    return client.get(f"/panel/check-runs/{ids[run]}/sheet", headers=_as(ids[panelist]))


def _entries(sheet: dict) -> dict[int, dict]:
    return {e["criterion_id"]: e for s in sheet["sections"] for e in s["entries"]}


def _put(client, ids, panelist, criterion, level, revision, reason=None, run="run1"):
    body = {"level_name": level, "expected_revision": revision}
    if reason is not None:
        body["override_reason"] = reason
    return client.put(
        f"/panel/check-runs/{ids[run]}/sheet/entries/{ids[criterion]}",
        json=body,
        headers=_as(ids[panelist]),
    )


def _post(client, ids, panelist, action, revision, run="run1"):
    return client.post(
        f"/panel/check-runs/{ids[run]}/sheet/{action}",
        json={"expected_revision": revision},
        headers=_as(ids[panelist]),
    )


def _fill_and_submit(client, ids, panelist, levels: dict[str, str]) -> dict:
    """Open the sheet, accept the suggestions, set each named criterion's
    level (with a reason where it differs from the proposal) and submit."""
    sheet = _sheet(client, ids, panelist).json()
    sheet = _post(client, ids, panelist, "accept-all", sheet["revision"]).json()
    for name, level in levels.items():
        entry = _entries(sheet)[ids[f"c_{name}"]]
        reason = (
            "Read it differently"
            if entry["ai_level_name"] is not None and entry["ai_level_name"] != level
            else None
        )
        response = _put(client, ids, panelist, f"c_{name}", level, sheet["revision"], reason)
        assert response.status_code == 200, response.text
        sheet = response.json()
    response = _post(client, ids, panelist, "submit", sheet["revision"])
    assert response.status_code == 200, response.text
    return response.json()


# ---- assignment --------------------------------------------------------------


def test_instructor_sets_and_reads_a_groups_panel(world):
    client, ids, url = world
    response = _assign(client, ids, "g1", ["p1", "p2"])
    assert response.status_code == 200, response.text
    assert [p["panelist_id"] for p in response.json()["panelists"]] == [ids["p1"], ids["p2"]]
    response = _assign(client, ids, "g1", ["p2", "p3"])
    assert {p["panelist_id"] for p in response.json()["panelists"]} == {ids["p2"], ids["p3"]}
    read = client.get(f"/groups/{ids['g1']}/panel", headers=_as(ids["a"])).json()
    assert {p["panelist_id"] for p in read["panelists"]} == {ids["p2"], ids["p3"]}
    audit = _run_sql(
        url,
        "SELECT payload FROM audit_log WHERE event_type = 'panel_assignment_changed' ORDER BY id",
    )
    assert len(audit) == 2
    assert '"removed": [' + str(ids["p1"]) + "]" in audit[1]["payload"]


def test_assignment_never_reaches_another_instructors_group_or_panelist(world):
    client, ids, _ = world
    assert _assign(client, ids, "gb", ["p1"]).status_code == 404
    assert client.get(f"/groups/{ids['gb']}/panel", headers=_as(ids["a"])).status_code == 404
    response = _assign(client, ids, "g1", ["q"])
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"
    # An instructor id is not a panelist either.
    assert _assign(client, ids, "g1", ["b"]).status_code == 404


def test_a_switched_off_panelist_cannot_be_added(world):
    client, ids, _ = world
    response = _assign(client, ids, "g1", ["p1", "off"])
    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "panel_assignment_invalid"
    assert error["details"] == {"reason": "panelist_inactive", "panelist_ids": [ids["off"]]}
    assert client.get(f"/groups/{ids['g1']}/panel", headers=_as(ids["a"])).json()["panelists"] == []


def test_overview_lists_groups_panelists_and_latest_sheet_states(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _sheet(client, ids, "p1")
    body = client.get("/panel-overview", headers=_as(ids["a"])).json()
    assert body["total"] == 2
    g1 = next(item for item in body["items"] if item["group_id"] == ids["g1"])
    assert g1["latest_check"]["check_run_id"] == ids["run1"]
    states = {s["panelist_id"]: s["state"] for s in g1["latest_check"]["sheets"]}
    # Opening a sheet is not starting it: both read as not started.
    assert states == {ids["p1"]: "not_started", ids["p2"]: "not_started"}


# ---- reach -------------------------------------------------------------------


def _reach(url, ids, panelist, run):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.models.instructor import Instructor
    from app.panel.reach import can_panelist_reach_run

    async def go():
        engine = create_async_engine(sqlalchemy_url(url))
        try:
            async with async_sessionmaker(engine)() as session:
                account = await session.get(Instructor, ids[panelist])
                return await can_panelist_reach_run(session, account, ids[run])
        finally:
            await engine.dispose()

    return asyncio.run(go())


def test_reach_needs_an_assignment_an_active_account_and_a_finished_check(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    assert _reach(url, ids, "p1", "run1") is True
    assert _reach(url, ids, "p1", "unfinished") is False
    assert _reach(url, ids, "p1", "run2") is False
    assert _reach(url, ids, "p2", "run1") is False
    assert _reach(url, ids, "q", "run1") is False
    _run_sql(url, "UPDATE instructor SET deactivated_at = now() WHERE id = $1", ids["p1"])
    assert _reach(url, ids, "p1", "run1") is False
    _run_sql(url, "UPDATE instructor SET deactivated_at = NULL WHERE id = $1", ids["p1"])
    assert _reach(url, ids, "p1", "run1") is True
    _assign(client, ids, "g1", [])
    assert _reach(url, ids, "p1", "run1") is False


def test_reach_needs_the_group_and_the_manuscript_to_share_an_instructor(world):
    client, ids, url = world
    assert _assign(client, ids, "gb", ["q"], instructor="b").status_code == 200
    assert _reach(url, ids, "q", "run_b") is True
    # A's manuscript filed under B's group must not open it to B's panel.
    _run_sql(url, "UPDATE manuscript SET group_id = $1 WHERE id = $2", ids["gb"], ids["m1"])
    assert _reach(url, ids, "q", "run1") is False
    assert (
        client.get(f"/panel/check-runs/{ids['run1']}/sheet", headers=_as(ids["q"])).status_code
        == 404
    )


def test_every_panelist_route_is_not_found_without_reach(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    run = ids["run1"]
    for path in (
        "sheet",
        "report",
        "evidence",
        "document",
        "document/file",
        "document/paragraphs",
        "comments",
    ):
        response = client.get(f"/panel/check-runs/{run}/{path}", headers=_as(ids["p2"]))
        assert response.status_code == 404, (path, response.text)
        response = client.get(
            f"/panel/check-runs/{ids['unfinished']}/{path}", headers=_as(ids["p1"])
        )
        assert response.status_code == 404, (path, response.text)


def test_comments_work_for_an_assigned_panelist_and_stay_hidden_otherwise(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    anchor = {"kind": "pdf_region", "page": 1, "rects": [{"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.05}]}
    posted = client.post(
        f"/panel/check-runs/{ids['run1']}/comments",
        json={"anchor": anchor, "body": "Please cite this."},
        headers=_as(ids["p1"]),
    )
    assert posted.status_code == 201, posted.text
    other = client.post(
        f"/panel/check-runs/{ids['run1']}/comments",
        json={"anchor": anchor, "body": OTHER_COMMENT},
        headers=_as(ids["p2"]),
    )
    assert other.status_code == 201
    mine = client.get(f"/panel/check-runs/{ids['run1']}/comments", headers=_as(ids["p1"])).json()
    assert [item["body"] for item in mine["items"]] == ["Please cite this."]
    assert (
        client.get(f"/panel/check-runs/{ids['run1']}/comments", headers=_as(ids["p3"])).status_code
        == 404
    )
    _assign(client, ids, "g1", ["p2"])
    assert (
        client.get(f"/panel/check-runs/{ids['run1']}/comments", headers=_as(ids["p1"])).status_code
        == 404
    )


# ---- the sheet ---------------------------------------------------------------


def test_sheet_is_made_on_first_open_and_prefilled_from_stored_results(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    response = _sheet(client, ids, "p1")
    assert response.status_code == 200, response.text
    sheet = response.json()
    assert sheet["status"] == "draft" and sheet["revision"] == 0 and sheet["editable"]
    assert [s["title"] for s in sheet["sections"]] == ["Paper rubric", "Outcomes rubric"]
    assert [s["pass_mark"] for s in sheet["sections"]] == [80.0, 75.0]
    entries = _entries(sheet)
    # The pass/fail criterion has no points, so it is not on the sheet.
    assert ids["c_passfail"] not in entries
    assert len(entries) == 5

    decided = entries[ids["c_decided"]]
    assert (decided["ai_level_name"], decided["ai_points"]) == ("Proficient", 3.0)
    assert (decided["level_name"], decided["points"]) == ("Proficient", 3.0)
    assert decided["ai_snapshot"]["reasoning"] == "The problem statement names who is affected."
    assert decided["ai_snapshot"]["evidence"] == [{"quote": "The first page", "anchor": "p. 1"}]
    assert decided["ai_snapshot"]["ai_suggestion"] == {
        "why": "Named stakeholders",
        "confidence": "high",
    }
    assert decided["override_reason"] is None and not decided["overrides_suggestion"]
    # Pre-filled is not confirmed: the suggestion is not the panelist's grade yet.
    assert decided["confirmed"] is False and decided["confirmed_at"] is None

    # The instructor re-graded this one; the proposal is still the system's own level.
    regraded = entries[ids["c_regraded"]]
    assert (regraded["ai_level_name"], regraded["level_name"]) == ("Developing", "Developing")
    assert decided["ai_confidence"] == regraded["ai_confidence"] == "decided"

    # The escalated row's level was withheld by the quote check, so there is
    # no verdict to show even for reference.
    for name in ("escalated", "talk", "talk2"):
        entry = entries[ids[f"c_{name}"]]
        assert entry["ai_level_name"] is None and entry["ai_points"] is None
        assert entry["ai_confidence"] is None
        assert entry["ai_snapshot"] is None and entry["level_name"] is None, name
    assert sheet["n_empty"] == 3
    assert sheet["n_unconfirmed"] == 2
    assert not any(e["confirmed"] for e in entries.values())

    again = _sheet(client, ids, "p1").json()
    assert again["sheet_id"] == sheet["sheet_id"] and again["revision"] == 0


def test_accept_all_confirms_suggested_paper_rows_only(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    # A presentation row is never touched, even if a suggestion were ever stored on it.
    _run_sql(
        url,
        "UPDATE panel_sheet_entry SET ai_level_name = 'Proficient', ai_points = 3 "
        "WHERE sheet_id = $1 AND criterion_id = $2",
        sheet["sheet_id"],
        ids["c_talk2"],
    )
    sheet = _put(client, ids, "p1", "c_decided", None, sheet["revision"]).json()
    sheet = _put(client, ids, "p1", "c_talk", "Exemplary", sheet["revision"]).json()
    assert _entries(sheet)[ids["c_decided"]]["level_name"] is None
    response = _post(client, ids, "p1", "accept-all", sheet["revision"])
    assert response.status_code == 200, response.text
    body = response.json()
    entries = _entries(body)
    assert entries[ids["c_decided"]]["level_name"] == "Proficient"
    assert entries[ids["c_decided"]]["confirmed"] is True
    assert entries[ids["c_regraded"]]["confirmed"] is True
    assert entries[ids["c_talk"]]["level_name"] == "Exemplary"
    assert entries[ids["c_talk2"]]["level_name"] is None
    assert entries[ids["c_talk2"]]["confirmed"] is False
    assert entries[ids["c_escalated"]]["level_name"] is None
    assert body["n_unconfirmed"] == 0 and body["n_empty"] == 2
    assert body["revision"] == sheet["revision"] + 1
    audit = _run_sql(
        url, "SELECT payload FROM audit_log WHERE event_type = 'panel_sheet_suggestions_accepted'"
    )
    assert len(audit) == 1 and '"count": 2' in audit[0]["payload"]
    # Nothing left to accept: no second audit row, no new revision.
    again = _post(client, ids, "p1", "accept-all", body["revision"]).json()
    assert again["revision"] == body["revision"]


def test_accept_all_on_a_fresh_sheet_confirms_the_prefilled_rows(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    body = _post(client, ids, "p1", "accept-all", sheet["revision"]).json()
    entries = _entries(body)
    assert entries[ids["c_decided"]]["confirmed"] and entries[ids["c_regraded"]]["confirmed"]
    assert entries[ids["c_decided"]]["level_name"] == "Proficient"
    assert body["n_unconfirmed"] == 0


def test_choosing_the_suggested_level_confirms_that_row(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    body = _put(client, ids, "p1", "c_decided", "Proficient", sheet["revision"]).json()
    entry = _entries(body)[ids["c_decided"]]
    assert entry["confirmed"] and entry["override_reason"] is None
    assert body["n_unconfirmed"] == 1
    cleared = _put(client, ids, "p1", "c_decided", None, body["revision"]).json()
    assert _entries(cleared)[ids["c_decided"]]["confirmed"] is False


# How the escalate grading policy stores a criterion whose passes agreed on a
# level without the agreement the policy needs: escalated, with the verdict
# the instructor's "Accept the suggested level" offers.
_UNSURE_DETAIL = (
    '{"basis": "llm", "agreement": 0.67, "verdict": "Developing", '
    '"reasoning": "Some related work is reviewed.", '
    '"evidence": [{"quote": "The first page", "anchor": "p. 1"}]}'
)


def _make_escalated_unsure(url: str, ids: dict) -> None:
    _run_sql(
        url,
        "UPDATE check_result SET detail = $1::jsonb WHERE check_run_id = $2 AND criterion_id = $3",
        _UNSURE_DETAIL,
        ids["run1"],
        ids["c_escalated"],
    )


def test_an_unsure_suggestion_is_shown_for_reference_and_never_prefilled(world):
    client, ids, url = world
    _make_escalated_unsure(url, ids)
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    entry = _entries(sheet)[ids["c_escalated"]]
    assert (entry["ai_level_name"], entry["ai_points"]) == ("Developing", 2.0)
    assert entry["ai_confidence"] == "unsure"
    assert entry["ai_snapshot"]["confidence"] == "unsure"
    assert entry["ai_snapshot"]["reasoning"] == "Some related work is reviewed."
    # Not pre-filled: the row is empty and unconfirmed.
    assert entry["level_name"] is None and entry["points"] is None
    assert entry["confirmed"] is False and not entry["overrides_suggestion"]
    assert sheet["n_empty"] == 3 and sheet["n_unconfirmed"] == 2
    stored = _run_sql(
        url,
        "SELECT ai_level_name, level_name FROM panel_sheet_entry "
        "WHERE sheet_id = $1 AND criterion_id = $2",
        sheet["sheet_id"],
        ids["c_escalated"],
    )
    assert (stored[0]["ai_level_name"], stored[0]["level_name"]) == ("Developing", None)

    # Accept all covers decided suggestions only.
    body = _post(client, ids, "p1", "accept-all", sheet["revision"]).json()
    entries = _entries(body)
    assert entries[ids["c_escalated"]]["level_name"] is None
    assert entries[ids["c_decided"]]["confirmed"] and entries[ids["c_regraded"]]["confirmed"]
    audit = _run_sql(
        url, "SELECT payload FROM audit_log WHERE event_type = 'panel_sheet_suggestions_accepted'"
    )
    assert '"count": 2' in audit[0]["payload"]

    # Choosing another level needs no reason: the system was not sure.
    other = _put(client, ids, "p1", "c_escalated", "Proficient", body["revision"])
    assert other.status_code == 200, other.text
    row = _entries(other.json())[ids["c_escalated"]]
    assert row["confirmed"] and row["override_reason"] is None
    assert not row["overrides_suggestion"]
    # "Use this suggestion" is the same as choosing the suggested level.
    used = _put(client, ids, "p1", "c_escalated", "Developing", other.json()["revision"]).json()
    assert _entries(used)[ids["c_escalated"]]["level_name"] == "Developing"
    assert _entries(used)[ids["c_escalated"]]["confirmed"] is True


def test_a_sheet_made_before_unsure_suggestions_shows_them_on_read(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    assert _entries(sheet)[ids["c_escalated"]]["ai_level_name"] is None
    # The stored result now carries an agreed verdict, as rows written under
    # the escalate policy do; the sheet's row stays as it was stored.
    _make_escalated_unsure(url, ids)
    again = _sheet(client, ids, "p1").json()
    entry = _entries(again)[ids["c_escalated"]]
    assert (entry["ai_level_name"], entry["ai_confidence"]) == ("Developing", "unsure")
    assert entry["level_name"] is None
    assert again["revision"] == sheet["revision"]
    stored = _run_sql(
        url,
        "SELECT ai_level_name FROM panel_sheet_entry WHERE sheet_id = $1 AND criterion_id = $2",
        sheet["sheet_id"],
        ids["c_escalated"],
    )
    assert stored[0]["ai_level_name"] is None
    # Accept all still leaves it alone.
    body = _post(client, ids, "p1", "accept-all", again["revision"]).json()
    assert _entries(body)[ids["c_escalated"]]["level_name"] is None


def test_comparison_marks_an_unsure_suggestion(world):
    client, ids, url = world
    _make_escalated_unsure(url, ids)
    _assign(client, ids, "g1", ["p1"])
    body = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"])).json()
    rows = {row["criterion_id"]: row for row in body["sections"][0]["criteria"]}
    assert rows[ids["c_escalated"]]["ai_proposal"] == {
        "level_name": "Developing",
        "points": 2.0,
        "confidence": "unsure",
    }
    assert rows[ids["c_decided"]]["ai_proposal"]["confidence"] == "decided"


def test_a_changed_level_needs_a_reason_and_going_back_clears_it(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    refused = _put(client, ids, "p1", "c_decided", "Exemplary", sheet["revision"])
    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "panel_entry_invalid"
    assert refused.json()["error"]["details"] == {"field": "override_reason"}
    blank = _put(client, ids, "p1", "c_decided", "Exemplary", sheet["revision"], "   ")
    assert blank.status_code == 422
    too_long = _put(
        client,
        ids,
        "p1",
        "c_decided",
        "Exemplary",
        sheet["revision"],
        "x" * (get_settings().panel_override_reason_max_chars + 1),
    )
    assert too_long.status_code == 422

    saved = _put(client, ids, "p1", "c_decided", "Exemplary", sheet["revision"], OVERRIDE_REASON)
    assert saved.status_code == 200, saved.text
    entry = _entries(saved.json())[ids["c_decided"]]
    assert (entry["level_name"], entry["points"]) == ("Exemplary", 4.0)
    assert entry["override_reason"] == OVERRIDE_REASON and entry["overrides_suggestion"]

    back = _put(client, ids, "p1", "c_decided", "Proficient", saved.json()["revision"], "kept?")
    entry = _entries(back.json())[ids["c_decided"]]
    assert entry["override_reason"] is None and not entry["overrides_suggestion"]

    audit = _run_sql(
        url, "SELECT payload FROM audit_log WHERE event_type = 'panel_sheet_override_set'"
    )
    assert len(audit) == 1
    assert '"level_name": "Exemplary"' in audit[0]["payload"]
    every_payload = " ".join(
        row["payload"] for row in _run_sql(url, "SELECT payload FROM audit_log")
    )
    assert OVERRIDE_REASON not in every_payload


def test_a_level_the_criterion_does_not_have_is_refused(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    response = _put(client, ids, "p1", "c_talk", "Outstanding", sheet["revision"])
    assert response.status_code == 422
    assert response.json()["error"]["details"] == {"field": "level_name"}
    off_sheet = _put(client, ids, "p1", "c_passfail", "Proficient", sheet["revision"])
    assert off_sheet.status_code == 404


def test_submit_is_refused_while_rows_are_empty_and_lists_them(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    response = _post(client, ids, "p1", "submit", sheet["revision"])
    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "panel_sheet_incomplete"
    order = ["c_decided", "c_escalated", "c_talk", "c_regraded", "c_talk2"]
    assert error["details"]["criterion_ids"] == [ids[name] for name in order]
    assert error["details"]["empty_criterion_ids"] == [
        ids["c_escalated"],
        ids["c_talk"],
        ids["c_talk2"],
    ]
    assert error["details"]["unconfirmed_criterion_ids"] == [ids["c_decided"], ids["c_regraded"]]
    assert _sheet(client, ids, "p1").json()["status"] == "draft"


def test_submit_waits_for_the_suggestions_to_be_confirmed(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    for name, level in (
        ("escalated", "Developing"),
        ("talk", "Proficient"),
        ("talk2", "Exemplary"),
    ):
        sheet = _put(client, ids, "p1", f"c_{name}", level, sheet["revision"]).json()
    refused = _post(client, ids, "p1", "submit", sheet["revision"])
    assert refused.status_code == 422
    details = refused.json()["error"]["details"]
    assert details["empty_criterion_ids"] == []
    assert details["unconfirmed_criterion_ids"] == [ids["c_decided"], ids["c_regraded"]]
    sheet = _post(client, ids, "p1", "accept-all", sheet["revision"]).json()
    submitted = _post(client, ids, "p1", "submit", sheet["revision"])
    assert submitted.status_code == 200, submitted.text
    assert submitted.json()["status"] == "submitted"


def test_a_submitted_sheet_does_not_change(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _fill_and_submit(
        client, ids, "p1", {"escalated": "Developing", "talk": "Proficient", "talk2": "Exemplary"}
    )
    assert sheet["status"] == "submitted" and not sheet["editable"]
    assert sheet["submitted_at"] is not None
    response = _put(client, ids, "p1", "c_talk", "Beginning", sheet["revision"])
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "panel_sheet_submitted"
    assert _post(client, ids, "p1", "accept-all", sheet["revision"]).status_code == 409
    assert _post(client, ids, "p1", "submit", sheet["revision"]).status_code == 409
    assert (
        len(_run_sql(url, "SELECT 1 FROM audit_log WHERE event_type = 'panel_sheet_submitted'"))
        == 1
    )


def test_a_stale_revision_is_refused(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    _put(client, ids, "p1", "c_talk", "Proficient", sheet["revision"])
    stale = _put(client, ids, "p1", "c_talk", "Beginning", sheet["revision"])
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "panel_sheet_changed"
    assert stale.json()["error"]["details"] == {"revision": sheet["revision"] + 1}
    assert _post(client, ids, "p1", "accept-all", sheet["revision"]).status_code == 409


def test_instructor_reopens_and_the_panelist_resubmits(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    sheet = _fill_and_submit(
        client, ids, "p1", {"escalated": "Developing", "talk": "Proficient", "talk2": "Exemplary"}
    )
    path = f"/check-runs/{ids['run1']}/panel/sheets/{sheet['sheet_id']}/reopen"
    assert (
        client.post(path, json={"expected_revision": sheet["revision"]}, headers=_as(ids["b"]))
    ).status_code == 404
    assert (
        client.post(path, json={"expected_revision": 0}, headers=_as(ids["a"]))
    ).status_code == 409
    reopened = client.post(
        path, json={"expected_revision": sheet["revision"]}, headers=_as(ids["a"])
    )
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["state"] == "reopened"
    again = client.post(
        path, json={"expected_revision": reopened.json()["revision"]}, headers=_as(ids["a"])
    )
    assert again.status_code == 409

    sheet = _sheet(client, ids, "p1").json()
    assert sheet["status"] == "reopened" and sheet["editable"]
    sheet = _put(client, ids, "p1", "c_talk", "Beginning", sheet["revision"]).json()
    resubmitted = _post(client, ids, "p1", "submit", sheet["revision"])
    assert resubmitted.status_code == 200
    assert resubmitted.json()["status"] == "submitted"
    events = [
        row["event_type"]
        for row in _run_sql(
            url,
            "SELECT event_type FROM audit_log WHERE event_type LIKE 'panel_sheet_%' ORDER BY id",
        )
    ]
    assert events == [
        "panel_sheet_suggestions_accepted",
        "panel_sheet_submitted",
        "panel_sheet_reopened",
        "panel_sheet_submitted",
    ]


def test_each_panelist_only_ever_gets_their_own_sheet(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    first = _sheet(client, ids, "p1").json()
    _put(client, ids, "p1", "c_talk", "Exemplary", first["revision"], run="run1")
    second = _sheet(client, ids, "p2").json()
    assert second["sheet_id"] != first["sheet_id"]
    assert _entries(second)[ids["c_talk"]]["level_name"] is None
    # The comparison is the instructor's; a panelist session is refused.
    assert client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["p1"])).status_code == 403


def test_panel_home_lists_assigned_groups_and_counts(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    _assign(client, ids, "g2", ["p1"])
    home = client.get("/panel/home", headers=_as(ids["p1"])).json()
    assert home["total"] == 2 and home["to_score"] == 2 and home["submitted"] == 0
    g1 = next(item for item in home["items"] if item["group_id"] == ids["g1"])
    # The unfinished check is not listed.
    assert [c["check_run_id"] for c in g1["checks"]] == [ids["run1"]]
    assert g1["checks"][0]["sheet_state"] == "not_started"
    _fill_and_submit(
        client, ids, "p1", {"escalated": "Developing", "talk": "Proficient", "talk2": "Exemplary"}
    )
    home = client.get("/panel/home", headers=_as(ids["p1"])).json()
    assert home["to_score"] == 1 and home["submitted"] == 1
    assert client.get("/panel/home", headers=_as(ids["p2"])).json()["items"] == []


# ---- comparison and report summary --------------------------------------------


def test_comparison_counts_submitted_sheets_of_the_panel_only(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2", "p3"])
    # P1 keeps every proposal; P2 lowers the decided criterion two levels.
    _fill_and_submit(
        client, ids, "p1", {"escalated": "Developing", "talk": "Proficient", "talk2": "Exemplary"}
    )
    _fill_and_submit(
        client,
        ids,
        "p2",
        {
            "decided": "Beginning",
            "escalated": "Proficient",
            "talk": "Proficient",
            "talk2": "Proficient",
        },
    )
    # P3 opens a draft and changes a row; drafts never count.
    draft = _sheet(client, ids, "p3").json()
    _put(client, ids, "p3", "c_talk", "Beginning", draft["revision"])

    body = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"]))
    assert body.status_code == 200, body.text
    body = body.json()
    states = {p["panelist_id"]: (p["state"], p["on_panel"]) for p in body["panelists"]}
    assert states == {
        ids["p1"]: ("submitted", True),
        ids["p2"]: ("submitted", True),
        ids["p3"]: ("draft", True),
    }
    paper, outcomes = body["sections"]
    rows = {row["criterion_id"]: row for row in paper["criteria"]}

    decided = rows[ids["c_decided"]]
    assert decided["ai_proposal"] == {
        "level_name": "Proficient",
        "points": 3.0,
        "confidence": "decided",
    }
    assert decided["n_submitted"] == 2
    assert decided["mean_points"] == 2.0  # (3 + 1) / 2
    assert decided["spread"] == 2.0
    assert decided["disagreement"] is True  # 2 > 0.25 x 4
    reasons = {e["panelist_id"]: e["override_reason"] for e in decided["entries"]}
    confirmed = {e["panelist_id"]: e["confirmed"] for e in decided["entries"]}
    assert confirmed == {ids["p1"]: True, ids["p2"]: True, ids["p3"]: False}
    assert reasons[ids["p2"]] == "Read it differently" and reasons[ids["p1"]] is None

    escalated = rows[ids["c_escalated"]]
    assert escalated["ai_proposal"] is None
    assert (escalated["mean_points"], escalated["spread"]) == (2.5, 1.0)
    assert escalated["disagreement"] is False  # 1 is not above 1

    talk = rows[ids["c_talk"]]
    assert talk["mean_points"] == 3.0 and talk["spread"] == 0.0
    assert {e["panelist_id"] for e in talk["entries"]} == {ids["p1"], ids["p2"], ids["p3"]}

    regraded = {row["criterion_id"]: row for row in outcomes["criteria"]}[ids["c_regraded"]]
    assert regraded["instructor_level"] == {"level_name": "Exemplary", "points": 4.0}
    assert regraded["ai_proposal"] == {
        "level_name": "Developing",
        "points": 2.0,
        "confidence": "decided",
    }

    # Paper rubric: P1 3 + 2 + 3 = 8, P2 1 + 3 + 3 = 7 of 12, pass mark 80.
    totals = {t["panelist_id"]: t for t in paper["totals"]}
    assert (totals[ids["p1"]]["total_points"], totals[ids["p1"]]["max_points"]) == (8.0, 12.0)
    assert totals[ids["p1"]]["meets_pass_mark"] is False
    assert totals[ids["p2"]]["total_points"] == 7.0
    assert totals[ids["p3"]]["meets_pass_mark"] is None and not totals[ids["p3"]]["complete"]
    assert paper["panel_mean_total"] == 7.5
    # The comparison states what the report states: the mean of the sheets in
    # (7.5 of 12 is below 80), once one sheet is in.
    assert paper["meets_pass_mark_by_panel_mean"] is False
    assert paper["panel_state"] == "below"

    # Outcomes rubric: P1 2 + 4 = 6, P2 2 + 3 = 5 of 8, pass mark 75.
    out_totals = {t["panelist_id"]: t for t in outcomes["totals"]}
    assert out_totals[ids["p1"]]["meets_pass_mark"] is True  # 6/8 = 75%
    assert out_totals[ids["p2"]]["meets_pass_mark"] is False
    assert outcomes["panel_mean_total"] == 5.5

    report = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    rubric_ids = [section["rubric_id"] for section in body["sections"]]
    assert report["panel_summary"] == {
        "assigned": 3,
        "submitted": 2,
        "drafts": 1,
        "sections": [
            {
                "position": 0,
                "rubric_id": rubric_ids[0],
                "title": "Paper rubric",
                "panel_mean_points": 7.5,
                "max_points": 12.0,
                "pass_mark": 80.0,
                "meets_pass_mark_by_panel_mean": False,
            },
            {
                "position": 1,
                "rubric_id": rubric_ids[1],
                "title": "Outcomes rubric",
                "panel_mean_points": 5.5,
                "max_points": 8.0,
                "pass_mark": 75.0,
                "meets_pass_mark_by_panel_mean": False,
            },
        ],
    }

    # Off the panel: P3's draft stays listed and the panel is now complete.
    _assign(client, ids, "g1", ["p1", "p2"])
    body = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"])).json()
    assert {p["panelist_id"]: p["on_panel"] for p in body["panelists"]}[ids["p3"]] is False
    paper, outcomes = body["sections"]
    assert paper["meets_pass_mark_by_panel_mean"] is False  # 7.5 / 12 = 62.5%
    assert outcomes["meets_pass_mark_by_panel_mean"] is False  # 5.5 / 8 = 68.75%
    summary = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()[
        "panel_summary"
    ]
    assert (summary["assigned"], summary["submitted"], summary["drafts"]) == (2, 2, 0)

    # A removed panelist's submitted sheet is kept but leaves the means.
    _assign(client, ids, "g1", ["p1"])
    body = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"])).json()
    decided = {r["criterion_id"]: r for r in body["sections"][0]["criteria"]}[ids["c_decided"]]
    assert decided["n_submitted"] == 1 and decided["mean_points"] == 3.0
    assert decided["spread"] is None and decided["disagreement"] is False
    assert len(decided["entries"]) == 3


def test_the_instructors_pdf_prints_the_panel_scores(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _fill_and_submit(
        client, ids, "p1", {"escalated": "Developing", "talk": "Proficient", "talk2": "Exemplary"}
    )
    text = _instructor_pdf_text(url, ids["run1"], ids["a"])
    assert "Panel scores" in text
    assert "1 of 2 score sheets submitted." in text
    # P1: 3 + 2 + 3 = 8 of 12 on the paper rubric, pass mark 80 = 9.6 points.
    assert "Paper rubric: panel mean 8 of 12 points, from 1 submitted score sheets." in text
    assert "Pass mark: 80 out of 100 (9.6 of 12 points)." in text
    assert "The panel's mean is below the pass mark." in text
    # Nothing about the panel without a panel.
    assert "Panel scores" not in _instructor_pdf_text(url, ids["run2"], ids["a"])


def _instructor_pdf_text(url: str, run_id: int, instructor_id: int) -> str:
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.report.export import build_report_pdf
    from app.report.service import get_report_export_data
    from tests.test_v099_multi_rubric_live import _pdf_text

    async def go():
        engine = create_async_engine(sqlalchemy_url(url))
        try:
            async with async_sessionmaker(engine, expire_on_commit=False)() as session:
                data = await get_report_export_data(session, run_id, instructor_id)
                return build_report_pdf(data)
        finally:
            await engine.dispose()

    return _pdf_text(asyncio.run(go()))


def test_report_counts_confirmed_and_proposed_grades_in_one_vocabulary(world):
    client, ids, url = world
    report = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    # Confirmed: the instructor's regrade. Proposed: the automatic grades
    # nobody confirmed (decided, pass/fail). The escalated row's level was
    # withheld by the quote check, so it proposes nothing.
    assert (report["n_criteria_confirmed"], report["n_criteria_proposed"]) == (1, 2)
    paper, outcomes = report["rubric_sections"]
    assert (paper["n_decided"], paper["n_confirmed"]) == (1, 0)
    assert (outcomes["n_decided"], outcomes["n_confirmed"]) == (1, 1)

    # With nothing counted toward the band, the readiness line names the
    # proposals instead of saying nothing was graded.
    _make_escalated_unsure(url, ids)
    _run_sql(
        url,
        "UPDATE check_result SET outcome = 'escalated', score = NULL "
        "WHERE check_run_id = $1 AND criterion_id IS NOT NULL AND criterion_id <> $2",
        ids["run1"],
        ids["c_escalated"],
    )
    _run_sql(
        url,
        "UPDATE check_result SET detail = detail - 'resolution' - 'original_result' "
        "WHERE check_run_id = $1",
        ids["run1"],
    )
    report = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    assert report["composite_score"] is None
    assert report["n_criteria_confirmed"] == 0
    # The decided and regraded rows keep their stored level, and the
    # escalated row has an agreed verdict; the pass/fail row has neither.
    assert report["n_criteria_proposed"] == 3
    assert report["reason"] == (
        "No criterion is confirmed yet. The system proposed grades for 3 of the 4 criteria. "
        "These are suggestions; points come from the panel's score sheets."
    )
    empty = client.get(f"/check-runs/{ids['run2']}/report", headers=_as(ids["a"])).json()
    assert empty["reason"].startswith("No criterion is confirmed yet and the system proposed no")


def test_comparison_is_only_for_the_owning_instructor(world):
    client, ids, _ = world
    assert client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["b"])).status_code == 404
    unfinished = client.get(f"/check-runs/{ids['unfinished']}/panel", headers=_as(ids["a"]))
    assert unfinished.status_code == 409
    empty = client.get(f"/check-runs/{ids['run2']}/panel", headers=_as(ids["a"])).json()
    assert empty["panelists"] == []
    report = client.get(f"/check-runs/{ids['run2']}/report", headers=_as(ids["a"])).json()
    assert report["panel_summary"] is None


# ---- the panelist's read-only review -------------------------------------------


def _keys(value) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {k for item in value.values() for k in _keys(item)}
    if isinstance(value, list):
        return {k for item in value for k in _keys(item)}
    return set()


def test_panelist_report_is_the_share_projection_without_the_decision(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    anchor = {"kind": "pdf_region", "page": 1, "rects": [{"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.05}]}
    client.post(
        f"/panel/check-runs/{ids['run1']}/comments",
        json={"anchor": anchor, "body": OTHER_COMMENT},
        headers=_as(ids["p2"]),
    )
    _fill_and_submit(
        client, ids, "p2", {"escalated": "Developing", "talk": "Proficient", "talk2": "Exemplary"}
    )
    # The record is written after the sheets, as a recorded result freezes them.
    _run_sql(
        url,
        "UPDATE readiness_report SET decision = 'returned', decided_at = now(), "
        "decision_note = $1 WHERE check_run_id = $2",
        DECISION_NOTE,
        ids["run1"],
    )

    response = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p1"]))
    assert response.status_code == 200, response.text
    text = response.text
    keys = _keys(response.json())
    for absent in (
        "comment_count",
        "panel_summary",
        "resolution",
        "previous_status",
        "decision",
        "decision_note",
        "decided_at",
        "composite_score",
        "thresholds",
        "flag_deduction",
        "score",
        "rating_percent",
    ):
        assert absent not in keys, absent
    for sentinel in (DECISION_NOTE, OTHER_COMMENT, SECRET_GROUP_LABEL, "Instructor reason"):
        assert sentinel not in text, sentinel
    assert [s["title"] for s in response.json()["report"]["rubric_sections"]] == [
        "Paper rubric",
        "Outcomes rubric",
    ]

    # Findings at exactly the share link's level.
    link = client.post(f"/check-runs/{ids['run1']}/share", json={}, headers=_as(ids["a"])).json()
    shared = client.get(f"/shared/{link['token']}/report").json()
    assert response.json()["finding_details"] == shared["finding_details"]
    assert [f["id"] for f in response.json()["flags"]] == [f["id"] for f in shared["flags"]]
    assert [f["check_kind"] for f in response.json()["flags"]] == ["originality_reuse"]


def test_panelist_sees_none_of_the_instructors_recorded_work_before_submitting(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    _run_sql(
        url,
        "UPDATE flag SET overridden = true, override_reason = 'instructor dismissed it'",
    )
    response = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p1"]))
    body = response.json()
    assert body["withheld_until_submitted"] is True
    # The instructor regraded this criterion to Exemplary; that is not shown.
    assert "Exemplary" not in response.text
    report = body["report"]
    for field in ("status", "reason", "unresolved_high_flag_count", "levelled_rating"):
        assert report[field] is None, field
    for row in report["results"]:
        assert row["outcome"] is None and row["level"] is None and row["resolved"] is None
        assert row["decision_basis"] is None
    for section in report["rubric_sections"]:
        for field in ("achieved_points", "rating_basis", "meets_pass_mark", "n_decided"):
            assert section[field] is None, field
        assert section["max_points"] is not None
    # Findings are one state the whole panel shares, so it shows from the start
    # (the instructor's dismissal included); only levels and grades wait.
    for flag in body["flags"]:
        assert flag["overridden"] is True
    # Evidence and the system's reasoning stay readable.
    decided = next(r for r in report["results"] if r["criterion_id"] == ids["c_decided"])
    assert decided["evidence"] == [{"quote": "The first page", "anchor": "p. 1"}]


def test_after_submitting_the_panelist_sees_points_and_no_percentage(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    _run_sql(url, "UPDATE flag SET overridden = true, override_reason = 'dismissed'")
    _fill_and_submit(
        client, ids, "p1", {"escalated": "Developing", "talk": "Proficient", "talk2": "Exemplary"}
    )
    response = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p1"]))
    body = response.json()
    assert body["withheld_until_submitted"] is False
    report = body["report"]
    regraded = next(r for r in report["results"] if r["criterion_id"] == ids["c_regraded"])
    assert regraded["level"]["name"] == "Exemplary" and regraded["resolved"] is True
    assert report["status"] is not None
    outcomes = report["rubric_sections"][1]
    assert outcomes["suggested_points"] == 4.0 and outcomes["max_points"] == 4.0
    assert report["levelled_rating"]["achieved_points"] == 3.0
    assert body["flags"][0]["overridden"] is True
    keys = _keys(body)
    for absent in ("composite_score", "thresholds", "flag_deduction", "score", "rating_percent"):
        assert absent not in keys, absent
    assert not any("percent" in key for key in keys)
    assert "%" not in response.text


def test_panelist_reads_the_document_of_an_assigned_check(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    viewer = client.get(f"/panel/check-runs/{ids['run1']}/document", headers=_as(ids["p1"]))
    assert viewer.status_code == 200, viewer.text
    assert viewer.json()["source_format"] == "pdf"
    pdf = client.get(f"/panel/check-runs/{ids['run1']}/document/file", headers=_as(ids["p1"]))
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    assert pdf.headers["cache-control"] == "private, no-store"
    manifest = client.get(f"/panel/check-runs/{ids['run1']}/evidence", headers=_as(ids["p1"]))
    assert manifest.status_code == 200, manifest.text


# ---- deleted accounts ------------------------------------------------------------


def test_a_deleted_panelists_submitted_sheet_is_kept_as_a_former_panel_member(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    sheet = _fill_and_submit(
        client, ids, "p1", {"escalated": "Developing", "talk": "Proficient", "talk2": "Exemplary"}
    )
    _run_sql(url, "DELETE FROM instructor WHERE id = $1", ids["p1"])
    rows = _run_sql(
        url, "SELECT panelist_id, status FROM panel_sheet WHERE id = $1", sheet["sheet_id"]
    )
    assert [(row["panelist_id"], row["status"]) for row in rows] == [(None, "submitted")]
    kept = _run_sql(
        url, "SELECT count(*) AS n FROM panel_sheet_entry WHERE sheet_id = $1", sheet["sheet_id"]
    )
    assert kept[0]["n"] == 5
    body = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"])).json()
    former = [p for p in body["panelists"] if p["panelist_id"] is None]
    assert len(former) == 1
    assert former[0]["display_name"] == "Former panel member"
    assert former[0]["on_panel"] is False and former[0]["state"] == "submitted"
    decided = {r["criterion_id"]: r for r in body["sections"][0]["criteria"]}[ids["c_decided"]]
    assert decided["n_submitted"] == 0
    assert [e["panelist_id"] for e in decided["entries"]] == [None]
    reopen = client.post(
        f"/check-runs/{ids['run1']}/panel/sheets/{sheet['sheet_id']}/reopen",
        json={"expected_revision": sheet["revision"]},
        headers=_as(ids["a"]),
    )
    assert reopen.status_code == 409


def test_an_assignment_outlives_the_instructor_who_made_it(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    gone = _run_sql(
        url,
        "INSERT INTO instructor (email, display_name, password_hash) "
        "VALUES ('gone@tip.edu.ph', 'Gone', 'x') RETURNING id",
    )[0]["id"]
    _run_sql(url, "UPDATE panel_assignment SET assigned_by = $1", gone)
    _run_sql(url, "DELETE FROM instructor WHERE id = $1", gone)
    rows = _run_sql(url, "SELECT panelist_id, assigned_by FROM panel_assignment")
    assert [(row["panelist_id"], row["assigned_by"]) for row in rows] == [(ids["p1"], None)]
    assert _reach(url, ids, "p1", "run1") is True


# ---- migration -----------------------------------------------------------------


def test_migration_0058_goes_down_and_up(scratch_url):
    from alembic import command
    from tests.test_schema import _alembic_config

    tables = (
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' "
        "AND table_name LIKE 'panel_%' ORDER BY table_name"
    )
    expected = ["panel_assignment", "panel_sheet", "panel_sheet_entry"]
    assert [row["table_name"] for row in _run_sql(scratch_url, tables)] == expected
    command.downgrade(_alembic_config(scratch_url), "0053b")
    assert _run_sql(scratch_url, tables) == []
    command.upgrade(_alembic_config(scratch_url), "head")
    assert [row["table_name"] for row in _run_sql(scratch_url, tables)] == expected
