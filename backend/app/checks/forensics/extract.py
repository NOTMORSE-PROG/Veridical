"""Statistics extraction (F6.1, V-031): inferential test results (t/F/
chi2/r/Z/Q) from body text via `statcheck_python`'s own extraction
regexes (D-003 — reuse a validated library, never reimplement; GPL-3.0
compatibility recorded in DECISIONS.md D-022), and descriptive stats
(n/mean/SD/%) from table columns, which statcheck doesn't provide at all.

Called PER TEXT BLOCK (not once on the whole joined document) so every
extracted stat carries a real page/paragraph anchor — statcheck's own
`extract_stats` returns character offsets into whatever string you gave
it, but doesn't carry them through to its output rows, so per-block calls
are the simplest way to get real anchors without re-deriving its offset
bookkeeping.

**Two real normalization gaps found and fixed via live testing against
statcheck's own extractor (not assumed from its docs)**: (1) it expects
chi-square as a literal "X" (its own `file_to_txt.py` does the same
replacement for HTML chi entities — extended here for the raw Unicode χ/²
characters PyMuPDF actually extracts, which its HTML-entity replacement
never covers); (2) a thousands-separator comma inside a number (`N =
1,000`) breaks its df/n parsing entirely — stripped here with a regex
narrow enough to never touch the ordinary APA comma between clauses
("t(28) = 2.45, p = .021" is unaffected, verified).
"""

import contextlib
import io
import math
import re
import warnings
from collections import defaultdict, deque
from dataclasses import dataclass, field
from typing import Literal

from statcheck.extract_stats import extract_stats

from app.checks.forensics.keywords import ForensicsKeywords, load_keywords
from app.checks.forensics.notation import bind_library_row, library_ranges, normalize_notation
from app.ingest.analytical_source import analytical_source
from app.ingest.schemas import ExtractionResult, TableBlock, TextBlock

_STAT_TYPES = ["t", "F", "r", "Chi2", "Z", "Q"]

# statcheck's own file_to_txt.py replaces HTML chi-entities with "X" for
# the same reason — its RGX_CHI2 pattern is keyed on a literal X, not the
# Unicode character. PyMuPDF/python-docx extraction gives us the raw
# Unicode glyphs directly (no HTML), so this covers what that replacement
# doesn't.
# Only a comma directly between digits, followed by exactly a 3-digit
# group (thousands separator shape) — NOT the ordinary APA comma between
# a test statistic and its p-value ("t(28) = 2.45, p = .021" must survive
# untouched; verified live).
_THOUSANDS_COMMA = re.compile(r"(?<=\d),(?=\d{3}\b)")


def normalize_for_statcheck(text: str) -> str:
    return normalize_notation(text).text


@dataclass(frozen=True)
class ReportedStat:
    """One extracted statistic, typed and anchored — the shared input
    contract V-032 (GRIM/GRIMMER/SPRITE) and V-033 (statcheck p-recalc)
    both consume."""

    kind: Literal["inferential", "descriptive"]
    anchor: str
    page: int | None
    paragraph: int | None
    source: Literal["text", "table", "image_table"]
    raw_text: str
    low_confidence: bool = False
    # BUG-164 (backend review finding, live-reproduced): `anchor` is
    # derived from page/paragraph alone (`_anchor_for` below), NOT a
    # table identity -- two distinct tables printed on the same PDF page
    # (a common layout: several small single-row summary tables stacked
    # on one page) share the identical `anchor` string. Any logic that
    # groups descriptive stats "by table" using `anchor` alone silently
    # merges rows from genuinely unrelated tables. `table_index` is the
    # real position of the table this stat came from within
    # `ExtractionResult.tables` (set only by `extract_descriptive_stats`
    # below, which is the only place a table identity is actually known;
    # `None` for an inferential stat, which has no table at all).
    table_index: int | None = None
    # --- inferential (from body text) ---
    test_type: str | None = None  # "t" | "F" | "r" | "Chi2" | "Z" | "Q" | "Qb" | "Qw"
    df1: float | None = None
    df2: float | None = None
    test_value: float | None = None
    test_comparison: str | None = None  # "=" (statcheck only ever reports this)
    p_value: float | None = None
    p_comparison: str | None = None  # "=" | "<" | ">"
    # Decimal-place counts verified against the bound printed tokens.
    # Whitespace and a leading zero must not change rounding precision.
    test_value_precision: int | None = None
    p_value_precision: int | None = None
    # --- descriptive (from table columns) ---
    stat_name: Literal["n", "mean", "sd", "percentage"] | None = None
    value: float | None = None
    group_label: str | None = None  # the row's own first-column label, if any
    # The first filled cell left of the statistics, which names a Total or
    # Missing row when the label is split over two columns.
    stub_label: str | None = None
    # Which block of the table the row sits in, so two rows with the same
    # label in different blocks are never read as one row.
    block_index: int = 0
    source_block_index: int | None = None
    source_start: int | None = None
    source_end: int | None = None


