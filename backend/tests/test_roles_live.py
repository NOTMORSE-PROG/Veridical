"""D-043: the panel judges, the chair records the result, the instructor
facilitates and reads. Through the HTTP surface, on the same seeded world as
the panel sheet tests (they share the scratch database and its data).

Needs a live Postgres (same convention as test_panel_sheets_live.py).
"""

# Fixtures are imported from the panel sheet tests so both share one world.
# ruff: noqa: F811
import asyncio
import json
import os
import threading
import time

import pytest

from tests.test_panel_sheets_live import (  # noqa: F401  (fixtures and helpers)
    OVERRIDE_REASON,
    SECRET_GROUP_LABEL,
    _as,
    _assign,
    _fill_and_submit,
    _instructor_pdf_text,
    _post,
    _put,
    _run_sql,
    _sheet,
    scratch_url,
    world,
)

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

NOTE = "The panel read the manuscript closely and agrees."
LEVELS_FOR_SUBMIT = {"escalated": "Developing", "talk": "Proficient", "talk2": "Exemplary"}


def _chair(client, ids, group, panelist, instructor="a"):
    return client.put(
        f"/groups/{ids[group]}/panel/chair",
        json={"panelist_id": ids[panelist] if panelist else None},
        headers=_as(ids[instructor]),
    )


def _flag_id(url: str, ids: dict) -> int:
    rows = _run_sql(
        url,
        "SELECT flag.id FROM flag JOIN check_result ON check_result.id = flag.check_result_id "
        "WHERE check_result.check_run_id = $1 ORDER BY flag.id",
        ids["run1"],
    )
    return rows[0]["id"]


def _revision(client, ids, panelist, run="run1") -> int:
    body = client.get(f"/panel/check-runs/{ids[run]}/report", headers=_as(ids[panelist])).json()
    return body["report"]["assessment_revision"]


def _finding(client, ids, panelist, flag_id, action, body, run="run1"):
    return client.post(
        f"/panel/check-runs/{ids[run]}/findings/{flag_id}/{action}",
        json=body,
        headers=_as(ids[panelist]),
    )


def _decide(client, ids, panelist, decision="approved", note=NOTE, run="run1"):
    return client.post(
        f"/panel/check-runs/{ids[run]}/decision",
        json={
            "decision": decision,
            "note": note,
            "expected_revision": _revision(client, ids, panelist, run),
        },
        headers=_as(ids[panelist]),
    )


def _count(url: str, sql: str, *args) -> int:
    return _run_sql(url, sql, *args)[0]["n"]


# ---- the chair is named by the instructor, one per group ---------------------


