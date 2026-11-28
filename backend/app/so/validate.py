"""Checking an outcome list and reading one from a CSV or JSON file (V-101).

Every problem is collected before anything is refused, so the instructor
fixes a file once instead of one error per upload. Rows are numbered the way
the instructor sees them: the file line for a CSV (the header is line 1),
the item number for JSON or a typed-in list.
"""

import csv
import io
import json
import unicodedata
from dataclasses import dataclass
from pathlib import PurePath
from typing import Any

from app import messages
from app.config import Settings
from app.errors import StudentOutcomeImportFormatError, StudentOutcomesInvalidError

ALLOWED_FIELDS = ("code", "title", "description")
REQUIRED_FIELDS = ("code", "title")
CSV_SUFFIXES = {".csv"}
JSON_SUFFIXES = {".json"}


@dataclass(frozen=True)
class RawOutcome:
    row: int
    code: Any
    title: Any
    description: Any = None
    id: int | None = None


@dataclass(frozen=True)
class CleanOutcome:
    code: str
    title: str
    description: str | None
    id: int | None = None


def code_key(code: str) -> str:
    """How two outcome codes are compared: compatibility forms folded (a
    full-width "ＳＯ１" is "SO1"), spaces ignored ("SO 1" is "SO1") and case
    ignored, the way a person reads a code."""
    return "".join(unicodedata.normalize("NFKC", code).split()).casefold()


def _error(row: int | None, field: str | None, message: str) -> dict:
    return {"row": row, "field": field, "message": message}


def _has_control_chars(value: str, *, allow_newlines: bool) -> bool:
    for char in value:
        if allow_newlines and char in "\n\t":
            continue
        if unicodedata.category(char) == "Cc":
            return True
    return False


def _clean_text(
    raw: Any,
    *,
    row: int,
    field: str,
    max_chars: int,
    required: bool,
    allow_newlines: bool,
    errors: list[dict],
) -> str | None:
    if raw is None:
        if required:
            errors.append(_error(row, field, f"Enter a {field}."))
        return None
    if not isinstance(raw, str):
        errors.append(_error(row, field, f"The {field} must be text."))
        return None
    value = raw.strip()
    if not value:
        if required:
            errors.append(_error(row, field, f"Enter a {field}."))
        return None
    if len(value) > max_chars:
        errors.append(_error(row, field, f"The {field} can be at most {max_chars} characters."))
        return None
    if _has_control_chars(value, allow_newlines=allow_newlines):
        errors.append(_error(row, field, f"The {field} contains characters that cannot be shown."))
        return None
    return value


def clean_outcomes(rows: list[RawOutcome], settings: Settings) -> list[CleanOutcome]:
    """Trimmed, bounded outcomes with unique codes, in the order given.
    Codes are compared without case ("SO1" and "so1" are the same code), the
    way people read them. Raises with every problem when any row is bad."""
    errors: list[dict] = []
    if len(rows) > settings.so_set_max_outcomes:
        raise StudentOutcomesInvalidError(
            messages.SO_OUTCOMES_INVALID,
            [
                _error(
                    None,
                    None,
                    f"A set can hold at most {settings.so_set_max_outcomes} outcomes; "
                    f"this list has {len(rows)}.",
                )
            ],
        )
    cleaned: list[CleanOutcome] = []
    first_row_for_code: dict[str, int] = {}
    seen_ids: set[int] = set()
    for raw in rows:
        before = len(errors)
        code = _clean_text(
            raw.code,
            row=raw.row,
            field="code",
            max_chars=settings.so_code_max_chars,
            required=True,
            allow_newlines=False,
            errors=errors,
        )
        title = _clean_text(
            raw.title,
            row=raw.row,
            field="title",
            max_chars=settings.so_title_max_chars,
            required=True,
            allow_newlines=False,
            errors=errors,
        )
        description = _clean_text(
            raw.description,
            row=raw.row,
            field="description",
            max_chars=settings.so_description_max_chars,
            required=False,
            allow_newlines=True,
            errors=errors,
        )
        if code is not None:
            key = code_key(code)
            if key in first_row_for_code:
                errors.append(
                    _error(
                        raw.row,
                        "code",
                        f'The code "{code}" is already used on row {first_row_for_code[key]}.',
                    )
                )
            else:
                first_row_for_code[key] = raw.row
        if raw.id is not None:
            if raw.id in seen_ids:
                errors.append(_error(raw.row, "id", "This outcome is listed twice."))
            seen_ids.add(raw.id)
        if len(errors) == before and code is not None and title is not None:
            cleaned.append(CleanOutcome(code, title, description, raw.id))
    if errors:
        raise StudentOutcomesInvalidError(messages.SO_OUTCOMES_INVALID, errors)
    return cleaned