def _anchor_for(*, page: int | None, paragraph: int | None) -> str:
    if page is not None:
        return f"p. {page}"
    if paragraph is not None:
        return f"¶{paragraph}"
    return "document"


def _as_float(value: object) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _as_int(value: object) -> int | None:
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def extract_inferential_stats(blocks: list[TextBlock]) -> list[ReportedStat]:
    out: list[ReportedStat] = []
    for block_index, block in enumerate(blocks):
        if block.is_furniture or not block.text.strip():
            continue
        normalized = normalize_notation(block.text)
        try:
            # statcheck's own extract_stats() `print()`s a snippet of the
            # matched text on certain internal parse failures (read in its
            # source, not just docs) — never let that reach real logs
            # (charter rule: no manuscript text in logs), whatever else
            # happens to this call.
            with (
                warnings.catch_warnings(),
                contextlib.redirect_stdout(io.StringIO()),
            ):
                warnings.simplefilter("ignore")
                df = extract_stats(normalized.text, stat=_STAT_TYPES, name="block")
        except Exception:  # noqa: BLE001 — QA property: never crash on arbitrary text
            continue
        if df.empty:
            continue
        ranges = defaultdict(deque)
        for start, end in library_ranges(normalized):
            ranges[normalized.text[start:end]].append((start, end))
        anchor = _anchor_for(page=block.page, paragraph=block.paragraph)
        for row in df.to_dict("records"):
            binding = bind_library_row(row, normalized, ranges.get(row.get("Raw"), deque()))
            if binding is None:
                continue
            out.append(
                ReportedStat(
                    kind="inferential",
                    anchor=anchor,
                    page=block.page,
                    paragraph=block.paragraph,
                    source="text",
                    **binding,
                    source_block_index=block_index,
                    test_type=row.get("Statistic"),
                    df1=_as_float(row.get("df1")),
                    df2=_as_float(row.get("df2")),
                    test_value=_as_float(row.get("Value")),
                    test_comparison=row.get("Test_Comparison"),
                    p_value=_as_float(row.get("Reported_P_Value")),
                    p_comparison=row.get("Reported_Comparison"),
                )
            )
    return out


def _match_columns(header: list[str], keywords: ForensicsKeywords) -> dict[str, int]:
    mapping: dict[str, int] = {}
    for idx, cell in enumerate(header):
        normalized = cell.strip().casefold()
        if normalized in keywords.n_headers:
            mapping.setdefault("n", idx)
        elif normalized in keywords.mean_headers:
            mapping.setdefault("mean", idx)
        elif normalized in keywords.sd_headers:
            mapping.setdefault("sd", idx)
        elif normalized in keywords.percentage_headers:
            mapping.setdefault("percentage", idx)
    return mapping


def _parse_number(text: str) -> float | None:
    cleaned = _THOUSANDS_COMMA.sub("", text.strip()).rstrip("%").strip()
    if not cleaned:
        return None
    try:
        value = float(cleaned)
        return value if math.isfinite(value) else None
    except ValueError:
        return None


