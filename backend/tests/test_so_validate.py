"""V-101: reading and checking a Student Outcome list. Pure functions, no
database: CSV (with and without a byte order mark), JSON, per-row errors,
and the formats that are refused."""

import json
from pathlib import Path

import pytest

from app.config import get_settings
from app.errors import StudentOutcomeImportFormatError, StudentOutcomesInvalidError
from app.so.validate import RawOutcome, clean_outcomes, import_kind, parse_import

FIXTURE = Path(__file__).parent / "fixtures" / "so_placeholder.csv"


def _errors(excinfo) -> list[dict]:
    return excinfo.value.details["errors"]


def test_placeholder_fixture_reads_as_five_outcomes_in_order():
    outcomes = parse_import(FIXTURE.read_bytes(), "csv", get_settings())

    assert [o.code for o in outcomes] == ["SO1", "SO2", "SO3", "SO4", "SO5"]
    assert outcomes[0].title == "Placeholder outcome one"
    assert outcomes[0].description.startswith("Placeholder text")


def test_csv_with_a_byte_order_mark_reads_the_header_correctly():
    data = "﻿code,title,description\nA1,First,\n".encode()

    outcomes = parse_import(data, "csv", get_settings())

    assert [(o.code, o.title, o.description) for o in outcomes] == [("A1", "First", None)]


def test_csv_header_names_are_matched_without_case_or_spacing_and_in_any_order():
    data = b" Title ,CODE\nFirst,A1\n"

    outcomes = parse_import(data, "csv", get_settings())

    assert [(o.code, o.title) for o in outcomes] == [("A1", "First")]


def test_csv_values_are_trimmed_and_blank_lines_skipped():
    data = b"code,title\n  A1  ,  First  \n\n,\nA2,Second\n"

    outcomes = parse_import(data, "csv", get_settings())

    assert [(o.code, o.title) for o in outcomes] == [("A1", "First"), ("A2", "Second")]


def test_csv_reports_each_bad_row_by_its_file_line():
    data = b"code,title\nA1,First\n,No code\nA3,\na1,Repeat of the first code\n"

    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        parse_import(data, "csv", get_settings())

    assert [(e["row"], e["field"]) for e in _errors(excinfo)] == [
        (3, "code"),
        (4, "title"),
        (5, "code"),
    ]
    assert "already used on row 2" in _errors(excinfo)[2]["message"]


def test_csv_without_the_required_header_is_refused():
    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        parse_import(b"A1,First\nA2,Second\n", "csv", get_settings())

    assert _errors(excinfo)[0]["row"] == 1
    assert "code, title" in _errors(excinfo)[0]["message"]


def test_csv_with_an_unknown_column_names_it():
    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        parse_import(b"code,title,descripton\nA1,First,x\n", "csv", get_settings())

    assert "descripton" in " ".join(e["message"] for e in _errors(excinfo))


def test_csv_row_with_more_values_than_the_header_is_reported():
    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        parse_import(b"code,title\nA1,First,extra\n", "csv", get_settings())

    assert _errors(excinfo)[0]["row"] == 2


def test_file_that_is_not_utf8_is_refused_with_a_reason():
    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        parse_import("code,title\nA1,Café\n".encode("cp1252"), "csv", get_settings())

    assert "UTF-8" in _errors(excinfo)[0]["message"]


def test_json_list_of_objects_reads_like_the_csv():
    data = json.dumps(
        [
            {"code": "A1", "title": "First", "description": "About it"},
            {"code": "A2", "title": "Second"},
        ]
    ).encode()

    outcomes = parse_import(data, "json", get_settings())

    assert [(o.code, o.description) for o in outcomes] == [("A1", "About it"), ("A2", None)]


def test_json_reports_bad_items_by_their_number():
    data = json.dumps(
        [
            {"code": "A1", "title": "First"},
            {"code": 7, "title": "Number as code"},
            "not an object",
            {"code": "A4", "title": "x", "weight": 3},
        ]
    ).encode()

    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        parse_import(data, "json", get_settings())

    assert [e["row"] for e in _errors(excinfo)] == [3, 4]


def test_json_that_is_not_a_list_is_refused():
    with pytest.raises(StudentOutcomesInvalidError):
        parse_import(b'{"code": "A1", "title": "First"}', "json", get_settings())


def test_an_empty_file_is_refused():
    with pytest.raises(StudentOutcomesInvalidError):
        parse_import(b"code,title\n", "csv", get_settings())


def test_more_outcomes_than_a_set_holds_is_refused_once(monkeypatch):
    monkeypatch.setenv("SO_SET_MAX_OUTCOMES", "2")
    get_settings.cache_clear()
    rows = [RawOutcome(i, f"C{i}", "t") for i in range(1, 4)]

    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        clean_outcomes(rows, get_settings())

    assert len(_errors(excinfo)) == 1
    assert "at most 2" in _errors(excinfo)[0]["message"]


def test_overlong_code_and_control_characters_are_refused(monkeypatch):
    monkeypatch.setenv("SO_CODE_MAX_CHARS", "4")
    get_settings.cache_clear()
    rows = [RawOutcome(1, "TOOLONG", "ok"), RawOutcome(2, "OK", "bad\x07title")]

    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        clean_outcomes(rows, get_settings())

    assert [(e["row"], e["field"]) for e in _errors(excinfo)] == [(1, "code"), (2, "title")]


@pytest.mark.parametrize(
    ("filename", "content_type", "kind"),
    [
        ("outcomes.csv", "application/octet-stream", "csv"),
        ("OUTCOMES.JSON", None, "json"),
        ("outcomes", "text/csv", "csv"),
        ("outcomes", "application/json; charset=utf-8", "json"),
    ],
)
def test_csv_and_json_are_recognised_by_name_or_declared_type(filename, content_type, kind):
    assert import_kind(filename, content_type) == kind


@pytest.mark.parametrize(
    ("filename", "content_type"),
    [
        ("outcomes.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        ("outcomes.pdf", "application/pdf"),
        ("outcomes.txt", "text/csv"),
        ("outcomes", None),
    ],
)
def test_other_formats_are_refused_saying_csv_and_json_only(filename, content_type):
    with pytest.raises(StudentOutcomeImportFormatError) as excinfo:
        import_kind(filename, content_type)

    assert "CSV and JSON" in str(excinfo.value)


def test_deeply_nested_json_is_a_file_error_not_a_crash():
    data = b"[" * 100_000 + b"]" * 100_000

    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        parse_import(data, "json", get_settings())

    assert excinfo.value.details["errors"][0]["row"] is None


@pytest.mark.parametrize("variant", ["SO 1", "so1", "ＳＯ１", " S O1 "])
def test_codes_that_read_the_same_clash(variant):
    rows = [RawOutcome(1, "SO1", "First"), RawOutcome(2, variant, "Second")]

    with pytest.raises(StudentOutcomesInvalidError) as excinfo:
        clean_outcomes(rows, get_settings())

    assert [(e["row"], e["field"]) for e in excinfo.value.details["errors"]] == [(2, "code")]