def import_kind(filename: str, content_type: str | None) -> str:
    """ "csv" or "json", from the file name first and the declared type second.
    Anything else (a spreadsheet, a PDF, a Word file) is refused by name."""
    suffix = PurePath(filename or "").suffix.lower()
    if suffix in CSV_SUFFIXES:
        return "csv"
    if suffix in JSON_SUFFIXES:
        return "json"
    declared = (content_type or "").split(";")[0].strip().lower()
    if not suffix and declared in {"text/csv", "application/csv"}:
        return "csv"
    if not suffix and declared == "application/json":
        return "json"
    raise StudentOutcomeImportFormatError(messages.SO_IMPORT_UNSUPPORTED)


def _decode(data: bytes) -> str:
    try:
        # utf-8-sig drops a byte order mark, which spreadsheet programs add
        # when saving "CSV UTF-8"; without one it reads plain UTF-8.
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise StudentOutcomesInvalidError(
            messages.SO_OUTCOMES_INVALID,
            [_error(None, None, "The file is not UTF-8 text. Save it as UTF-8 and try again.")],
        ) from None


def _csv_rows(text: str) -> list[RawOutcome]:
    reader = csv.reader(io.StringIO(text, newline=""))
    try:
        header = next(reader, None)
    except csv.Error as exc:
        raise _file_error(f"The CSV file could not be read: {exc}.") from None
    if header is None or not any(cell.strip() for cell in header):
        raise _file_error(
            "The file is empty. The first line must be a header: code, title, description."
        )
    names = [cell.strip().casefold() for cell in header]
    unknown = [header[i].strip() for i, name in enumerate(names) if name not in ALLOWED_FIELDS]
    missing = [name for name in REQUIRED_FIELDS if name not in names]
    repeated = sorted({name for name in names if names.count(name) > 1 and name})
    problems = []
    if missing:
        problems.append(
            _error(1, None, "The header must name the columns: " + ", ".join(missing) + ".")
        )
    if unknown:
        problems.append(
            _error(
                1,
                None,
                "Unknown columns: "
                + ", ".join(unknown)
                + ". The columns are code, title and description.",
            )
        )
    if repeated:
        problems.append(_error(1, None, "Columns named twice: " + ", ".join(repeated) + "."))
    if problems:
        raise StudentOutcomesInvalidError(messages.SO_OUTCOMES_INVALID, problems)
    index = {name: names.index(name) for name in ALLOWED_FIELDS if name in names}
    rows: list[RawOutcome] = []
    extra: list[dict] = []
    try:
        for cells in reader:
            line = reader.line_num
            if not any(cell.strip() for cell in cells):
                continue
            if len(cells) > len(names):
                extra.append(
                    _error(
                        line,
                        None,
                        f"This row has {len(cells)} values; the header has "
                        f"{len(names)}. A value with a comma needs quotes around it.",
                    )
                )
                continue

            def cell(name: str, cells: list[str] = cells) -> str | None:
                position = index.get(name)
                if position is None or position >= len(cells):
                    return None
                return cells[position]

            rows.append(RawOutcome(line, cell("code"), cell("title"), cell("description")))
    except csv.Error as exc:
        raise _file_error(f"The CSV file could not be read: {exc}.") from None
    if extra:
        raise StudentOutcomesInvalidError(messages.SO_OUTCOMES_INVALID, extra)
    return rows


def _json_rows(text: str) -> list[RawOutcome]:
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise _file_error(
            f"The JSON file could not be read (line {exc.lineno}, column {exc.colno})."
        ) from None
    except (RecursionError, ValueError):
        # Nesting deep enough to exhaust the parser, or a number too long to
        # convert, is still just a file that cannot be read.
        raise _file_error("The JSON file could not be read.") from None
    if not isinstance(data, list):
        raise _file_error(
            "The JSON file must be a list of outcomes, such as "
            '[{"code": "...", "title": "...", "description": "..."}].'
        )
    rows: list[RawOutcome] = []
    problems: list[dict] = []
    for number, item in enumerate(data, start=1):
        if not isinstance(item, dict):
            problems.append(_error(number, None, "Each outcome must be an object."))
            continue
        unknown = sorted(str(key) for key in item if key not in ALLOWED_FIELDS)
        if unknown:
            problems.append(
                _error(
                    number,
                    None,
                    "Unknown keys: "
                    + ", ".join(unknown)
                    + ". The keys are code, title and description.",
                )
            )
            continue
        rows.append(
            RawOutcome(number, item.get("code"), item.get("title"), item.get("description"))
        )
    if problems:
        raise StudentOutcomesInvalidError(messages.SO_OUTCOMES_INVALID, problems)
    return rows


def _file_error(message: str) -> StudentOutcomesInvalidError:
    return StudentOutcomesInvalidError(messages.SO_OUTCOMES_INVALID, [_error(None, None, message)])


def parse_import(data: bytes, kind: str, settings: Settings) -> list[CleanOutcome]:
    """Outcomes read from an uploaded file, already cleaned."""
    text = _decode(data)
    rows = _csv_rows(text) if kind == "csv" else _json_rows(text)
    if not rows:
        raise _file_error("The file lists no outcomes.")
    return clean_outcomes(rows, settings)