@dataclass(frozen=True)
class TableLayout:
    """Where a table's statistics header sits and which rows belong to it.

    `title_rows` are the lines above the header (a question or caption
    printed inside the table grid). `data_rows` stop where another block
    with its own header starts: statistics packages print a t-test under a
    group-statistics block with the same row labels, and reading those rows
    with the first block's columns would put a t value where N belongs.
    A header printed again word for word starts a second block with the same
    columns (a Pre and a Post block), which is read on.
    """

    header_index: int
    header: list[str]
    columns: dict[str, int]
    declared_columns: int
    title_rows: list[list[str]]
    header_rows: list[list[str]]
    data_rows: list[list[str]]
    ends_at_new_block: bool
    repeats_header: bool = False
    # Which block each data row belongs to (0 for a single-block table).
    row_blocks: list[int] = field(default_factory=list)

    @property
    def has_several_blocks(self) -> bool:
        return any(self.row_blocks)


def _is_title_row(row: list[str]) -> bool:
    """A line of text only: no figures, and one text at most (a title in a
    merged cell may come out repeated in every cell it spans). A caption
    such as "Table 4.2 Respondents by age" has a digit, so it does not
    qualify and the table is left unread rather than guessed at."""
    texts = {cell.strip() for cell in row if cell.strip()}
    return len(texts) <= 1 and not any(char.isdigit() for text in texts for char in text)


def _has_number(row: list[str]) -> bool:
    return any(cell.strip() and _parse_number(cell) is not None for cell in row)


def _has_header_word(row: list[str], columns: list[int], keywords: ForensicsKeywords) -> bool:
    cues = keywords.header_cues
    return any(index < len(row) and row[index].strip().casefold() in cues for index in columns)


def _same_cells(row: list[str], other: list[str]) -> bool:
    return [cell.strip().casefold() for cell in row] == [cell.strip().casefold() for cell in other]


def _first_cell(row: list[str]) -> str:
    return row[0].strip().casefold() if row else ""


def table_layout(
    table: TableBlock, keywords: ForensicsKeywords | None = None
) -> TableLayout | None:
    """The table's statistics header and the rows that belong to it, or None
    when no row near the top names a supported statistic."""
    keywords = keywords or load_keywords()
    rows = table.rows
    header_index = None
    # A header may sit right under a title line (words only, one text), as in
    # a frequency table that prints its survey question inside the grid. The
    # first row that is neither a title nor the header stops the search.
    for index, row in enumerate(rows[: keywords.max_title_rows_above_header + 1]):
        if _match_columns(row, keywords):
            header_index = index
            break
        if not _is_title_row(row):
            break
    if header_index is None:
        return None
    header = rows[header_index]
    columns = _match_columns(header, keywords)
    first_stat_column = min(columns.values())
    width = max(len(row) for row in rows)
    right_of_labels = list(range(first_stat_column, width))
    checked = list(columns.values())
    header_rows = [header]
    data_rows: list[list[str]] = []
    row_blocks: list[int] = []
    labels_in_block: list[str] = []
    label_run_starts: list[int] = []
    block = 0
    after_subheading = ends_at_new_block = repeats_header = False
    for row in rows[header_index + 1 :]:
        if (
            not data_rows
            and not _has_number(row)
            and _has_header_word(row, right_of_labels, keywords)
        ):
            # A second header line ("Cumulative" / "Percent"), still the header.
            header_rows.append(row)
            continue
        if _same_cells(row, header):
            repeats_header = True
            block, labels_in_block, after_subheading = block + 1, [], False
            continue
        label = _first_cell(row)
        # A header word under a checked column means another block with its
        # own columns has begun. A data row never has a header word where its
        # statistic should be, even next to a figure ("t | df | 95%"). Words
        # in a remarks column or the label column do not count.
        if _has_header_word(row, checked, keywords):
            ends_at_new_block = True
            break
        if label and label in labels_in_block:
            if not after_subheading:
                # A label seen again with no sub-heading before it: another
                # block whose header the reader does not know.
                ends_at_new_block = True
                break
            # The same labels again under a sub-heading (Male, Female per year
            # level): a block with the same columns, kept apart so a row is
            # never paired with its namesake in another block.
            block, labels_in_block = block + 1, []
            label_run_starts.append(len(data_rows))
        if _has_number(row):
            after_subheading = False
        elif label and not any(cell.strip() for cell in row[1:]):
            after_subheading = True
        if label:
            labels_in_block.append(label)
        data_rows.append(row)
        row_blocks.append(block)
    data_rows, row_blocks, cut = _keep_matching_label_runs(
        data_rows, row_blocks, label_run_starts, columns, keywords.total_labels
    )
    return TableLayout(
        header_index=header_index,
        header=header,
        columns=columns,
        declared_columns=sum(bool(_match_columns([cell], keywords)) for cell in header),
        title_rows=rows[:header_index],
        header_rows=header_rows,
        data_rows=data_rows,
        ends_at_new_block=ends_at_new_block or cut,
        repeats_header=repeats_header,
        row_blocks=row_blocks,
    )


