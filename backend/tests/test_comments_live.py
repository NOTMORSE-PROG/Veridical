"""V-104: comments pinned to places on the manuscript, through the HTTP
surface. Needs a live Postgres (same convention as test_panel_accounts_live.py).

Accounts and sessions are written straight to the database, so these tests
do not depend on the sign-in or invite flows.
"""

import asyncio
import logging
import os
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import fitz
import pytest
from fastapi.testclient import TestClient

from app import ratelimit
from app.comments.access import get_panelist_reach
from app.config import get_settings
from app.main import app as veridical_app
from tests.test_ingest_docx import _docx_with_styles
from tests.test_ingest_pdf import PdfBuilder

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

# The process id keeps two test runs on one Postgres server from sharing,
# and emptying, each other's scratch database.
SCRATCH_DB = f"veridical_v104_commenttest_{os.getpid()}"
# Text that must never leave the comment rows: not in logs, not in audit.
SECRET_TEXT = "zebra-quartz-sentinel-7781"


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
    """One statement on its own connection; the app's engine belongs to the
    test client's event loop and must not be shared with this one."""
    import asyncpg

    async def go():
        conn = await asyncpg.connect(url)
        try:
            return await conn.fetch(sql, *args)
        finally:
            await conn.close()

    return asyncio.run(go())


def _two_page_pdf(path):
    builder = PdfBuilder()
    builder.new_page().line("CHAPTER 1 INTRODUCTION", bold=True)
    builder.line("The first page of the manuscript.")
    builder.new_page().line("CHAPTER 2 REVIEW OF RELATED LITERATURE", bold=True)
    builder.line("The second page of the manuscript.")
    return builder.save(path)