def test_naming_a_chair_clears_the_previous_one(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    first = _chair(client, ids, "g1", "p1")
    assert first.status_code == 200, first.text
    assert first.json()["chair_id"] == ids["p1"]
    second = _chair(client, ids, "g1", "p2").json()
    assert second["chair_id"] == ids["p2"]
    assert [m["is_chair"] for m in second["panelists"]] == [False, True]
    assert _count(url, "SELECT count(*) AS n FROM panel_assignment WHERE is_chair") == 1
    read = client.get(f"/groups/{ids['g1']}/panel", headers=_as(ids["a"])).json()
    assert read["chair_id"] == ids["p2"]
    # Clearing leaves the group without a chair.
    assert _chair(client, ids, "g1", None).json()["chair_id"] is None
    audit = _run_sql(
        url, "SELECT payload FROM audit_log WHERE event_type = 'panel_chair_changed' ORDER BY id"
    )
    assert len(audit) == 3


def test_the_database_refuses_a_second_chair_in_one_group(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    with pytest.raises(Exception) as raised:
        _run_sql(
            url,
            "UPDATE panel_assignment SET is_chair = true WHERE group_id = $1 AND panelist_id = $2",
            ids["g1"],
            ids["p2"],
        )
    assert "uq_panel_assignment_one_chair" in str(raised.value)


def test_only_an_active_member_of_the_panel_can_be_chair(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    for who in ("p3", "off", "q"):
        response = _chair(client, ids, "g1", who)
        assert response.status_code == 422, (who, response.text)
        assert response.json()["error"]["details"]["reason"] == "chair_not_eligible"
    # Another instructor's group is not found; a panelist is not an instructor.
    assert _chair(client, ids, "gb", "p1").status_code == 404
    assert _chair(client, ids, "g1", "p1", instructor="p1").status_code == 403
    assert (
        client.get(f"/groups/{ids['g1']}/panel", headers=_as(ids["a"])).json()["chair_id"] is None
    )


def test_removing_the_chair_from_the_panel_leaves_the_group_without_one(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    body = _assign(client, ids, "g1", ["p2"]).json()
    assert body["chair_id"] is None
    assert _count(url, "SELECT count(*) AS n FROM panel_assignment WHERE is_chair") == 0
    removed = _run_sql(
        url,
        "SELECT payload FROM audit_log WHERE event_type = 'panel_assignment_changed' "
        "ORDER BY id DESC LIMIT 1",
    )
    assert f'"chair_removed": {ids["p1"]}' in removed[0]["payload"]


def test_panel_pages_say_who_the_chair_is_and_whether_you_are(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    overview = client.get("/panel-overview", headers=_as(ids["a"])).json()
    g1 = next(item for item in overview["items"] if item["group_id"] == ids["g1"])
    assert g1["chair_id"] == ids["p1"]
    assert [p["is_chair"] for p in g1["panelists"]] == [True, False]
    for who, is_chair in (("p1", True), ("p2", False)):
        home = client.get("/panel/home", headers=_as(ids[who])).json()
        group = home["items"][0]
        assert group["chair"]["panelist_id"] == ids["p1"]
        assert group["chair"]["is_you"] is is_chair and group["is_chair"] is is_chair
        sheet = _sheet(client, ids, who).json()
        assert sheet["chair"]["display_name"] == "Dr. One" and sheet["is_chair"] is is_chair
        report = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids[who])).json()
        assert report["chair"]["is_you"] is is_chair and report["is_chair"] is is_chair
    comparison = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"])).json()
    assert comparison["chair"]["panelist_id"] == ids["p1"]
    assert [p["is_chair"] for p in comparison["panelists"]] == [True, False]


# ---- the instructor reads and sets up, and no longer judges ------------------


def _judgment_requests(client, ids, url) -> list[tuple[str, str, dict]]:
    """Every route an instructor used to judge with, each with a body that
    would have been accepted, so a refusal cannot be a validation answer."""
    flag = _flag_id(url, ids)
    escalated = _run_sql(
        url,
        "SELECT id FROM check_result WHERE check_run_id = $1 AND outcome = 'escalated'",
        ids["run1"],
    )[0]["id"]
    run = f"/check-runs/{ids['run1']}"
    criterion = f"{run}/criteria/{ids['c_decided']}/judgment"
    return [
        ("POST", f"/flags/{flag}/annotate", {"annotation": "A note."}),
        ("POST", f"/flags/{flag}/override", {"expected_revision": 0, "reason": OVERRIDE_REASON}),
        ("POST", f"/flags/{flag}/confirm-finding", {"expected_revision": 0}),
        (
            "POST",
            f"/flags/{flag}/confirm-source",
            {"expected_revision": 0, "reason": "I checked the source myself."},
        ),
        ("POST", f"/flags/{flag}/correct-values", {"expected_revision": 0, "values": {"n": 1}}),
        (
            "POST",
            f"{run}/flags/bulk-resolve",
            {"action": "confirm", "flag_ids": [flag], "expected_revision": 0},
        ),
        (
            "POST",
            f"{run}/escalated/{escalated}/resolve",
            {
                "resolution": "mark_pass",
                "reason": "The criterion is met in chapter two.",
                "expected_revision": 0,
            },
        ),
        ("POST", f"{criterion}/records", {"expected_revision": 0, "level_name": "Proficient"}),
        ("POST", f"{criterion}/revisions", {"expected_revision": 0, "level_name": "Proficient"}),
        ("POST", f"{run}/decision", {"decision": "approved", "expected_revision": 0}),
        (
            "POST",
            f"{run}/reopen",
            {"expected_revision": 0, "reason": "Reopening to look again."},
        ),
    ]


def _state(url: str) -> tuple:
    return (
        _count(url, "SELECT count(*) AS n FROM audit_log"),
        _run_sql(url, "SELECT overridden, finding_confirmed, annotation FROM flag ORDER BY id"),
        _run_sql(
            url,
            "SELECT decision, assessment_revision FROM readiness_report ORDER BY id",
        ),
        _run_sql(url, "SELECT outcome FROM check_result ORDER BY id"),
    )


def test_an_instructor_is_refused_on_every_judgment_route_and_nothing_changes(world):
    client, ids, url = world
    before = _state(url)
    requests = _judgment_requests(client, ids, url)
    assert len(requests) == 11
    for method, path, body in requests:
        response = client.request(method, path, json=body, headers=_as(ids["a"]))
        assert response.status_code == 403, (path, response.text)
        error = response.json()["error"]
        assert error["code"] == "forbidden", path
        assert "the panel judges" in error["message"].lower(), path
    assert _state(url) == before
    # A panelist asking for an instructor route is still refused as before.
    assert (
        client.post(
            f"/check-runs/{ids['run1']}/decision",
            json={"decision": "approved", "expected_revision": 0},
            headers=_as(ids["p1"]),
        ).status_code
        == 403
    )
    # Nobody signed in: still the sign-in answer.
    assert client.post(f"/check-runs/{ids['run1']}/reopen", json={}).status_code == 401


def test_an_instructor_still_reads_everything_and_still_sets_up(world):
    client, ids, url = world
    headers = _as(ids["a"])
    flag = _flag_id(url, ids)
    run = f"/check-runs/{ids['run1']}"
    for path in (
        f"{run}/report",
        f"{run}/flags",
        f"{run}/escalated",
        f"{run}/panel",
        f"/flags/{flag}",
        f"/flags/{flag}/history",
        "/stats",
        "/stats/rubrics",
        "/panel-overview",
    ):
        assert client.get(path, headers=headers).status_code == 200, path
    # The setup half is untouched: assign a panel, name a chair, reopen a sheet.
    assert _assign(client, ids, "g1", ["p1"]).status_code == 200
    assert _chair(client, ids, "g1", "p1").status_code == 200
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    sheets = client.get(f"{run}/panel", headers=headers).json()["panelists"]
    sheet = next(p for p in sheets if p["panelist_id"] == ids["p1"])
    reopened = client.post(
        f"{run}/panel/sheets/{sheet['sheet_id']}/reopen",
        json={"expected_revision": sheet["revision"]},
        headers=headers,
    )
    assert reopened.status_code == 200, reopened.text


def test_an_earlier_instructor_resolution_stays_readable_with_who_recorded_it(world):
    client, ids, url = world
    _run_sql(
        url,
        "UPDATE readiness_report SET decision = 'returned', decided_at = now(), "
        "decision_note = 'Earlier note', decided_by_instructor_id = $1 WHERE check_run_id = $2",
        ids["a"],
        ids["run1"],
    )
    report = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    assert report["decision"] == "returned"
    record = report["result_record"]
    assert record["recorded_by_name"] == "Prof A" and record["recorded_by_role"] == "instructor"
    assert record["note"] == "Earlier note" and record["missing_sheets"] is None


# ---- panelists act on findings together --------------------------------------


def test_a_panelist_dismisses_a_finding_and_everyone_sees_the_same_state(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    flag = _flag_id(url, ids)
    response = _finding(
        client,
        ids,
        "p1",
        flag,
        "override",
        {"reason": "The match is a quotation.", "expected_revision": _revision(client, ids, "p1")},
    )
    assert response.status_code == 200, response.text
    card = response.json()["flags"][0]
    assert card["overridden"] is True
    assert card["last_action"] == "dismissed" and card["last_actor_name"] == "Dr. One"
    assert card["last_actor_role"] == "panelist"
    assert card["state_note"] == "The match is a quotation."
    # Another panelist, before submitting anything, sees the one shared state.
    other = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p2"])).json()
    seen = other["flags"][0]
    assert seen["overridden"] is True and seen["last_actor_name"] == "Dr. One"
    # The instructor sees it too, and the history says who.
    report_flags = client.get(f"/check-runs/{ids['run1']}/flags", headers=_as(ids["a"])).json()
    assert report_flags[0]["overridden"] is True
    history = client.get(f"/flags/{flag}/history", headers=_as(ids["a"])).json()["items"]
    assert [(i["action"], i["actor_name"], i["actor_role"]) for i in history] == [
        ("dismissed", "Dr. One", "panelist")
    ]
    # The audit names the acting account, not the owner of the check.
    audit = _run_sql(
        url, "SELECT payload FROM audit_log WHERE event_type = 'flag_overridden' ORDER BY id"
    )
    assert len(audit) == 1
    payload = audit[0]["payload"]
    assert f'"actor_id": {ids["p1"]}' in payload and '"actor_role": "panelist"' in payload
    assert f'"owner_instructor_id": {ids["a"]}' in payload
    # No other panelist's or the matched group's words leak into what was returned.
    assert SECRET_GROUP_LABEL not in response.text and SECRET_GROUP_LABEL not in other["flags"][0]


def test_panelists_can_confirm_annotate_and_resolve_in_bulk(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    flag = _flag_id(url, ids)
    confirmed = _finding(
        client,
        ids,
        "p1",
        flag,
        "confirm-finding",
        {"note": "I agree.", "expected_revision": _revision(client, ids, "p1")},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["flags"][0]["finding_confirmed"] is True
    noted = _finding(client, ids, "p2", flag, "annotate", {"annotation": "See page 3."})
    assert noted.status_code == 200, noted.text
    card = noted.json()["flags"][0]
    assert card["annotation"] == "See page 3." and card["annotation_by_name"] == "Dr. Two"
    # The second panelist reverses the first: one state, last action wins.
    bulk = client.post(
        f"/panel/check-runs/{ids['run1']}/findings/bulk-resolve",
        json={
            "action": "dismiss",
            "flag_ids": [flag],
            "reason": "On reflection it is quoted.",
            "expected_revision": _revision(client, ids, "p2"),
        },
        headers=_as(ids["p2"]),
    )
    assert bulk.status_code == 200, bulk.text
    body = bulk.json()
    assert body["flags"][0]["overridden"] is True and body["batch_id"]
    assert body["flags"][0]["finding_confirmed"] is False
    history = client.get(
        f"/panel/check-runs/{ids['run1']}/findings/{flag}/history", headers=_as(ids["p1"])
    ).json()["items"]
    assert [(i["action"], i["actor_name"]) for i in history] == [
        ("confirmed", "Dr. One"),
        ("annotated", "Dr. Two"),
        ("dismissed", "Dr. Two"),
    ]


def test_a_panelists_manuscript_view_carries_a_region_for_each_finding(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    flag = _flag_id(url, ids)
    viewer = client.get(f"/panel/check-runs/{ids['run1']}/document", headers=_as(ids["p1"]))
    assert viewer.status_code == 200, viewer.text
    assert flag in [region["flag_id"] for region in viewer.json()["regions"]]


def test_every_panelists_note_stays_on_the_finding(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    flag = _flag_id(url, ids)
    first = _finding(client, ids, "p1", flag, "annotate", {"annotation": "Check the table."})
    assert first.status_code == 200, first.text
    second = _finding(client, ids, "p2", flag, "annotate", {"annotation": "Agree, page 3."})
    assert second.status_code == 200, second.text
    notes = second.json()["flags"][0]["notes"]
    assert [(n["author_name"], n["text"], n["is_you"]) for n in notes] == [
        ("Dr. One", "Check the table.", False),
        ("Dr. Two", "Agree, page 3.", True),
    ]
    # The latest note keeps its old single-field home for older readers.
    assert second.json()["flags"][0]["annotation"] == "Agree, page 3."
    again = _finding(client, ids, "p1", flag, "annotate", {"annotation": "A second thought."})
    assert [n["text"] for n in again.json()["flags"][0]["notes"]] == [
        "Check the table.",
        "Agree, page 3.",
        "A second thought.",
    ]
    # The instructor reads the same notes on the finding, with authors.
    detail = client.get(f"/flags/{flag}", headers=_as(ids["a"])).json()
    assert [(n["author_name"], n["text"]) for n in detail["notes"]] == [
        ("Dr. One", "Check the table."),
        ("Dr. Two", "Agree, page 3."),
        ("Dr. One", "A second thought."),
    ]


def test_the_words_given_with_an_action_stay_in_the_notes_too(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    flag = _flag_id(url, ids)
    revision = _revision(client, ids, "p1")
    first = _finding(
        client,
        ids,
        "p1",
        flag,
        "confirm-finding",
        {"note": "Looks wrong to me.", "expected_revision": revision},
    )
    assert first.status_code == 200, first.text
    second = _finding(
        client,
        ids,
        "p2",
        flag,
        "override",
        {
            "reason": "A one-tailed test was used.",
            "expected_revision": _revision(client, ids, "p2"),
        },
    )
    assert second.status_code == 200, second.text
    notes = second.json()["flags"][0]["notes"]
    assert [(n["author_name"], n["action"], n["text"]) for n in notes] == [
        ("Dr. One", "confirmed", "Looks wrong to me."),
        ("Dr. Two", "dismissed", "A one-tailed test was used."),
    ]


def test_an_instructors_earlier_words_are_not_shown_to_panelists(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    flag = _flag_id(url, ids)
    check_result = _run_sql(url, "SELECT check_result_id AS id FROM flag WHERE id = $1", flag)[0]
    _run_sql(
        url,
        "INSERT INTO audit_log (event_type, check_run_id, payload) VALUES "
        "('flag_overridden', $1, $2::jsonb)",
        ids["run1"],
        json.dumps(
            {
                "flag_id": flag,
                "check_result_id": check_result["id"],
                "instructor_id": ids["a"],
                "reason": OVERRIDE_REASON,
            }
        ),
    )
    mine = client.get(
        f"/panel/check-runs/{ids['run1']}/findings/{flag}/history", headers=_as(ids["p1"])
    )
    assert mine.status_code == 200
    assert OVERRIDE_REASON not in mine.text
    assert mine.json()["items"][0]["actor_role"] == "instructor"
    report = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p1"]))
    assert OVERRIDE_REASON not in report.text
    # The instructor still reads their own words in the history.
    theirs = client.get(f"/flags/{flag}/history", headers=_as(ids["a"])).json()["items"]
    assert theirs[0]["note"] == OVERRIDE_REASON


def test_finding_actions_follow_the_assignment_and_the_check(world):
    client, ids, url = world
    flag = _flag_id(url, ids)
    body = {"reason": "Not an issue here.", "expected_revision": 0}
    path = f"/panel/check-runs/{ids['run1']}/findings/{flag}/override"
    # Not assigned to anyone's panel, assigned elsewhere, another instructor's.
    _assign(client, ids, "g2", ["p3"])
    _assign(client, ids, "g1", ["p1"])
    before = _state(url)
    _run_sql(url, "DELETE FROM panel_assignment WHERE group_id = $1", ids["g1"])
    for who in ("p1", "p3", "q"):
        assert client.post(path, json=body, headers=_as(ids[who])).status_code == 404, who
    # An instructor is not a panelist.
    assert client.post(path, json=body, headers=_as(ids["a"])).status_code == 403
    assert _state(url) == before
    # Reaching one check does not open another check's finding.
    _run_sql(
        url,
        "INSERT INTO panel_assignment (group_id, panelist_id, assigned_by) VALUES ($1, $2, $3)",
        ids["g1"],
        ids["p1"],
        ids["a"],
    )
    other = f"/panel/check-runs/{ids['run2']}/findings/{flag}/override"
    assert client.post(other, json=body, headers=_as(ids["p1"])).status_code == 404
    assert (
        client.get(
            f"/panel/check-runs/{ids['run2']}/findings/{flag}/history", headers=_as(ids["p1"])
        ).status_code
        == 404
    )
    assert _state(url) == before
    # A switched-off account reaches nothing.
    _run_sql(url, "UPDATE instructor SET deactivated_at = now() WHERE id = $1", ids["p1"])
    assert client.post(path, json=body, headers=_as(ids["p1"])).status_code in (401, 404)
    assert _state(url) == before


# ---- the chair records the result --------------------------------------------


def test_only_the_chair_records_and_only_after_their_own_sheet(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2", "p3"])
    _chair(client, ids, "g1", "p1")
    # Another panelist of the group: refused. Outside the group: not found.
    assert _decide(client, ids, "p2").status_code == 403
    for outsider in ("q", "a"):
        response = client.post(
            f"/panel/check-runs/{ids['run1']}/decision",
            json={"decision": "approved", "note": NOTE, "expected_revision": 0},
            headers=_as(ids[outsider]),
        )
        assert response.status_code == (404 if outsider == "q" else 403), outsider
    # The chair before their own sheet is in.
    refused = _decide(client, ids, "p1")
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "panel_chair_sheet_required"
    _sheet(client, ids, "p1")
    assert _decide(client, ids, "p1").status_code == 409
    assert _count(url, "SELECT count(*) AS n FROM readiness_report WHERE decision IS NOT NULL") == 0


def test_the_chair_records_with_missing_sheets_named_and_the_record_is_kept(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2", "p3"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _sheet(client, ids, "p2")  # a draft: still not a submitted sheet
    # An escalated criterion is still open on this report; it does not hold
    # the chair back.
    response = _decide(client, ids, "p1")
    assert response.status_code == 200, response.text
    body = response.json()
    result = body["report"]["result"]
    assert result["decision"] == "approved" and result["note"] == NOTE
    assert result["recorded_by_name"] == "Dr. One" and result["recorded_by_role"] == "panel_chair"
    assert result["missing_sheets"] == ["Dr. Three", "Dr. Two"]
    assert body["result_recorded"] is True
    stored = _run_sql(
        url,
        "SELECT decision, decided_by_instructor_id, decision_missing_sheets "
        "FROM readiness_report WHERE check_run_id = $1",
        ids["run1"],
    )[0]
    assert stored["decided_by_instructor_id"] == ids["p1"]
    assert "Dr. Two" in stored["decision_missing_sheets"]
    audit = _run_sql(
        url, "SELECT payload FROM audit_log WHERE event_type = 'report_decided' ORDER BY id"
    )
    assert f'"actor_id": {ids["p1"]}' in audit[0]["payload"]
    assert '"actor_role": "panel_chair"' in audit[0]["payload"]
    # The instructor reads the same record.
    seen = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    assert seen["result_record"]["missing_sheets"] == ["Dr. Three", "Dr. Two"]
    # Recording again is refused.
    again = _decide(client, ids, "p1", decision="rejected")
    assert again.status_code == 409


def test_a_result_that_differs_from_the_systems_reading_needs_a_reason(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    report = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    # Whatever the system read, a decision that disagrees with it is explained.
    differing = "rejected" if report["status"] == "ready" else "approved"
    if (differing, report["status"]) in {
        ("approved", "not_ready"),
        ("approved", "conditionally_ready"),
        ("approved", "needs_review"),
        ("rejected", "ready"),
        ("rejected", "needs_review"),
    }:
        refused = _decide(client, ids, "p1", decision=differing, note=None)
        assert refused.status_code == 409
        assert "disagrees with VERIDICAL" in refused.json()["error"]["message"]


def test_a_recorded_result_freezes_sheets_and_findings_until_the_chair_reopens(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    flag = _flag_id(url, ids)
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    sheet = _sheet(client, ids, "p2").json()
    assert _decide(client, ids, "p1").status_code == 200

    frozen = _put(client, ids, "p2", "c_talk", "Proficient", sheet["revision"])
    assert frozen.status_code == 409
    assert frozen.json()["error"]["code"] == "panel_result_recorded"
    for action, body in (
        ("annotate", {"annotation": "Late note."}),
        ("override", {"reason": "Too late now.", "expected_revision": 0}),
        ("confirm-finding", {"expected_revision": 0}),
    ):
        response = _finding(client, ids, "p2", flag, action, body)
        assert response.status_code == 409, (action, response.text)
        assert response.json()["error"]["code"] == "panel_result_recorded", action
    assert (
        client.post(
            f"/panel/check-runs/{ids['run1']}/findings/bulk-resolve",
            json={"action": "confirm", "flag_ids": [flag], "expected_revision": 0},
            headers=_as(ids["p2"]),
        ).status_code
        == 409
    )
    own = _sheet(client, ids, "p2").json()
    assert own["editable"] is False and own["result_recorded"] is True
    # The instructor cannot hand a sheet back while a result stands.
    comparison = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"])).json()
    mine = next(p for p in comparison["panelists"] if p["panelist_id"] == ids["p1"])
    reopen_sheet = client.post(
        f"/check-runs/{ids['run1']}/panel/sheets/{mine['sheet_id']}/reopen",
        json={"expected_revision": mine["revision"]},
        headers=_as(ids["a"]),
    )
    assert reopen_sheet.status_code == 409

    # Only the chair reopens, with a reason.
    path = f"/panel/check-runs/{ids['run1']}/reopen"
    revision = _revision(client, ids, "p1")
    reason = {"reason": "A panelist wants to correct a level.", "expected_revision": revision}
    assert client.post(path, json=reason, headers=_as(ids["p2"])).status_code == 403
    assert client.post(
        path, json={**reason, "reason": "x"}, headers=_as(ids["p1"])
    ).status_code in (
        409,
        422,
    )
    reopened = client.post(path, json=reason, headers=_as(ids["p1"]))
    assert reopened.status_code == 200, reopened.text
    assert (
        reopened.json()["result_recorded"] is False and reopened.json()["report"]["result"] is None
    )
    assert _put(client, ids, "p2", "c_talk", "Proficient", sheet["revision"]).status_code == 200
    stored = _run_sql(
        url,
        "SELECT decision, decision_missing_sheets FROM readiness_report WHERE check_run_id = $1",
        ids["run1"],
    )[0]
    assert stored["decision"] is None and stored["decision_missing_sheets"] is None
    events = _run_sql(
        url, "SELECT payload FROM audit_log WHERE event_type = 'report_reopened' ORDER BY id"
    )
    assert f'"actor_id": {ids["p1"]}' in events[0]["payload"]
    # Reopening with nothing recorded is refused.
    again = client.post(
        path,
        json={**reason, "expected_revision": _revision(client, ids, "p1")},
        headers=_as(ids["p1"]),
    )
    assert again.status_code == 409


def test_the_chair_reads_other_panelists_submitted_sheets_and_never_their_drafts(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2", "p3"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _fill_and_submit(client, ids, "p2", LEVELS_FOR_SUBMIT)
    draft = _sheet(client, ids, "p3").json()
    path = f"/panel/check-runs/{ids['run1']}/panel"
    # Not for other panelists, not for people outside the group.
    assert client.get(path, headers=_as(ids["p2"])).status_code == 403
    assert client.get(path, headers=_as(ids["q"])).status_code == 404
    view = client.get(path, headers=_as(ids["p1"]))
    assert view.status_code == 200, view.text
    body = view.json()
    states = {p["panelist_id"]: p["state"] for p in body["panelists"]}
    assert states == {ids["p1"]: "submitted", ids["p2"]: "submitted", ids["p3"]: "not_submitted"}
    shown = {
        e["panelist_id"] for s in body["sections"] for c in s["criteria"] for e in c["entries"]
    }
    assert shown == {ids["p1"], ids["p2"]}
    assert draft["sheet_id"] not in {p["sheet_id"] for p in body["panelists"]}
    assert body["chair"]["is_you"] is True


# ---- the panel's mean is the official points ----------------------------------


def _section(report: dict, title: str) -> dict:
    return next(s for s in report["rubric_sections"] if s["title"] == title)


def test_rubric_points_are_the_mean_of_submitted_sheets(world):
    client, ids, _ = world
    headers = _as(ids["a"])
    run = f"/check-runs/{ids['run1']}"
    _assign(client, ids, "g1", ["p1", "p2"])
    waiting = _section(client.get(f"{run}/report", headers=headers).json(), "Paper rubric")
    assert waiting["rating_basis"] == "waiting" and waiting["panel_state"] == "waiting"
    assert waiting["panel_points"] is None and waiting["meets_pass_mark"] is None
    assert waiting["panel_sheets"] == 0 and waiting["panel_assigned"] == 2
    overview = client.get("/stats/rubrics", headers=headers).json()["rubrics"]
    paper = next(r for r in overview if r["title"] == "Paper rubric")
    assert (paper["met"], paper["not_met"], paper["not_stated"]) == (0, 0, 2)
    assert paper["waiting_for_panel"] == 2

    # P1: 3 + 2 + 3 = 8 of 12; P2 sets the escalated row higher: 3 + 4 + 3 = 10.
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    one = _section(client.get(f"{run}/report", headers=headers).json(), "Paper rubric")
    assert one["panel_points"] == 8.0 and one["panel_max_points"] == 12.0
    assert one["panel_sheets"] == 1 and one["rating_basis"] == "panel"
    assert one["panel_state"] == "below" and one["meets_pass_mark"] is False
    _fill_and_submit(
        client, ids, "p2", {"escalated": "Exemplary", "talk": "Proficient", "talk2": "Exemplary"}
    )
    both = _section(client.get(f"{run}/report", headers=headers).json(), "Paper rubric")
    assert both["panel_points"] == 9.0 and both["panel_sheets"] == 2
    assert both["panel_state"] == "below" and both["meets_pass_mark"] is False
    # The comparison the instructor reads agrees with the report.
    comparison = client.get(f"{run}/panel", headers=headers).json()
    assert comparison["sections"][0]["panel_mean_total"] == both["panel_points"]
    # The system's own points stay a suggestion beside them.
    assert "provisional_meets_pass_mark" in both and both["achieved_points"] is not None
    overview = client.get("/stats/rubrics", headers=headers).json()["rubrics"]
    paper = next(r for r in overview if r["title"] == "Paper rubric")
    assert (paper["met"], paper["not_met"], paper["not_stated"]) == (0, 1, 1)


def test_a_met_pass_mark_reads_met_in_the_report_and_the_overview(world):
    client, ids, url = world
    headers = _as(ids["a"])
    _assign(client, ids, "g1", ["p1"])
    # Lower the recorded pass mark so one sheet's 8 of 12 reaches it.
    _run_sql(
        url,
        "UPDATE check_run_rubric SET pass_mark = 60 WHERE check_run_id = $1",
        ids["run1"],
    )
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    section = _section(
        client.get(f"/check-runs/{ids['run1']}/report", headers=headers).json(), "Paper rubric"
    )
    assert section["panel_state"] == "met" and section["meets_pass_mark"] is True
    paper = next(
        r
        for r in client.get("/stats/rubrics", headers=headers).json()["rubrics"]
        if r["title"] == "Paper rubric"
    )
    assert paper["met"] == 1


def test_a_sheet_of_someone_no_longer_on_the_panel_does_not_count(world):
    client, ids, _ = world
    headers = _as(ids["a"])
    _assign(client, ids, "g1", ["p1", "p2"])
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _assign(client, ids, "g1", ["p2"])
    section = _section(
        client.get(f"/check-runs/{ids['run1']}/report", headers=headers).json(), "Paper rubric"
    )
    assert section["panel_sheets"] == 0 and section["panel_state"] == "waiting"


# ---- share link and PDF -------------------------------------------------------


def test_share_link_carries_panel_points_and_the_chairs_result_without_sheets(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    assert _decide(client, ids, "p1").status_code == 200
    link = client.post(f"/check-runs/{ids['run1']}/share", json={}, headers=_as(ids["a"])).json()
    shared = client.get(f"/shared/{link['token']}/report")
    assert shared.status_code == 200
    report = shared.json()["report"]
    section = _section(report, "Paper rubric")
    assert section["panel_points"] == 8.0 and section["panel_sheets"] == 1
    assert section["panel_assigned"] == 2 and section["panel_state"] == "below"
    record = report["result_record"]
    # The link carries the recorder's role and a count, never a name.
    assert record["recorded_by_name"] is None and record["recorded_by_role"] == "panel_chair"
    assert record["decision"] == "approved"
    assert record["missing_sheets"] is None and record["missing_sheet_count"] == 1
    assert report["panel_submitted"] == 1 and report["system_reading_note"]
    # The system's reading is a labelled suggestion, never a recorded grade;
    # recorded points on the link are the panel's mean.
    assert section["achieved_points"] is None and section["rating_percent"] is None
    assert section["suggested_points"] is not None and "suggestion" in section["suggestion_label"]
    levelled = [row for row in section["criteria"] if row["level"] is not None]
    assert levelled and all(row["level_label"] == "System suggestion" for row in levelled)
    assert "recorded grade" not in shared.text.lower()
    assert "Dr. One" not in shared.text and "Dr. Two" not in shared.text
    # Aggregates only: no sheet id, panelist id or address anywhere.
    text = shared.text
    assert "p1@tip.edu.ph" not in text and "sheet_id" not in text and "panelist_id" not in text
    assert "e-mail" not in text.lower()


def test_pdf_prints_the_chairs_result_and_the_system_reading_as_a_suggestion(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    before = _instructor_pdf_text(url, ids["run1"], ids["a"])
    assert "Panel chair's result" in before and "Not recorded" in before
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    assert _decide(client, ids, "p1").status_code == 200
    text = _instructor_pdf_text(url, ids["run1"], ids["a"])
    assert "Panel chair's result" in text
    assert "Recorded by Dr. One, panel chair" in text
    assert "Score sheets not submitted when this was recorded: Dr. Two." in text
    assert "a suggestion" in text
    assert "Paper rubric: panel mean 8 of 12 points, from 1 submitted score sheets." in text
    assert "The panel's mean is below the pass mark." in text


# ---- the dashboard follows the panel ------------------------------------------


def test_dashboard_counts_panel_progress_and_keeps_its_old_counts(world):
    client, ids, _ = world
    headers = _as(ids["a"])
    stats = client.get("/stats", headers=headers).json()
    assert "needs_attention_count" in stats and "ready_to_decide_count" in stats
    progress = stats["panel_progress"]
    # Two finished checks, no panel anywhere.
    assert progress == {
        "with_panel": 0,
        "result_recorded": 0,
        "no_panel_or_chair": 2,
        "panel_without_chair": 0,
        "no_panel": 2,
    }
    _assign(client, ids, "g1", ["p1"])
    progress = client.get("/stats", headers=headers).json()["panel_progress"]
    assert progress["no_panel_or_chair"] == 2  # a panel with no chair still cannot record
    # ...but it is a panel: the split tells it apart from a group with none,
    # and agrees with the Panel page's list of groups that have panelists.
    assert (progress["panel_without_chair"], progress["no_panel"]) == (1, 1)
    overview = client.get("/panel-overview", headers=headers).json()["items"]
    assert sum(1 for g in overview if g["panelists"]) == 1
    assert sum(1 for g in overview if g["panelists"] and g["chair_id"] is None) == 1
    _chair(client, ids, "g1", "p1")
    progress = client.get("/stats", headers=headers).json()["panel_progress"]
    assert progress == {
        "with_panel": 1,
        "result_recorded": 0,
        "no_panel_or_chair": 1,
        "panel_without_chair": 0,
        "no_panel": 1,
    }
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    assert _decide(client, ids, "p1").status_code == 200
    stats = client.get("/stats", headers=headers).json()
    assert stats["panel_progress"] == {
        "with_panel": 0,
        "result_recorded": 1,
        "no_panel_or_chair": 1,
        "panel_without_chair": 0,
        "no_panel": 1,
    }
    overview = client.get("/panel-overview", headers=headers).json()["items"]
    recorded = [g for g in overview if (g["latest_check"] or {}).get("result")]
    assert len(recorded) == stats["panel_progress"]["result_recorded"]
    counted = stats["panel_progress"]
    assert (
        counted["with_panel"] + counted["result_recorded"] + counted["no_panel_or_chair"]
        == stats["manuscripts_checked"]
    )
    assert counted["panel_without_chair"] + counted["no_panel"] == counted["no_panel_or_chair"]


# ---- opening a sheet is not starting it ---------------------------------------


def _states(client, ids) -> dict:
    overview = client.get("/panel-overview", headers=_as(ids["a"])).json()["items"]
    group = next(g for g in overview if g["group_id"] == ids["g1"])
    return {s["panelist_id"]: s["state"] for s in group["latest_check"]["sheets"]}


def _home_state(client, ids, panelist) -> str:
    home = client.get("/panel/home", headers=_as(ids[panelist])).json()
    group = next(g for g in home["items"] if g["group_id"] == ids["g1"])
    return next(c for c in group["checks"] if c["check_run_id"] == ids["run1"])["sheet_state"]


def test_opening_a_sheet_does_not_start_it_until_something_is_saved(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    sheet = _sheet(client, ids, "p2").json()
    assert sheet["state"] == "not_started"
    assert _states(client, ids)[ids["p2"]] == "not_started"
    assert _home_state(client, ids, "p2") == "not_started"
    comparison = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"]))
    seats = {p["panelist_id"]: p["state"] for p in comparison.json()["panelists"]}
    assert seats[ids["p2"]] == "not_started"
    assert _put(client, ids, "p2", "c_talk", "Proficient", sheet["revision"]).status_code == 200
    assert _states(client, ids)[ids["p2"]] == "draft"
    assert _home_state(client, ids, "p2") == "draft"


def test_opening_a_sheet_after_a_result_is_recorded_leaves_no_draft(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    assert _decide(client, ids, "p1").status_code == 200
    before = _count(url, "SELECT count(*) AS n FROM panel_sheet")
    sheet = _sheet(client, ids, "p2")
    assert sheet.status_code == 200
    body = sheet.json()
    assert body["state"] == "not_started" and body["editable"] is False
    assert body["result_recorded"] is True and body["n_entries"] > 0
    assert _count(url, "SELECT count(*) AS n FROM panel_sheet") == before
    assert _states(client, ids)[ids["p2"]] == "not_started"


# ---- History names who acted ----------------------------------------------------


def test_history_entries_for_panel_actions_name_the_actor(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    assert _decide(client, ids, "p1").status_code == 200
    rows = client.get("/audit?page_size=200", headers=_as(ids["a"])).json()["items"]
    by_type: dict[str, list[dict]] = {}
    for row in rows:
        by_type.setdefault(row["event_type"], []).append(row)
    named = {
        "panel_chair_changed": ("Prof A", "instructor"),
        "panel_assignment_changed": ("Prof A", "instructor"),
        "panel_sheet_submitted": ("Dr. One", "panelist"),
        "report_decided": ("Dr. One", "panel_chair"),
    }
    for event, (name, role) in named.items():
        assert by_type.get(event), event
        assert all(r["actor_name"] == name and r["actor_role"] == role for r in by_type[event])


# ---- the desk reads findings, levels and totals the way the instructor does ----


def test_panelist_findings_carry_the_instructors_evidence_and_numbering(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    flag_id = _flag_id(url, ids)
    desk = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p1"])).json()
    card = next(f for f in desk["flags"] if f["id"] == flag_id)
    instructor = client.get(f"/check-runs/{ids['run1']}/flags", headers=_as(ids["a"])).json()
    own = next(f for f in instructor if f["id"] == flag_id)
    # Finding N is the same finding for both roles.
    assert card["ordinal"] == own["ordinal"] >= 1
    assert [f["ordinal"] for f in sorted(desk["flags"], key=lambda f: f["id"])] == sorted(
        f["ordinal"] for f in desk["flags"]
    ) or len({f["ordinal"] for f in desk["flags"]}) == len(desk["flags"])
    detail = client.get(f"/flags/{flag_id}", headers=_as(ids["a"])).json()
    assert detail["ordinal"] == card["ordinal"] and detail["title"] == card["title"]
    assert own["title"] == card["title"]
    assert card["title"] and card["check_family"] == "Originality and reuse check"
    assert card["what_to_check"] and card["location"] == "p. 1"


def test_a_split_panel_is_not_shown_as_one_confirmed_level(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _fill_and_submit(client, ids, "p2", OTHER_LEVELS)
    assert _decide(client, ids, "p1").status_code == 200
    report = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    row = next(r for r in report["results"] if r["criterion_id"] == ids["c_escalated"])
    levels = row["panel_levels"]
    assert levels["n_scored"] == 2 and levels["agree"] is False
    assert {item["level_name"]: item["count"] for item in levels["levels"]} == {
        "Developing": 1,
        "Exemplary": 1,
    }
    # The chair's result confirms nothing on the system's levels: only the
    # row an instructor resolved earlier counts as confirmed.
    assert report["n_criteria_confirmed"] == 1
    agreeing = next(r for r in report["results"] if r["criterion_id"] == ids["c_decided"])
    assert agreeing["panel_levels"]["agree"] is True


def test_the_rubric_states_what_each_total_covers(world):
    client, ids, url = world
    rubric_id = _run_sql(url, "SELECT id FROM rubric WHERE title = 'Paper rubric'")[0]["id"]
    rubric = client.get(f"/rubrics/{rubric_id}", headers=_as(ids["a"])).json()
    points = rubric["points_summary"]
    assert (
        points["panel_max_points"] == points["paper_max_points"] + points["presentation_max_points"]
    )
    assert points["presentation_max_points"] > 0
    assert "written paper" in points["note"] and "presentation" in points["note"]
    # The same total the panel's sheet and the report state.
    _assign(client, ids, "g1", ["p1"])
    sheet = _sheet(client, ids, "p1").json()
    section = next(s for s in sheet["sections"] if s["title"] == "Paper rubric")
    assert section["max_points"] == points["panel_max_points"]
    report = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    assert _section(report, "Paper rubric")["panel_max_points"] == points["panel_max_points"]


def test_a_result_against_the_panels_pass_mark_needs_a_note(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    desk = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p1"])).json()
    rules = desk["decision_note_rules"]
    assert rules["panel_state"] == "below" and rules["min_length"] >= 1
    by_decision = rules["by_decision"]
    assert by_decision["approved"]["note_required"] is True
    assert "panel_pass_mark" in by_decision["approved"]["because"]
    assert "pass mark" in by_decision["approved"]["reason"]
    assert "panel_pass_mark" not in by_decision["returned"]["because"]
    refused = _decide(client, ids, "p1", "approved", note="ok")
    assert refused.status_code == 409 and "pass mark" in refused.text
    assert _decide(client, ids, "p1", "approved", note=NOTE).status_code == 200


def test_a_dismissed_finding_can_be_restored_until_a_result_is_recorded(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    flag_id = _flag_id(url, ids)
    first = _finding(
        client,
        ids,
        "p1",
        flag_id,
        "override",
        {"reason": "Quoted material, cited.", "expected_revision": _revision(client, ids, "p1")},
    )
    assert first.status_code == 200
    card = first.json()["flags"][0]
    assert card["overridden"] is True and card["last_action"] == "dismissed"
    # Another panelist is told the last action was not theirs.
    other = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p2"])).json()
    seen = next(f for f in other["flags"] if f["id"] == flag_id)
    assert seen["last_actor_is_you"] is False and seen["last_actor_name"] == "Dr. One"
    restored = _finding(
        client,
        ids,
        "p2",
        flag_id,
        "restore",
        {"reason": "The quote is not cited.", "expected_revision": _revision(client, ids, "p2")},
    )
    assert restored.status_code == 200, restored.text
    card = restored.json()["flags"][0]
    assert card["overridden"] is False and card["last_action"] == "restored"
    assert card["last_actor_is_you"] is True
    history = client.get(
        f"/panel/check-runs/{ids['run1']}/findings/{flag_id}/history", headers=_as(ids["p2"])
    ).json()
    assert [item["action"] for item in history["items"]] == ["dismissed", "restored"]
    # Only a dismissed finding can be restored.
    again = _finding(
        client,
        ids,
        "p2",
        flag_id,
        "restore",
        {"reason": "Once more.", "expected_revision": _revision(client, ids, "p2")},
    )
    assert again.status_code == 409
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    dismissed = _finding(
        client,
        ids,
        "p1",
        flag_id,
        "override",
        {"reason": "Fine after all.", "expected_revision": _revision(client, ids, "p1")},
    )
    assert dismissed.status_code == 200
    assert _decide(client, ids, "p1").status_code == 200
    after = _finding(
        client,
        ids,
        "p2",
        flag_id,
        "restore",
        {"reason": "Too late.", "expected_revision": _revision(client, ids, "p2")},
    )
    assert after.status_code == 409


# ---- a recorded result rests on a fixed basis ---------------------------------

OTHER_LEVELS = {"escalated": "Exemplary", "talk": "Proficient", "talk2": "Exemplary"}


def _paper(client, ids, headers=None) -> dict:
    report = client.get(
        f"/check-runs/{ids['run1']}/report", headers=headers or _as(ids["a"])
    ).json()
    return _section(report, "Paper rubric")


def _overview_paper(client, ids) -> dict:
    rows = client.get("/stats/rubrics", headers=_as(ids["a"])).json()["rubrics"]
    return next(r for r in rows if r["title"] == "Paper rubric")


def test_a_recorded_result_keeps_the_points_it_was_recorded_with(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _fill_and_submit(client, ids, "p2", OTHER_LEVELS)
    assert _decide(client, ids, "p1").status_code == 200

    snapshot = json.loads(
        _run_sql(
            url,
            "SELECT decision_panel_snapshot::text AS snap FROM readiness_report "
            "WHERE check_run_id = $1",
            ids["run1"],
        )[0]["snap"]
    )
    assert snapshot["submitted"] == 2 and snapshot["submitted_by"] == ["Dr. One", "Dr. Two"]
    assert any(
        item["points"] == "9" and item["sheets"] == 2 for item in snapshot["rubrics"].values()
    )

    before = _paper(client, ids)
    assert (before["panel_points"], before["panel_sheets"]) == (9.0, 2)
    overview_before = _overview_paper(client, ids)

    # The panel changes after the result: one member leaves, another joins.
    _assign(client, ids, "g1", ["p1", "p3"])
    _run_sql(url, "UPDATE instructor SET deactivated_at = now() WHERE id = $1", ids["p3"])
    after = _paper(client, ids)
    for field in ("panel_points", "panel_max_points", "panel_sheets", "panel_assigned"):
        assert after[field] == before[field], field
    assert after["panel_state"] == before["panel_state"] == "below"
    assert _overview_paper(client, ids) == overview_before
    link = client.post(f"/check-runs/{ids['run1']}/share", json={}, headers=_as(ids["a"])).json()
    shared = _section(
        client.get(f"/shared/{link['token']}/report").json()["report"], "Paper rubric"
    )
    assert (shared["panel_points"], shared["panel_sheets"]) == (9.0, 2)
    comparison = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"])).json()
    assert comparison["sections"][0]["panel_mean_total"] == 9.0
    text = _instructor_pdf_text(url, ids["run1"], ids["a"])
    assert "Paper rubric: panel mean 9 of 12 points, from 2 submitted score sheets." in text

    # Reopening throws the snapshot away: the live panel counts again.
    revision = _revision(client, ids, "p1")
    reopened = client.post(
        f"/panel/check-runs/{ids['run1']}/reopen",
        json={"reason": "A sheet needs another look.", "expected_revision": revision},
        headers=_as(ids["p1"]),
    )
    assert reopened.status_code == 200, reopened.text
    stored = _run_sql(
        url,
        "SELECT decision_panel_snapshot IS NULL AS gone FROM readiness_report "
        "WHERE check_run_id = $1",
        ids["run1"],
    )[0]
    assert stored["gone"] is True
    live = _paper(client, ids)
    assert (live["panel_points"], live["panel_sheets"]) == (8.0, 1)


# ---- a write that began before the result cannot land after it ----------------


def _hold_then_write(url: str, statements, locked, release) -> None:
    """Stand in for a request that is mid-write: run the statements in one
    transaction, signal once its row locks are taken, wait to be told to go on,
    then commit. The first statements lock rows the way the real paths do."""
    import asyncpg

    async def go():
        conn = await asyncpg.connect(url)
        try:
            transaction = conn.transaction()
            await transaction.start()
            for sql, args, last_lock in statements:
                await conn.execute(sql, *args)
                if last_lock:
                    locked.set()
                    while not release.is_set():
                        await asyncio.sleep(0.05)
            await transaction.commit()
        finally:
            await conn.close()

    asyncio.run(go())


def _lock_waiters(url: str) -> int:
    """Requests currently waiting on a row lock in this database."""
    return _run_sql(
        url,
        "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() "
        "AND wait_event_type = 'Lock' AND query ILIKE '%FOR UPDATE%' "
        "AND pid <> pg_backend_pid()",
    )[0]["n"]


def _while_holding(statements, call, url: str):
    """Run `call` (a request) while another connection holds the locks the
    statements take, prove from a third connection that the request is waiting
    on a lock, then let the holder go on and commit. Returns the response."""
    locked, release = threading.Event(), threading.Event()
    holder = threading.Thread(target=_hold_then_write, args=(url, statements, locked, release))
    holder.start()
    assert locked.wait(10)
    outcome: dict = {}
    caller = threading.Thread(target=lambda: outcome.setdefault("response", call()))
    caller.start()
    try:
        deadline = time.monotonic() + 10
        while _lock_waiters(url) == 0 and time.monotonic() < deadline:
            time.sleep(0.05)
        assert _lock_waiters(url) >= 1, "the request did not wait on the lock"
        assert "response" not in outcome, "the request finished without waiting"
    finally:
        release.set()
        holder.join()
        caller.join()
    return outcome["response"]


def _during_a_recording(call, url: str, run_id: int):
    statements = [
        ("SELECT 1 FROM readiness_report WHERE check_run_id = $1 FOR UPDATE", (run_id,), True),
        (
            "UPDATE readiness_report SET decision = 'approved', decided_at = now() "
            "WHERE check_run_id = $1",
            (run_id,),
            False,
        ),
    ]
    try:
        return _while_holding(statements, call, url)
    finally:
        _run_sql(
            url,
            "UPDATE readiness_report SET decision = NULL, decided_at = NULL "
            "WHERE check_run_id = $1",
            run_id,
        )


def test_sheet_and_note_writes_that_start_before_a_recording_are_refused_after_it(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1"])
    flag = _flag_id(url, ids)
    revision = _sheet(client, ids, "p1").json()["revision"]
    run = ids["run1"]
    attempts = {
        "entry": lambda: _put(client, ids, "p1", "c_talk", "Proficient", revision),
        "accept-all": lambda: _post(client, ids, "p1", "accept-all", revision),
        "submit": lambda: _post(client, ids, "p1", "submit", revision),
        "annotate": lambda: _finding(client, ids, "p1", flag, "annotate", {"annotation": "Late."}),
    }
    for name, call in attempts.items():
        response = _during_a_recording(call, url, run)
        assert response.status_code == 409, (name, response.text)
        assert response.json()["error"]["code"] == "panel_result_recorded", name
    assert _sheet(client, ids, "p1").json()["revision"] == revision
    assert _run_sql(url, "SELECT annotation FROM flag WHERE id = $1", flag)[0]["annotation"] is None
    # Without a recording in the way the same write goes through.
    assert _put(client, ids, "p1", "c_talk", "Proficient", revision).status_code == 200

    # The instructor's own sheet reopen is covered the same way.
    _assign(client, ids, "g1", ["p1", "p2"])
    _fill_and_submit(client, ids, "p2", OTHER_LEVELS)
    comparison = client.get(f"/check-runs/{run}/panel", headers=_as(ids["a"])).json()
    mine = next(p for p in comparison["panelists"] if p["panelist_id"] == ids["p2"])

    def reopen():
        return client.post(
            f"/check-runs/{run}/panel/sheets/{mine['sheet_id']}/reopen",
            json={"expected_revision": mine["revision"]},
            headers=_as(ids["a"]),
        )

    response = _during_a_recording(reopen, url, run)
    assert response.status_code == 409, response.text
    state = _run_sql(url, "SELECT status FROM panel_sheet WHERE id = $1", mine["sheet_id"])
    assert state[0]["status"] == "submitted"


def test_the_chairs_record_waits_for_sheets_being_written_and_then_counts_them(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _sheet(client, ids, "p2")  # a draft that is being submitted as the chair records
    revision = _revision(client, ids, "p1")
    # A submit in flight takes the report lock, then its sheet, and writes.
    statements = [
        (
            "SELECT 1 FROM readiness_report WHERE check_run_id = $1 FOR UPDATE",
            (ids["run1"],),
            False,
        ),
        (
            "SELECT 1 FROM panel_sheet WHERE check_run_id = $1 AND panelist_id = $2 FOR UPDATE",
            (ids["run1"], ids["p2"]),
            True,
        ),
        (
            "UPDATE panel_sheet SET status = 'submitted', submitted_at = now() "
            "WHERE check_run_id = $1 AND panelist_id = $2",
            (ids["run1"], ids["p2"]),
            False,
        ),
    ]
    response = _while_holding(
        statements,
        lambda: client.post(
            f"/panel/check-runs/{ids['run1']}/decision",
            json={"decision": "approved", "note": NOTE, "expected_revision": revision},
            headers=_as(ids["p1"]),
        ),
        url,
    )
    assert response.status_code == 200, response.text
    # The record was made from the sheets as they were once the lock was
    # free: the second sheet counts and nobody is named as missing.
    assert response.json()["report"]["result"]["missing_sheets"] == []
    snapshot = json.loads(
        _run_sql(
            url,
            "SELECT decision_panel_snapshot::text AS snap FROM readiness_report "
            "WHERE check_run_id = $1",
            ids["run1"],
        )[0]["snap"]
    )
    assert snapshot["submitted"] == 2 and "Dr. Two" in snapshot["submitted_by"]


# ---- the chair reads others' sheets only after their own -----------------------


def test_the_chairs_comparison_is_withheld_until_their_own_sheet_is_in(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p2", OTHER_LEVELS)
    path = f"/panel/check-runs/{ids['run1']}/panel"
    # Not submitted at all, and only a draft: the same answer, and nothing shown.
    refused = client.get(path, headers=_as(ids["p1"]))
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "panel_chair_sheet_required"
    _sheet(client, ids, "p1")
    assert client.get(path, headers=_as(ids["p1"])).status_code == 409
    assert "Dr. Two" not in refused.text
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    shown = client.get(path, headers=_as(ids["p1"]))
    assert shown.status_code == 200
    assert {p["panelist_id"] for p in shown.json()["panelists"]} >= {ids["p1"], ids["p2"]}


def test_the_comparison_states_what_the_report_states(world):
    client, ids, url = world
    headers = _as(ids["a"])
    _assign(client, ids, "g1", ["p1", "p2"])
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)  # P2 has not submitted
    for pass_mark, expected in ((80, "below"), (60, "met")):
        _run_sql(
            url,
            "UPDATE check_run_rubric SET pass_mark = $1 WHERE check_run_id = $2",
            pass_mark,
            ids["run1"],
        )
        section = _paper(client, ids)
        compared = client.get(f"/check-runs/{ids['run1']}/panel", headers=headers).json()[
            "sections"
        ][0]
        assert section["panel_state"] == compared["panel_state"] == expected
        assert compared["panel_mean_total"] == section["panel_points"] == 8.0
        assert compared["meets_pass_mark_by_panel_mean"] is (expected == "met")


def test_a_decision_without_a_snapshot_ignores_the_sheets_and_panel_changes(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _fill_and_submit(client, ids, "p2", OTHER_LEVELS)
    _decide_as_instructor(url, ids)
    first = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    paper = _section(first, "Paper rubric")
    outcomes = _section(first, "Outcomes rubric")
    # Sheets exist, yet the rows rest on the instructor's recorded result.
    assert paper["rating_basis"] == "recorded" and paper["panel_max_points"] is None
    assert outcomes["meets_pass_mark"] is not None
    _assign(client, ids, "g1", ["p1"])
    _run_sql(url, "UPDATE instructor SET deactivated_at = now() WHERE id = $1", ids["p1"])
    second = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    assert _section(second, "Outcomes rubric")["meets_pass_mark"] == outcomes["meets_pass_mark"]
    assert _section(second, "Paper rubric")["rating_basis"] == "recorded"
    # The comparison and the report's panel summary state no panel mean for it.
    comparison = client.get(f"/check-runs/{ids['run1']}/panel", headers=_as(ids["a"])).json()
    assert all(item["panel_mean_total"] is None for item in comparison["sections"])
    assert all(item["panel_state"] == "waiting" for item in comparison["sections"])
    summary = second["panel_summary"]
    assert all(item["panel_mean_points"] is None for item in summary["sections"])


def test_the_panel_summary_reads_the_recorded_basis_while_a_result_stands(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2", "p3"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _fill_and_submit(client, ids, "p2", OTHER_LEVELS)
    draft = _sheet(client, ids, "p3").json()
    assert _put(client, ids, "p3", "c_talk", "Proficient", draft["revision"]).status_code == 200
    assert _decide(client, ids, "p1").status_code == 200
    headers = _as(ids["a"])
    before = client.get(f"/check-runs/{ids['run1']}/report", headers=headers).json()[
        "panel_summary"
    ]
    assert (before["assigned"], before["submitted"], before["drafts"]) == (3, 2, 1)
    _assign(client, ids, "g1", ["p1"])
    after = client.get(f"/check-runs/{ids['run1']}/report", headers=headers).json()["panel_summary"]
    assert after == before
    snapshot = json.loads(
        _run_sql(
            url,
            "SELECT decision_panel_snapshot::text AS snap FROM readiness_report "
            "WHERE check_run_id = $1",
            ids["run1"],
        )[0]["snap"]
    )
    assert all(item["pass_mark"] for item in snapshot["rubrics"].values())


def test_the_chair_is_checked_again_under_the_lock_when_reopening(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    assert _decide(client, ids, "p1").status_code == 200
    revision = _revision(client, ids, "p1")
    # While the reopen waits, the instructor names someone else as chair.
    statements = [
        ("SELECT 1 FROM readiness_report WHERE check_run_id = $1 FOR UPDATE", (ids["run1"],), True),
        (
            "UPDATE panel_assignment SET is_chair = false WHERE group_id = $1",
            (ids["g1"],),
            False,
        ),
    ]
    response = _while_holding(
        statements,
        lambda: client.post(
            f"/panel/check-runs/{ids['run1']}/reopen",
            json={"reason": "Looking again at it.", "expected_revision": revision},
            headers=_as(ids["p1"]),
        ),
        url,
    )
    assert response.status_code == 403, response.text
    stored = _run_sql(
        url, "SELECT decision FROM readiness_report WHERE check_run_id = $1", ids["run1"]
    )
    assert stored[0]["decision"] is not None


def test_panelists_and_the_instructor_still_read_names_in_the_result(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _fill_and_submit(client, ids, "p2", OTHER_LEVELS)
    assert _decide(client, ids, "p1").status_code == 200
    seen = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p2"])).json()
    result = seen["report"]["result"]
    assert result["recorded_by_name"] == "Dr. One" and result["missing_sheets"] == []
    mine = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    assert mine["result_record"]["recorded_by_name"] == "Dr. One"


# ---- checks an instructor decided before panels -------------------------------

PRIVATE_NOTE = "instructor-private-note-5521"


def _decide_as_instructor(url: str, ids: dict, note: str | None = None) -> None:
    _run_sql(
        url,
        "UPDATE readiness_report SET decision = 'returned', decided_at = now(), "
        "decision_note = $1, decided_by_instructor_id = $2, decision_panel_snapshot = NULL "
        "WHERE check_run_id = $3",
        note,
        ids["a"],
        ids["run1"],
    )


def test_an_earlier_instructor_decision_reads_as_recorded_not_waiting(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _decide_as_instructor(url, ids)
    section = _paper(client, ids)
    assert section["rating_basis"] == "recorded"
    assert section["rating_basis_label"].startswith(
        "Recorded by the instructor before the panel recorded results"
    )
    assert section["panel_max_points"] is None
    report = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    outcomes = _section(report, "Outcomes rubric")
    # Every criterion there is decided, so the recorded decision states a result.
    assert outcomes["rating_basis"] == "recorded" and outcomes["meets_pass_mark"] is not None
    rows = client.get("/stats/rubrics", headers=_as(ids["a"])).json()["rubrics"]
    row = next(r for r in rows if r["title"] == "Outcomes rubric")
    assert row["met"] + row["not_met"] == 1 and row["waiting_for_panel"] == 0
    link = client.post(f"/check-runs/{ids['run1']}/share", json={}, headers=_as(ids["a"])).json()
    shared = _section(
        client.get(f"/shared/{link['token']}/report").json()["report"], "Paper rubric"
    )
    assert shared["rating_basis"] == "recorded"


def test_the_chair_reopens_an_older_instructor_decision_and_the_sheets_open(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _decide_as_instructor(url, ids, PRIVATE_NOTE)
    revision = _sheet(client, ids, "p2").json()["revision"]
    frozen = _put(client, ids, "p2", "c_talk", "Proficient", revision)
    assert frozen.status_code == 409
    assert frozen.json()["error"]["code"] == "panel_result_recorded"
    reopened = client.post(
        f"/panel/check-runs/{ids['run1']}/reopen",
        json={
            "reason": "The panel owns the result now.",
            "expected_revision": _revision(client, ids, "p1"),
        },
        headers=_as(ids["p1"]),
    )
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["result_recorded"] is False
    # Nothing was saved while the result stood, so the sheet opens fresh now.
    revision = _sheet(client, ids, "p2").json()["revision"]
    assert _put(client, ids, "p2", "c_talk", "Proficient", revision).status_code == 200
    assert _paper(client, ids)["rating_basis"] == "waiting"


def test_panelists_never_read_an_instructors_decision_note(world):
    client, ids, url = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _fill_and_submit(client, ids, "p2", OTHER_LEVELS)
    _decide_as_instructor(url, ids, PRIVATE_NOTE)
    for who in ("p1", "p2"):
        response = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids[who]))
        result = response.json()["report"]["result"]
        assert result["recorded_by_name"] == "Prof A" and result["recorded_by_role"] == "instructor"
        assert result["note"] is None and result["recorded_at"]
        assert PRIVATE_NOTE not in response.text
    comparison = client.get(f"/panel/check-runs/{ids['run1']}/panel", headers=_as(ids["p1"]))
    assert comparison.status_code == 200 and PRIVATE_NOTE not in comparison.text
    # The instructor still reads their own note.
    mine = client.get(f"/check-runs/{ids['run1']}/report", headers=_as(ids["a"])).json()
    assert mine["result_record"]["note"] == PRIVATE_NOTE


def test_a_chairs_own_note_is_shown_to_the_panel(world):
    client, ids, _ = world
    _assign(client, ids, "g1", ["p1", "p2"])
    _chair(client, ids, "g1", "p1")
    _fill_and_submit(client, ids, "p1", LEVELS_FOR_SUBMIT)
    _fill_and_submit(client, ids, "p2", OTHER_LEVELS)
    assert _decide(client, ids, "p1").status_code == 200
    report = client.get(f"/panel/check-runs/{ids['run1']}/report", headers=_as(ids["p2"])).json()
    assert report["report"]["result"]["note"] == NOTE


def test_the_pdf_says_why_no_result_stands_yet(world):
    client, ids, url = world
    assert "has no panel yet, so no result can be recorded" in _instructor_pdf_text(
        url, ids["run2"], ids["a"]
    )
    _assign(client, ids, "g1", ["p1"])
    assert "panel has no chair yet" in _instructor_pdf_text(url, ids["run1"], ids["a"])
    _chair(client, ids, "g1", "p1")
    assert "No result has been recorded yet" in _instructor_pdf_text(url, ids["run1"], ids["a"])


# ---- migrations ---------------------------------------------------------------


def test_migrations_0060_to_0062_go_down_and_up(scratch_url):
    from alembic import command
    from tests.test_schema import _alembic_config

    chair = (
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'panel_assignment' AND column_name = 'is_chair'"
    )
    missing = (
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'readiness_report' AND column_name = 'decision_missing_sheets'"
    )
    snapshot = (
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'readiness_report' AND column_name = 'decision_panel_snapshot'"
    )
    index = "SELECT indexname FROM pg_indexes WHERE indexname = 'uq_panel_assignment_one_chair'"
    assert _run_sql(scratch_url, chair) and _run_sql(scratch_url, missing)
    assert _run_sql(scratch_url, index) and _run_sql(scratch_url, snapshot)
    config = _alembic_config(scratch_url)
    command.downgrade(config, "0059")
    assert not _run_sql(scratch_url, chair) and not _run_sql(scratch_url, missing)
    assert not _run_sql(scratch_url, index) and not _run_sql(scratch_url, snapshot)
    command.upgrade(config, "head")
    assert _run_sql(scratch_url, chair) and _run_sql(scratch_url, missing)
    default = _run_sql(
        scratch_url,
        "SELECT column_default, is_nullable FROM information_schema.columns "
        "WHERE table_name = 'panel_assignment' AND column_name = 'is_chair'",
    )[0]
    # Rows that existed before the column came in as "not chair".
    assert default["column_default"] == "false" and default["is_nullable"] == "NO"