def _keep_matching_label_runs(
    data_rows: list[list[str]],
    row_blocks: list[int],
    starts: list[int],
    columns: dict[str, int],
    total_labels: frozenset[str],
) -> tuple[list[list[str]], list[int], bool]:
    """Keep a repeated-label block only when it really is the first block
    again: the same labels in the same order, and a whole positive count in
    every row that has one. A Total row closing a block is not part of the
    list. Anything else (a test printed under the data with the labels
    repeated) is cut off with everything after it."""

    def labels(rows: list[list[str]]) -> list[str]:
        return [
            _first_cell(row)
            for row in rows
            if _has_number(row) and _first_cell(row) and _first_cell(row) not in total_labels
        ]

    def counts_ok(rows: list[list[str]]) -> bool:
        if "n" not in columns:
            return True
        column = columns["n"]
        for row in rows:
            if not _has_number(row):
                continue
            value = _parse_number(row[column]) if column < len(row) else None
            if value is None or value <= 0 or not value.is_integer():
                return False
        return True

    if not starts:
        return data_rows, row_blocks, False
    first = labels(data_rows[: starts[0]])
    bounds = [*starts, len(data_rows)]
    for start, end in zip(bounds, bounds[1:], strict=False):
        run = data_rows[start:end]
        if labels(run) != first or not counts_ok(run):
            return data_rows[:start], row_blocks[:start], True
    return data_rows, row_blocks, False


def row_label(row: list[str], layout: TableLayout) -> str | None:
    """The row's name for totals and missing answers: its first cell, or when
    that is empty, the first filled cell left of the statistics (a stub split
    over two columns, as in 'Valid | Agree' or ' | Total')."""
    first_stat_column = min(layout.columns.values())
    for cell in row[: max(first_stat_column, 1)]:
        if cell.strip():
            return cell.strip()
    return None


def table_statistical_cells_complete(
    table: TableBlock, keywords: ForensicsKeywords | None = None
) -> bool:
    """Whether every declared supported statistical cell can be consumed.

    This is parser coverage, not independent verification of a transcription.
    Blank/ragged rows and repeated statistical headers remain incomplete:
    the extractor skips those cells or keeps only the first matching column.
    A table that goes on into another block, or holds several blocks with
    the same columns, is incomplete too: its rows are not one list of parts.
    """
    if table.low_confidence or len(table.rows) < 2:
        return False
    keywords = keywords or load_keywords()
    layout = table_layout(table, keywords)
    if layout is None or layout.declared_columns != len(layout.columns):
        return False
    if layout.ends_at_new_block or layout.has_several_blocks or not layout.data_rows:
        return False
    for row in layout.data_rows:
        if len(row) != len(layout.header):
            return False
        for column in layout.columns.values():
            value = _parse_number(row[column])
            if value is None or not math.isfinite(value):
                return False
    return True