async def _seed(url: str, tmp_path, settings):
    """Two instructors, two panelists of instructor A, and three done checks
    of A's: a PDF, a Word file and a PDF whose file was purged."""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url
    from app.ingest.docx import extract_document as extract_docx
    from app.ingest.pdf import extract_document as extract_pdf
    from app.ingest.service import _write_raw_store, raw_store_path
    from app.models.enums import AccountRole, CheckKind, CheckRunStatus, ResultOutcome
    from app.models.instructor import Instructor
    from app.models.manuscript import Manuscript
    from app.models.rubric import Criterion, Rubric
    from app.models.run import CheckResult, CheckRun
    from app.models.session import Session
    from app.report.service import aggregate_and_score

    engine = create_async_engine(sqlalchemy_url(url))
    try:
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as session:
            await session.execute(
                text(
                    "TRUNCATE manuscript_comment, audit_log, share_link, readiness_report, "
                    "check_result, check_run, criterion, rubric, manuscript, session, "
                    "account_invite, instructor RESTART IDENTITY CASCADE"
                )
            )
            prof_a = Instructor(email="a@tip.edu.ph", display_name="Prof A", password_hash="x")
            prof_b = Instructor(email="b@tip.edu.ph", display_name="Prof B", password_hash="x")
            session.add_all([prof_a, prof_b])
            await session.commit()
            panel_1 = Instructor(
                email="p1@tip.edu.ph",
                display_name="Dr. Panel One",
                password_hash="x",
                role=AccountRole.panelist,
                created_by_instructor_id=prof_a.id,
            )
            panel_2 = Instructor(
                email="p2@tip.edu.ph",
                display_name="Dr. Panel Two",
                password_hash="x",
                role=AccountRole.panelist,
                created_by_instructor_id=prof_a.id,
            )
            session.add_all([panel_1, panel_2])
            await session.commit()
            expires = datetime.now(UTC) + timedelta(hours=1)
            for account in (prof_a, prof_b, panel_1, panel_2):
                session.add(
                    Session(
                        token=f"session-{account.id}", instructor_id=account.id, expires_at=expires
                    )
                )

            pdf_path = _two_page_pdf(tmp_path / "thesis.pdf")
            docx_path = _docx_with_styles(tmp_path / "thesis.docx")
            manuscripts = {
                "pdf": Manuscript(
                    instructor_id=prof_a.id,
                    group_label="G-1",
                    file_ref=str(pdf_path),
                    original_filename="thesis.pdf",
                ),
                "docx": Manuscript(
                    instructor_id=prof_a.id,
                    group_label="G-2",
                    file_ref=str(docx_path),
                    original_filename="thesis.docx",
                ),
                "purged": Manuscript(
                    instructor_id=prof_a.id,
                    group_label="G-3",
                    file_ref=str(pdf_path),
                    original_filename="thesis.pdf",
                ),
            }
            rubric = Rubric(
                instructor_id=prof_a.id, title="Format", source_file="r.pdf", is_active=True
            )
            session.add_all([*manuscripts.values(), rubric])
            await session.commit()
            _write_raw_store(
                extract_docx(str(docx_path), settings),
                raw_store_path(settings, manuscripts["docx"].id),
            )
            _write_raw_store(
                extract_pdf(str(pdf_path), settings),
                raw_store_path(settings, manuscripts["pdf"].id),
            )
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
            runs = {}
            for key, manuscript in manuscripts.items():
                run = CheckRun(manuscript_id=manuscript.id, rubric_id=rubric.id)
                session.add(run)
                await session.commit()
                session.add(
                    CheckResult(
                        check_run_id=run.id,
                        criterion_id=criterion.id,
                        kind=CheckKind.structural,
                        outcome=ResultOutcome.passed,
                        score=100.0,
                        detail={"rule_id": "required_section_present", "anchor": "page 1"},
                    )
                )
                run.status = CheckRunStatus.done
                await session.commit()
                await aggregate_and_score(session, run.id, commit=True)
                runs[key] = run.id
            manuscripts["purged"].purged_at = datetime.now(UTC)
            await session.commit()
            return {
                "a": prof_a.id,
                "b": prof_b.id,
                "p1": panel_1.id,
                "p2": panel_2.id,
                **{f"run_{key}": value for key, value in runs.items()},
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
    # Export requests count against a per-account limit kept in this process;
    # account ids restart with every seed, so the count must too.
    ratelimit._limiters.clear()
    saved = veridical_app.dependency_overrides.copy()
    with TestClient(veridical_app) as client:
        yield client, ids
    veridical_app.dependency_overrides.clear()
    veridical_app.dependency_overrides.update(saved)
    db._engine = None


def _as(account_id: int) -> dict[str, str]:
    return {"Cookie": f"{get_settings().session_cookie_name}=session-{account_id}"}


async def _reach_everything(session, panelist, check_run_id) -> bool:
    return True


def _let_panelists_reach_every_check():
    veridical_app.dependency_overrides[get_panelist_reach] = lambda: _reach_everything


def _pdf_anchor(page=1, rects=None, quote=None):
    anchor = {
        "kind": "pdf_region",
        "page": page,
        "rects": rects or [{"x": 0.1, "y": 0.2, "w": 0.5, "h": 0.03}],
    }
    if quote is not None:
        anchor["quote"] = quote
    return anchor


def _post(client, run_id, account_id, body="Please cite a source here.", anchor=None, panel=False):
    prefix = "/panel" if panel else ""
    return client.post(
        f"{prefix}/check-runs/{run_id}/comments",
        json={"anchor": anchor or _pdf_anchor(), "body": body},
        headers=_as(account_id),
    )


def _created(client, run_id, account_id, **kwargs) -> dict:
    response = _post(client, run_id, account_id, **kwargs)
    assert response.status_code == 201, response.text
    return response.json()


def _error(response, status: int, code: str) -> dict:
    assert response.status_code == status, response.text
    error = response.json()["error"]
    assert error["code"] == code, error
    return error


# ---- creating and reading ---------------------------------------------------


def test_instructor_pins_a_comment_to_a_pdf_region(world):
    client, ids = world
    created = _created(
        client,
        ids["run_pdf"],
        ids["a"],
        anchor=_pdf_anchor(
            page=2,
            rects=[
                {"x": 0.1, "y": 0.5, "w": 0.6, "h": 0.02},
                {"x": 0.1, "y": 0.47, "w": 0.7, "h": 0.02},
            ],
            quote="  The second page of the manuscript.  ",
        ),
        body="  Needs a citation.\nSee chapter 2.  ",
    )

    assert created["page"] == 2
    assert created["quote_verified"] is True
    assert created["body"] == "Needs a citation.\nSee chapter 2."
    assert created["is_mine"] is True
    assert created["edited"] is False and created["edited_at"] is None
    assert created["author"] == {"id": ids["a"], "display_name": "Prof A", "role": "instructor"}
    # Boxes come back top to bottom, and the quote trimmed.
    assert created["anchor"] == {
        "kind": "pdf_region",
        "page": 2,
        "rects": [
            {"x": 0.1, "y": 0.47, "w": 0.7, "h": 0.02},
            {"x": 0.1, "y": 0.5, "w": 0.6, "h": 0.02},
        ],
        "quote": "The second page of the manuscript.",
    }
    listed = client.get(f"/check-runs/{ids['run_pdf']}/comments", headers=_as(ids["a"])).json()
    assert listed["total"] == 1
    assert listed["items"] == [created]


def test_a_dragged_area_has_one_box_and_no_quote(world):
    client, ids = world
    created = _created(
        client,
        ids["run_pdf"],
        ids["a"],
        anchor={"kind": "pdf_region", "page": 1, "rects": [{"x": 0, "y": 0, "w": 1, "h": 1}]},
    )
    assert created["anchor"]["quote"] is None
    assert created["quote_verified"] is False
    assert created["anchor"]["rects"] == [{"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}]


def test_word_file_comment_stores_the_paragraph_not_a_page(world):
    client, ids = world
    paragraphs = client.get(
        f"/check-runs/{ids['run_docx']}/document/paragraphs", headers=_as(ids["a"])
    ).json()["paragraphs"]
    paragraph = paragraphs[1]["paragraph"]
    quote = paragraphs[1]["text"][:20]

    created = _created(
        client,
        ids["run_docx"],
        ids["a"],
        anchor={"kind": "docx_paragraph", "paragraph_index": paragraph, "quote": quote},
    )

    assert created["page"] is None
    assert created["quote_verified"] is True
    assert created["anchor"] == {
        "kind": "docx_paragraph",
        "paragraph_index": paragraph,
        "quote": quote,
        "prefix": None,
        "suffix": None,
    }


def test_a_word_comment_keeps_the_text_around_its_quote(world):
    client, ids = world
    paragraphs = client.get(
        f"/check-runs/{ids['run_docx']}/document/paragraphs", headers=_as(ids["a"])
    ).json()["paragraphs"]
    paragraph = paragraphs[1]["paragraph"]
    text = paragraphs[1]["text"]
    quote = text[5:20]

    created = _created(
        client,
        ids["run_docx"],
        ids["a"],
        anchor={
            "kind": "docx_paragraph",
            "paragraph_index": paragraph,
            "quote": quote,
            "prefix": text[:5],
            "suffix": text[20:30],
        },
    )

    assert created["anchor"]["prefix"] == text[:5]
    assert created["anchor"]["suffix"] == text[20:30]
    listed = client.get(f"/check-runs/{ids['run_docx']}/comments", headers=_as(ids["a"])).json()[
        "items"
    ]
    assert listed[0]["anchor"]["prefix"] == text[:5]


def test_context_without_a_quote_is_dropped_and_too_much_is_refused(world):
    client, ids = world
    paragraph = client.get(
        f"/check-runs/{ids['run_docx']}/document/paragraphs", headers=_as(ids["a"])
    ).json()["paragraphs"][1]["paragraph"]
    bare = _created(
        client,
        ids["run_docx"],
        ids["a"],
        anchor={
            "kind": "docx_paragraph",
            "paragraph_index": paragraph,
            "prefix": "before",
            "suffix": "after",
        },
    )
    assert bare["anchor"].get("prefix") is None and bare["anchor"].get("suffix") is None
    too_long = client.post(
        f"/check-runs/{ids['run_docx']}/comments",
        json={
            "anchor": {
                "kind": "docx_paragraph",
                "paragraph_index": paragraph,
                "quote": "x",
                "prefix": "p" * 500,
            },
            "body": "Too much context.",
        },
        headers=_as(ids["a"]),
    )
    assert too_long.status_code in (400, 422)


def test_list_is_ordered_by_page_then_place_then_time_and_paginated(world):
    client, ids = world
    run = ids["run_pdf"]
    low_on_page_1 = _created(
        client, run, ids["a"], anchor=_pdf_anchor(1, [{"x": 0.1, "y": 0.8, "w": 0.1, "h": 0.1}])
    )
    page_2 = _created(client, run, ids["a"], anchor=_pdf_anchor(2))
    high_on_page_1 = _created(
        client, run, ids["a"], anchor=_pdf_anchor(1, [{"x": 0.1, "y": 0.1, "w": 0.1, "h": 0.1}])
    )
    same_place_later = _created(
        client, run, ids["a"], anchor=_pdf_anchor(1, [{"x": 0.1, "y": 0.1, "w": 0.1, "h": 0.1}])
    )
    left_of_same_line = _created(
        client, run, ids["a"], anchor=_pdf_anchor(1, [{"x": 0.05, "y": 0.1, "w": 0.01, "h": 0.1}])
    )
    expected = [left_of_same_line, high_on_page_1, same_place_later, low_on_page_1, page_2]

    pages = [
        client.get(
            f"/check-runs/{run}/comments",
            params={"page": number, "page_size": 2},
            headers=_as(ids["a"]),
        ).json()
        for number in (1, 2, 3)
    ]

    assert [listed["total"] for listed in pages] == [5, 5, 5]
    assert [len(listed["items"]) for listed in pages] == [2, 2, 1]
    assert (pages[2]["page"], pages[2]["page_size"]) == (3, 2)
    seen = [c["id"] for listed in pages for c in listed["items"]]
    assert seen == [c["id"] for c in expected]


def test_word_file_comments_are_ordered_by_paragraph(world):
    client, ids = world
    paragraphs = client.get(
        f"/check-runs/{ids['run_docx']}/document/paragraphs", headers=_as(ids["a"])
    ).json()["paragraphs"]
    later, earlier = paragraphs[3]["paragraph"], paragraphs[0]["paragraph"]
    for index in (later, earlier):
        _created(
            client,
            ids["run_docx"],
            ids["a"],
            anchor={"kind": "docx_paragraph", "paragraph_index": index},
        )
    listed = client.get(f"/check-runs/{ids['run_docx']}/comments", headers=_as(ids["a"])).json()
    assert [c["anchor"]["paragraph_index"] for c in listed["items"]] == [earlier, later]


# ---- ownership ----------------------------------------------------------------


def test_another_instructors_check_is_not_found_on_every_route(world):
    client, ids = world
    run = ids["run_pdf"]
    comment = _created(client, run, ids["a"])
    stranger = _as(ids["b"])

    responses = [
        client.get(f"/check-runs/{run}/comments", headers=stranger),
        client.post(
            f"/check-runs/{run}/comments",
            json={"anchor": _pdf_anchor(), "body": "x"},
            headers=stranger,
        ),
        client.patch(
            f"/check-runs/{run}/comments/{comment['id']}", json={"body": "x"}, headers=stranger
        ),
        client.delete(f"/check-runs/{run}/comments/{comment['id']}", headers=stranger),
    ]

    for response in responses:
        _error(response, 404, "not_found")
    assert client.get(f"/check-runs/{run}/comments", headers=_as(ids["a"])).json()["total"] == 1


def test_a_comment_id_from_another_check_is_not_found(world):
    client, ids = world
    comment = _created(client, ids["run_pdf"], ids["a"])
    _error(
        client.patch(
            f"/check-runs/{ids['run_docx']}/comments/{comment['id']}",
            json={"body": "moved?"},
            headers=_as(ids["a"]),
        ),
        404,
        "not_found",
    )


def test_unknown_check_is_not_found(world):
    client, ids = world
    _error(client.get("/check-runs/999999/comments", headers=_as(ids["a"])), 404, "not_found")


def test_signed_out_is_refused(world):
    client, ids = world
    _error(client.get(f"/check-runs/{ids['run_pdf']}/comments"), 401, "unauthenticated")


def test_a_panelist_session_cannot_use_the_instructor_routes(world):
    client, ids = world
    _let_panelists_reach_every_check()
    _error(
        client.get(f"/check-runs/{ids['run_pdf']}/comments", headers=_as(ids["p1"])),
        403,
        "forbidden",
    )


# ---- editing and deleting -----------------------------------------------------


def test_the_author_edits_text_and_place_and_it_is_marked_edited(world):
    client, ids = world
    comment = _created(client, ids["run_pdf"], ids["a"])
    url = f"/check-runs/{ids['run_pdf']}/comments/{comment['id']}"

    edited = client.patch(
        url, json={"body": "Clearer wording.", "anchor": _pdf_anchor(page=2)}, headers=_as(ids["a"])
    )

    assert edited.status_code == 200, edited.text
    out = edited.json()
    assert out["body"] == "Clearer wording."
    assert out["page"] == 2
    assert out["edited"] is True and out["edited_at"] is not None
    assert out["created_at"] == comment["created_at"]


def test_an_edit_that_changes_nothing_is_not_marked_edited(world):
    client, ids = world
    comment = _created(client, ids["run_pdf"], ids["a"], body="Same")
    url = f"/check-runs/{ids['run_pdf']}/comments/{comment['id']}"
    out = client.patch(url, json={"body": " Same "}, headers=_as(ids["a"])).json()
    assert out["edited"] is False


def test_an_edit_must_change_something(world):
    client, ids = world
    comment = _created(client, ids["run_pdf"], ids["a"])
    url = f"/check-runs/{ids['run_pdf']}/comments/{comment['id']}"
    error = _error(client.patch(url, json={}, headers=_as(ids["a"])), 422, "comment_invalid")
    assert error["details"] == {"field": "body"}


def test_the_instructor_cannot_edit_a_panelists_comment_but_can_delete_it(world):
    client, ids = world
    _let_panelists_reach_every_check()
    theirs = _created(client, ids["run_pdf"], ids["p1"], panel=True)
    url = f"/check-runs/{ids['run_pdf']}/comments/{theirs['id']}"

    listed = client.get(f"/check-runs/{ids['run_pdf']}/comments", headers=_as(ids["a"])).json()
    assert listed["items"][0]["is_mine"] is False
    assert listed["items"][0]["author"]["role"] == "panelist"
    _error(client.patch(url, json={"body": "rewritten"}, headers=_as(ids["a"])), 403, "forbidden")

    assert client.delete(url, headers=_as(ids["a"])).status_code == 204
    own = client.get(f"/panel/check-runs/{ids['run_pdf']}/comments", headers=_as(ids["p1"]))
    assert own.json()["total"] == 0


def test_deleted_comments_leave_the_list_the_count_and_the_export(world):
    client, ids = world
    run = ids["run_pdf"]
    kept = _created(client, run, ids["a"], body="Keep this one.")
    gone = _created(client, run, ids["a"], body="Remove this one.")

    assert (
        client.delete(f"/check-runs/{run}/comments/{gone['id']}", headers=_as(ids["a"])).status_code
        == 204
    )

    listed = client.get(f"/check-runs/{run}/comments", headers=_as(ids["a"])).json()
    assert [c["id"] for c in listed["items"]] == [kept["id"]]
    assert listed["total"] == 1
    report = client.get(f"/check-runs/{run}/report", headers=_as(ids["a"])).json()
    assert report["comment_count"] == 1
    text = _export_text(client, run, ids["a"])
    assert "Keep this one." in text
    assert "Remove this one." not in text
    # A deleted comment cannot be changed or deleted again.
    url = f"/check-runs/{run}/comments/{gone['id']}"
    _error(client.patch(url, json={"body": "back?"}, headers=_as(ids["a"])), 404, "not_found")
    _error(client.delete(url, headers=_as(ids["a"])), 404, "not_found")
    # The row is kept (soft delete) for the audit trail's ids.
    rows = _run_sql(
        os.environ["DATABASE_URL"],
        "SELECT deleted_at FROM manuscript_comment WHERE id = $1",
        gone["id"],
    )
    assert rows[0]["deleted_at"] is not None


# ---- validation ----------------------------------------------------------------


def test_a_page_the_pdf_does_not_have_is_refused(world):
    client, ids = world
    error = _error(
        _post(client, ids["run_pdf"], ids["a"], anchor=_pdf_anchor(page=3)), 422, "comment_invalid"
    )
    assert error["details"] == {"field": "anchor.page"}
    assert "2 pages" in error["message"]


@pytest.mark.parametrize(
    "rect",
    [
        {"x": -0.1, "y": 0.1, "w": 0.1, "h": 0.1},
        {"x": 0.1, "y": 1.2, "w": 0.1, "h": 0.1},
        {"x": 0.95, "y": 0.1, "w": 0.1, "h": 0.1},
        {"x": 0.1, "y": 0.1, "w": 0, "h": 0.1},
        {"x": 0.1, "y": 0.1, "w": 0.1},
    ],
)
def test_a_box_outside_the_page_is_refused(world, rect):
    client, ids = world
    response = _post(client, ids["run_pdf"], ids["a"], anchor=_pdf_anchor(rects=[rect]))
    assert response.status_code == 422, response.text
    assert "detail" in response.json()


def test_a_box_a_hair_past_the_edge_is_kept_inside(world):
    client, ids = world
    created = _created(
        client,
        ids["run_pdf"],
        ids["a"],
        anchor=_pdf_anchor(rects=[{"x": 0.5, "y": 0.5, "w": 0.5000000001, "h": 0.5}]),
    )
    rect = created["anchor"]["rects"][0]
    assert rect["x"] + rect["w"] <= 1


def test_too_many_boxes_are_refused(world, monkeypatch):
    client, ids = world
    monkeypatch.setenv("COMMENT_RECTS_MAX", "2")
    get_settings.cache_clear()
    rects = [{"x": 0.1, "y": 0.1 * n, "w": 0.1, "h": 0.05} for n in range(1, 4)]
    error = _error(
        _post(client, ids["run_pdf"], ids["a"], anchor=_pdf_anchor(rects=rects)),
        422,
        "comment_invalid",
    )
    assert error["details"] == {"field": "anchor.rects"}


def test_an_anchor_of_the_wrong_kind_for_the_file_is_refused(world):
    client, ids = world
    on_docx = _error(_post(client, ids["run_docx"], ids["a"]), 422, "comment_invalid")
    on_pdf = _error(
        _post(
            client,
            ids["run_pdf"],
            ids["a"],
            anchor={"kind": "docx_paragraph", "paragraph_index": 0},
        ),
        422,
        "comment_invalid",
    )
    assert on_docx["details"] == on_pdf["details"] == {"field": "anchor.kind"}


def test_a_paragraph_the_word_file_does_not_have_is_refused(world):
    client, ids = world
    error = _error(
        _post(
            client,
            ids["run_docx"],
            ids["a"],
            anchor={"kind": "docx_paragraph", "paragraph_index": 100000},
        ),
        422,
        "comment_invalid",
    )
    assert error["details"] == {"field": "anchor.paragraph_index"}


def test_an_unknown_anchor_kind_is_refused(world):
    client, ids = world
    response = _post(
        client, ids["run_pdf"], ids["a"], anchor={"kind": "page", "page": 1, "rects": []}
    )
    assert response.status_code == 422


def test_overlong_body_and_quote_and_blank_body_are_refused(world, monkeypatch):
    client, ids = world
    monkeypatch.setenv("COMMENT_BODY_MAX_CHARS", "20")
    monkeypatch.setenv("COMMENT_QUOTE_MAX_CHARS", "10")
    get_settings.cache_clear()
    run = ids["run_pdf"]

    long_body = _error(_post(client, run, ids["a"], body="x" * 21), 422, "comment_invalid")
    long_quote = _error(
        _post(client, run, ids["a"], body="ok", anchor=_pdf_anchor(quote="y" * 11)),
        422,
        "comment_invalid",
    )
    blank = _error(_post(client, run, ids["a"], body=" \n\t "), 422, "comment_invalid")

    assert long_body["details"] == {"field": "body"}
    assert "20 characters" in long_body["message"]
    assert long_quote["details"] == {"field": "anchor.quote"}
    assert blank["details"] == {"field": "body"}
    assert _created(client, run, ids["a"], body="x" * 20)["body"] == "x" * 20


def test_text_postgres_cannot_store_is_refused(world):
    client, ids = world
    for payload in (
        {"anchor": _pdf_anchor(), "body": "a\x00b"},
        {"anchor": _pdf_anchor(quote="a\x00b"), "body": "fine"},
    ):
        response = client.post(
            f"/check-runs/{ids['run_pdf']}/comments", json=payload, headers=_as(ids["a"])
        )
        assert response.status_code == 422, response.text


def test_the_body_is_kept_as_plain_text(world):
    client, ids = world
    body = "<script>alert(1)</script> **bold** [link](javascript:x)"
    created = _created(client, ids["run_pdf"], ids["a"], body=body)
    assert created["body"] == body


def test_the_per_author_limit_counts_live_comments_only(world, monkeypatch):
    client, ids = world
    monkeypatch.setenv("COMMENT_MAX_PER_AUTHOR_PER_RUN", "2")
    get_settings.cache_clear()
    run = ids["run_pdf"]
    first = _created(client, run, ids["a"])
    _created(client, run, ids["a"])

    error = _error(_post(client, run, ids["a"]), 409, "comment_limit_reached")
    assert "2 comments" in error["message"]

    client.delete(f"/check-runs/{run}/comments/{first['id']}", headers=_as(ids["a"]))
    _created(client, run, ids["a"])


# ---- a purged manuscript ---------------------------------------------------------


def test_a_purged_manuscript_lists_comments_but_takes_no_new_ones(world):
    client, ids = world
    run = ids["run_purged"]
    _run_sql(
        os.environ["DATABASE_URL"],
        "INSERT INTO manuscript_comment (check_run_id, author_id, page, anchor, body)"
        " VALUES ($1, $2, 1, $3::jsonb, 'Written before the purge.')",
        run,
        ids["a"],
        '{"kind": "pdf_region", "page": 1, "rects": [{"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.1}],'
        ' "quote": null}',
    )

    listed = client.get(f"/check-runs/{run}/comments", headers=_as(ids["a"])).json()
    refused = _post(client, run, ids["a"])
    comment_id = listed["items"][0]["id"]
    moved = client.patch(
        f"/check-runs/{run}/comments/{comment_id}",
        json={"anchor": _pdf_anchor(page=1)},
        headers=_as(ids["a"]),
    )
    reworded = client.patch(
        f"/check-runs/{run}/comments/{comment_id}",
        json={"body": "Still applies."},
        headers=_as(ids["a"]),
    )

    assert listed["total"] == 1
    assert "deleted" in _error(refused, 410, "gone")["message"]
    _error(moved, 410, "gone")
    assert reworded.status_code == 200 and reworded.json()["body"] == "Still applies."


# ---- the panelist seam ------------------------------------------------------------


def test_panelists_reach_no_check_today(world):
    client, ids = world
    run = ids["run_pdf"]
    panel = _as(ids["p1"])
    instructors = _created(client, run, ids["a"])
    url = f"/panel/check-runs/{run}/comments"

    responses = [
        client.get(url, headers=panel),
        client.post(url, json={"anchor": _pdf_anchor(), "body": "x"}, headers=panel),
        client.patch(f"{url}/{instructors['id']}", json={"body": "x"}, headers=panel),
        client.delete(f"{url}/{instructors['id']}", headers=panel),
    ]

    for response in responses:
        _error(response, 404, "not_found")


def test_an_instructor_session_cannot_use_the_panel_routes(world):
    client, ids = world
    _error(
        client.get(f"/panel/check-runs/{ids['run_pdf']}/comments", headers=_as(ids["a"])),
        403,
        "forbidden",
    )


def test_a_reachable_panelist_sees_and_changes_only_their_own_comments(world):
    client, ids = world
    _let_panelists_reach_every_check()
    run = ids["run_pdf"]
    url = f"/panel/check-runs/{run}/comments"
    instructors = _created(client, run, ids["a"], body="Instructor note")
    other_panelist = _created(client, run, ids["p2"], body="Other panelist", panel=True)
    mine = _created(client, run, ids["p1"], body="My note", panel=True)

    listed = client.get(url, headers=_as(ids["p1"])).json()
    assert [c["id"] for c in listed["items"]] == [mine["id"]]
    assert listed["total"] == 1
    assert mine["author"]["role"] == "panelist" and mine["is_mine"] is True

    for theirs in (instructors, other_panelist):
        _error(
            client.patch(f"{url}/{theirs['id']}", json={"body": "x"}, headers=_as(ids["p1"])),
            404,
            "not_found",
        )
        _error(client.delete(f"{url}/{theirs['id']}", headers=_as(ids["p1"])), 404, "not_found")

    edited = client.patch(
        f"{url}/{mine['id']}", json={"body": "Mine, edited"}, headers=_as(ids["p1"])
    )
    assert edited.status_code == 200 and edited.json()["edited"] is True
    assert client.delete(f"{url}/{mine['id']}", headers=_as(ids["p1"])).status_code == 204
    # The instructor still reads everything that is left.
    everyone = client.get(f"/check-runs/{run}/comments", headers=_as(ids["a"])).json()
    assert {c["id"] for c in everyone["items"]} == {instructors["id"], other_panelist["id"]}


def test_a_panelist_reach_is_asked_per_check(world):
    client, ids = world

    async def only_the_pdf(session, panelist, check_run_id):
        return check_run_id == ids["run_pdf"]

    veridical_app.dependency_overrides[get_panelist_reach] = lambda: only_the_pdf
    assert _post(client, ids["run_pdf"], ids["p1"], panel=True).status_code == 201
    _error(
        client.get(f"/panel/check-runs/{ids['run_docx']}/comments", headers=_as(ids["p1"])),
        404,
        "not_found",
    )


# ---- report, export and share link ----------------------------------------------------


def _export_text(client, run_id, account_id) -> str:
    response = client.get(f"/check-runs/{run_id}/report/export.pdf", headers=_as(account_id))
    assert response.status_code == 200, response.text
    doc = fitz.open(stream=response.content, filetype="pdf")
    try:
        return "\n".join(page.get_text() for page in doc)
    finally:
        doc.close()


def test_export_has_a_comment_section_only_when_there_are_comments(world):
    client, ids = world
    run = ids["run_pdf"]
    assert "Comments on the manuscript" not in _export_text(client, run, ids["a"])

    _let_panelists_reach_every_check()
    _created(client, run, ids["a"], anchor=_pdf_anchor(page=2), body="Second page note.")
    _created(
        client,
        run,
        ids["p1"],
        anchor=_pdf_anchor(page=1, quote="The first page"),
        body="First page note.",
        panel=True,
    )
    text = " ".join(_export_text(client, run, ids["a"]).split())

    assert "Comments on the manuscript" in text
    assert "Page 1: Dr. Panel One (Panel member)" in text
    assert "Page 2: Prof A (Instructor)" in text
    assert "Selected text: \u201cThe first page\u201d" in text
    assert text.index("First page note.") < text.index("Second page note.")

    _created(
        client, run, ids["a"], anchor=_pdf_anchor(page=2, quote="Words nobody wrote"), body="n"
    )
    text = " ".join(_export_text(client, run, ids["a"]).split())
    assert (
        "Text the commenter marked (not found in the manuscript): "
        "\u201cWords nobody wrote\u201d" in text
    )


def test_export_of_a_word_file_names_the_paragraph(world):
    client, ids = world
    _created(
        client,
        ids["run_docx"],
        ids["a"],
        anchor={"kind": "docx_paragraph", "paragraph_index": 0},
        body="Title needs work.",
    )
    text = " ".join(_export_text(client, ids["run_docx"], ids["a"]).split())
    assert "Extracted paragraph 1: Prof A (Instructor)" in text


def test_report_counts_comments_and_the_share_link_carries_none(world):
    client, ids = world
    run = ids["run_pdf"]
    _created(client, run, ids["a"], body=SECRET_TEXT, anchor=_pdf_anchor(quote=SECRET_TEXT))

    report = client.get(f"/check-runs/{run}/report", headers=_as(ids["a"])).json()
    token = client.post(f"/check-runs/{run}/share", json={}, headers=_as(ids["a"])).json()["token"]
    client.cookies.clear()
    shared = client.get(f"/shared/{token}/report")

    assert report["comment_count"] == 1
    assert shared.status_code == 200, shared.text
    assert SECRET_TEXT not in shared.text
    assert "comment" not in shared.text.lower()


def _prepare_pdf(client, run_id, account_id, revision) -> dict:
    response = client.post(
        f"/check-runs/{run_id}/report/export-jobs",
        json={"expected_revision": revision},
        headers=_as(account_id),
    )
    assert response.status_code == 202, response.text
    return response.json()


def test_a_prepared_pdf_is_not_reused_after_comments_change(world):
    client, ids = world
    run = ids["run_pdf"]
    report = client.get(f"/check-runs/{run}/report", headers=_as(ids["a"])).json()
    revision = report["assessment_revision"]
    first = _prepare_pdf(client, run, ids["a"], revision)
    state = first["state"]
    for _ in range(120):
        if state != "preparing":
            break
        time.sleep(0.25)
        state = client.get(
            f"/check-runs/{run}/report/export-jobs/{first['job_id']}", headers=_as(ids["a"])
        ).json()["state"]
    assert state == "ready"
    # Unchanged, the ready PDF is handed back...
    assert _prepare_pdf(client, run, ids["a"], revision)["job_id"] == first["job_id"]

    _created(client, run, ids["a"])

    # ...but not once a comment was added.
    assert _prepare_pdf(client, run, ids["a"], revision)["job_id"] != first["job_id"]


# ---- the selected text is checked against the manuscript ---------------------------


def test_a_quote_not_on_that_page_is_kept_but_not_verified(world):
    client, ids = world
    elsewhere = _created(
        client, ids["run_pdf"], ids["a"], anchor=_pdf_anchor(page=1, quote="second page")
    )
    invented = _created(
        client, ids["run_pdf"], ids["a"], anchor=_pdf_anchor(page=1, quote="Words nobody wrote")
    )
    spacing = _created(
        client,
        ids["run_pdf"],
        ids["a"],
        anchor=_pdf_anchor(page=1, quote="the   FIRST page\nof the manuscript"),
    )

    assert elsewhere["quote_verified"] is False
    assert invented["quote_verified"] is False
    assert invented["anchor"]["quote"] == "Words nobody wrote"
    # Same whitespace and case rule as evidence quotes.
    assert spacing["quote_verified"] is True


def test_a_client_cannot_mark_its_own_quote_verified(world):
    client, ids = world
    anchor = {**_pdf_anchor(quote="Words nobody wrote"), "quote_verified": True}
    response = _post(client, ids["run_pdf"], ids["a"], anchor=anchor)
    assert response.status_code == 422


def test_moving_a_comment_checks_its_quote_again(world):
    client, ids = world
    comment = _created(
        client, ids["run_pdf"], ids["a"], anchor=_pdf_anchor(page=2, quote="second page")
    )
    moved = client.patch(
        f"/check-runs/{ids['run_pdf']}/comments/{comment['id']}",
        json={"anchor": _pdf_anchor(page=1, quote="second page")},
        headers=_as(ids["a"]),
    ).json()
    assert comment["quote_verified"] is True
    assert moved["quote_verified"] is False


def test_a_word_quote_from_another_paragraph_is_not_verified(world):
    client, ids = world
    paragraphs = client.get(
        f"/check-runs/{ids['run_docx']}/document/paragraphs", headers=_as(ids["a"])
    ).json()["paragraphs"]
    created = _created(
        client,
        ids["run_docx"],
        ids["a"],
        anchor={
            "kind": "docx_paragraph",
            "paragraph_index": paragraphs[0]["paragraph"],
            "quote": paragraphs[1]["text"][:20],
        },
    )
    assert created["quote_verified"] is False


# ---- requests are bounded before full validation -------------------------------------


def test_an_oversized_body_or_too_many_boxes_are_refused_by_the_schema(world):
    client, ids = world
    settings = get_settings()
    too_long = _post(
        client, ids["run_pdf"], ids["a"], body="x" * (settings.comment_body_max_chars + 1)
    )
    rects = [{"x": 0.1, "y": 0.1, "w": 0.1, "h": 0.01}] * (settings.comment_rects_max + 1)
    too_many = _post(client, ids["run_pdf"], ids["a"], anchor=_pdf_anchor(rects=rects))

    for response, kind in ((too_long, "string_too_long"), (too_many, "too_long")):
        assert response.status_code == 422, response.text
        assert any(error["type"] == kind for error in response.json()["detail"])


# ---- a deleted author account ---------------------------------------------------------


def test_deleting_a_panelist_account_keeps_their_comment_as_a_former_member(world):
    client, ids = world
    _let_panelists_reach_every_check()
    theirs = _created(
        client, ids["run_pdf"], ids["p1"], body="Left before the defense.", panel=True
    )

    _run_sql(os.environ["DATABASE_URL"], "DELETE FROM instructor WHERE id = $1", ids["p1"])

    rows = _run_sql(
        os.environ["DATABASE_URL"],
        "SELECT author_id, deleted_at FROM manuscript_comment WHERE id = $1",
        theirs["id"],
    )
    assert rows[0]["author_id"] is None and rows[0]["deleted_at"] is None
    listed = client.get(f"/check-runs/{ids['run_pdf']}/comments", headers=_as(ids["a"])).json()
    assert listed["items"][0]["author"] == {
        "id": None,
        "display_name": "Former panel member",
        "role": None,
    }
    assert listed["items"][0]["is_mine"] is False
    text = " ".join(_export_text(client, ids["run_pdf"], ids["a"]).split())
    assert "Page 1: Former panel member" in text
    assert "Left before the defense." in text
    # Nobody can edit it; the owning instructor can still delete it.
    url = f"/check-runs/{ids['run_pdf']}/comments/{theirs['id']}"
    _error(client.patch(url, json={"body": "x"}, headers=_as(ids["a"])), 403, "forbidden")
    assert client.delete(url, headers=_as(ids["a"])).status_code == 204


def test_a_comment_with_no_author_is_hidden_from_panelists(world):
    client, ids = world
    _let_panelists_reach_every_check()
    theirs = _created(client, ids["run_pdf"], ids["p1"], panel=True)
    _run_sql(os.environ["DATABASE_URL"], "DELETE FROM instructor WHERE id = $1", ids["p1"])
    url = f"/panel/check-runs/{ids['run_pdf']}/comments"

    assert client.get(url, headers=_as(ids["p2"])).json()["total"] == 0
    _error(client.delete(f"{url}/{theirs['id']}", headers=_as(ids["p2"])), 404, "not_found")


# ---- the prepared-PDF marker ------------------------------------------------------------


def _marker(url: str, run_id: int) -> str:
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.comments.service import comments_marker
    from app.db import sqlalchemy_url

    async def go():
        engine = create_async_engine(sqlalchemy_url(url))
        try:
            async with async_sessionmaker(engine)() as session:
                return await comments_marker(session, run_id)
        finally:
            await engine.dispose()

    return asyncio.run(go())


def test_the_marker_changes_on_an_edit_or_delete_dated_before_a_newer_comment(world):
    client, ids = world
    url, run = os.environ["DATABASE_URL"], ids["run_pdf"]
    older = _created(client, run, ids["a"])
    _created(client, run, ids["a"])
    before = _marker(url, run)

    # An edit whose transaction started before the newer comment was created
    # carries an earlier time than that comment, as now() would give it.
    _run_sql(
        url,
        "UPDATE manuscript_comment SET body = 'changed', edited_at = created_at WHERE id = $1",
        older["id"],
    )
    after_edit = _marker(url, run)
    _run_sql(
        url,
        "UPDATE manuscript_comment SET deleted_at = created_at WHERE id = $1",
        older["id"],
    )
    after_delete = _marker(url, run)

    assert len({before, after_edit, after_delete}) == 3


def test_the_marker_changes_when_an_author_is_renamed(world):
    client, ids = world
    url, run = os.environ["DATABASE_URL"], ids["run_pdf"]
    _created(client, run, ids["a"])
    before = _marker(url, run)
    _run_sql(url, "UPDATE instructor SET display_name = 'Prof A. Santos' WHERE id = $1", ids["a"])
    assert _marker(url, run) != before


def test_the_marker_is_stable_when_nothing_changes(world):
    client, ids = world
    url, run = os.environ["DATABASE_URL"], ids["run_pdf"]
    assert _marker(url, run) == _marker(url, run)
    _created(client, run, ids["a"])
    assert _marker(url, run) == _marker(url, run)


# ---- privacy -------------------------------------------------------------------------


def test_comment_text_never_reaches_logs_or_audit(world, caplog):
    client, ids = world
    run = ids["run_pdf"]
    caplog.set_level(logging.DEBUG)

    created = _created(
        client, run, ids["a"], body=SECRET_TEXT, anchor=_pdf_anchor(quote=SECRET_TEXT)
    )
    url = f"/check-runs/{run}/comments/{created['id']}"
    client.patch(url, json={"body": SECRET_TEXT + " edited"}, headers=_as(ids["a"]))
    client.get(f"/check-runs/{run}/comments", headers=_as(ids["a"]))
    client.delete(url, headers=_as(ids["a"]))

    assert SECRET_TEXT not in caplog.text
    audit = _run_sql(
        os.environ["DATABASE_URL"],
        "SELECT event_type, payload::text AS payload FROM audit_log"
        " WHERE event_type LIKE 'manuscript_comment_%' ORDER BY id",
    )
    assert [row["event_type"] for row in audit] == [
        "manuscript_comment_created",
        "manuscript_comment_edited",
        "manuscript_comment_deleted",
    ]
    for row in audit:
        assert SECRET_TEXT not in row["payload"]
    assert all(str(created["id"]) in row["payload"] for row in audit)


def test_the_instructor_sees_comment_events_in_the_audit_log(world):
    client, ids = world
    _created(client, ids["run_pdf"], ids["a"])
    listed = client.get(
        "/audit", params={"event_type": "manuscript_comment_created"}, headers=_as(ids["a"])
    ).json()
    assert listed["total"] == 1
    assert listed["items"][0]["check_run_id"] == ids["run_pdf"]
    other = client.get(
        "/audit", params={"event_type": "manuscript_comment_created"}, headers=_as(ids["b"])
    ).json()
    assert other["total"] == 0