def table_single_block(table: TableBlock, keywords: ForensicsKeywords | None = None) -> bool:
    """Whether every row read from the table belongs to one block under one
    header, so a column holds one kind of value from top to bottom. Blank
    cells are allowed: a count left unread can only lower a sum."""
    if table.low_confidence:
        return False
    layout = table_layout(table, keywords or load_keywords())
    return (
        layout is not None
        and layout.declared_columns == len(layout.columns)
        and not layout.ends_at_new_block
        and not layout.has_several_blocks
    )


def descriptive_table_coverage(extraction: ExtractionResult) -> list[dict]:
    """Inventory skipped or partial statistical tables, independently of flags."""
    keywords = load_keywords()
    records = []
    safe = {id(table) for table in analytical_source(extraction).tables}
    for index, table in enumerate(extraction.tables):
        if not table.rows:
            continue
        layout = table_layout(table, keywords)
        if layout is None:
            continue
        columns = layout.columns
        reason = None
        if id(table) not in safe or table.low_confidence:
            reason = "source_or_confidence_unavailable"
        elif layout.declared_columns != len(columns):
            reason = "ambiguous_statistical_columns"
        elif not table_statistical_cells_complete(table, keywords):
            reason = "incomplete_statistical_cells"
        elif "mean" in columns and "n" not in columns:
            reason = "missing_sample_size"
        elif "n" in columns and any(
            (value := _parse_number(row[columns["n"]])) is not None
            and (value <= 0 or not value.is_integer())
            for row in layout.data_rows
        ):
            reason = "invalid_sample_size"
        records.append(
            {
                "table_index": index,
                "state": "unassessed" if reason else "parsed",
                "reason": reason,
                "columns": columns,
            }
        )
    return records


def extract_descriptive_stats(
    tables: list[TableBlock], keywords: ForensicsKeywords | None = None
) -> list[ReportedStat]:
    keywords = keywords or load_keywords()
    out: list[ReportedStat] = []
    for table_index, table in enumerate(tables):
        if table.low_confidence or not table.rows:
            # V-007 contract: a vision read the model itself wasn't sure
            # about must never feed a forensics check (ticket AC).
            continue
        layout = table_layout(table, keywords)
        if layout is None:
            continue
        col_map = layout.columns
        # Competing headers do not identify which mean or denominator is intended.
        if layout.declared_columns != len(col_map):
            continue
        anchor = _anchor_for(page=table.page, paragraph=table.paragraph)
        source: Literal["table", "image_table"] = (
            "image_table" if table.source == "vision" else "table"
        )
        for row, block in zip(layout.data_rows, layout.row_blocks, strict=True):
            # Rows are grouped on the first cell, as they always were; the
            # stub name is kept apart for finding Total and Missing rows.
            group_label = row[0].strip() if row and row[0].strip() else None
            stub_label = row_label(row, layout)
            for stat_name, col_idx in col_map.items():
                if col_idx >= len(row):
                    continue
                value = _parse_number(row[col_idx])
                if value is None:
                    continue
                out.append(
                    ReportedStat(
                        kind="descriptive",
                        anchor=anchor,
                        page=table.page,
                        paragraph=table.paragraph,
                        source=source,
                        raw_text=row[col_idx],
                        low_confidence=table.low_confidence,
                        stat_name=stat_name,  # type: ignore[arg-type]
                        value=value,
                        group_label=group_label,
                        stub_label=stub_label,
                        table_index=table_index,
                        block_index=block,
                    )
                )
    return out


def extract_all_stats(extraction: ExtractionResult) -> list[ReportedStat]:
    source = analytical_source(extraction)
    body_blocks = [b for scope in source.scopes for b in scope if not b.is_furniture]
    return [
        *extract_inferential_stats(body_blocks),
        *extract_descriptive_stats(
            [
                table
                if any(table is safe for safe in source.tables)
                else table.model_copy(update={"low_confidence": True})
                for table in extraction.tables
            ]
        ),
    ]
