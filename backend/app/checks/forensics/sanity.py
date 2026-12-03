"""Sanity checks (F6.6, V-033): do a table's own percentages sum to
~100%, and do per-group sample sizes exceed a stated total? Pure
arithmetic over V-031's extracted descriptive stats — D-003's "wrap
validated libraries" applies to STATISTICAL METHODS (GRIM/GRIMMER/
p-recalculation); "do these percentages add up" is basic arithmetic, not
a method with a library to wrap.
"""

import re

from app.checks.forensics.checks import ForensicsFlagDraft
from app.checks.forensics.extract import (
    ReportedStat,
    table_layout,
    table_single_block,
    table_statistical_cells_complete,
)
from app.checks.forensics.keywords import ForensicsKeywords, load_keywords
from app.checks.forensics.percentage_policy import PercentageSumPolicy, load_percentage_policy
from app.checks.forensics.table_context import has_pattern, load_table_context_policy
from app.ingest.schemas import TableBlock
from app.models.enums import FlagSeverity

PERCENT_SUM_WORDING = (
    "The percentages in this table sum to {total:.1f}%, not 100% (rounding "
    "can explain a difference of up to {tolerance:g} pt). Possible rounding "
    "error, typo, or a missing/mislabeled category."
)
PERCENT_SUBTOTAL_WORDING = (
    "The percentages of the answered categories sum to {total:.1f}%, not the "
    "{whole:g}% the table itself gives as its valid subtotal (the rest is its "
    "Missing row; rounding can explain a difference of up to {tolerance:g} pt). "
    "Possible rounding error, typo, or a missing/mislabeled category."
)
VALID_SUBTOTAL_BASIS = "valid_subtotal"


def compared_with_subtotal(whole: float, basis: str | None) -> bool:
    return basis == VALID_SUBTOTAL_BASIS or whole != 100.0


def percent_sum_wording(total: float, whole: float, tolerance: float, basis: str | None) -> str:
    """The finding's sentence, naming what the shares were compared with."""
    template = (
        PERCENT_SUBTOTAL_WORDING if compared_with_subtotal(whole, basis) else PERCENT_SUM_WORDING
    )
    return template.format(total=total, whole=whole, tolerance=tolerance)


GROUP_COUNT_EXCEEDS_TOTAL_WORDING = (
    "The reported group sample sizes sum to {group_sum} but the stated "
    "total is {total}. Possible arithmetic error or a double-counted "
    "group."
)


def percentage_sum(
    values: list[float], tolerance: float, whole: float = 100.0
) -> tuple[float, bool]:
    """The total of the shares, and whether it misses the whole (100, or a
    valid subtotal the table accounts for) by more than the rounding
    allowance. One rule for the table check and for a recheck of values the
    instructor corrected."""
    total = sum(values)
    return total, abs(total - whole) > tolerance


def _parse_percent(raw_text: str) -> float | None:
    try:
        return float(raw_text.replace(",", "").rstrip("% ").strip())
    except ValueError:
        return None


def _decimal_places(raw_text: str) -> int:
    match = re.search(r"\.(\d+)", raw_text)
    return len(match.group(1)) if match else 0


def rounding_allowance(
    part_texts: list[str], whole_text: str | None, policy: PercentageSumPolicy
) -> float:
    """How far a correctly rounded table can miss its whole: half of the last
    printed digit for every share, and for the whole too when it is a printed
    subtotal below 100 (100 itself is exact, not rounded). Never below the
    policy minimum, and never above its maximum: with many rows the worst
    case (every share off by a full half digit in the same direction) does
    not happen in practice, and an unbounded allowance would hide real gaps."""
    half_units = [policy.rounding_unit_fraction * 10.0 ** -_decimal_places(t) for t in part_texts]
    if whole_text is not None and _parse_percent(whole_text) != 100.0:
        half_units.append(policy.rounding_unit_fraction * 10.0 ** -_decimal_places(whole_text))
    allowance = max(policy.minimum_allowance_points, sum(half_units))
    # Rounded so float noise in the sum does not decide a boundary case.
    return round(min(policy.maximum_allowance_points, allowance), 6)


def group_count_excess(group_values: list[float], total_stated: float) -> tuple[float, bool]:
    """The sum of the group sizes, and whether it exceeds the stated total.
    The half unit is float-noise tolerance, not a rounding rule."""
    group_sum = sum(group_values)
    return group_sum, group_sum > total_stated + 0.5


def _by_table(
    stats: list[ReportedStat], stat_name: str
) -> dict[tuple[str, int | None], list[ReportedStat]]:
    # Keyed on the table, not the page: two tables printed on one page are
    # separate lists of groups with separate totals.
    grouped: dict[tuple[str, int | None], list[ReportedStat]] = {}
    for stat in stats:
        if stat.kind == "descriptive" and stat.stat_name == stat_name and not stat.low_confidence:
            grouped.setdefault((stat.anchor, stat.table_index), []).append(stat)
    return grouped


def _name(stat: ReportedStat) -> str | None:
    """The row's name: the stub cell that says Total or Missing when the label
    is split over two columns, else the first-column label."""
    return stat.stub_label if stat.stub_label is not None else stat.group_label


def _label(stat: ReportedStat) -> str:
    return (_name(stat) or "").strip().casefold()


def _plain_label(stat: ReportedStat) -> str:
    """The row label without a trailing note or punctuation: 'Total (n=120):'
    reads as 'total'."""
    label = re.sub(r"\([^)]*\)", " ", _name(stat) or "")
    return re.sub(r"[^\w\s]", " ", label).strip().casefold()


def _has_cue(text: str, cues: tuple[str, ...]) -> bool:
    folded = text.casefold()
    return any(re.search(rf"(?<!\w){re.escape(cue)}s?(?!\w)", folded) for cue in cues)


def evaluate_percentage_sums(
    stats: list[ReportedStat],
    *,
    tables: list[TableBlock] | None = None,
    keywords: ForensicsKeywords | None = None,
    policy: PercentageSumPolicy | None = None,
    contexts: dict[int, dict] | None = None,
    assessment_records: list[dict] | None = None,
) -> list[ForensicsFlagDraft]:
    """Flag a table whose percentages are evidently parts of one whole but do
    not total 100%. A near-100 sum or matching frequencies cannot establish
    exhaustive, non-overlapping categories. Require a whole-table declaration
    and retain explicit overlap/incomplete/rate exclusions."""
    keywords = keywords or load_keywords()
    policy = policy or load_percentage_policy()
    context_policy = load_table_context_policy()
    flags: list[ForensicsFlagDraft] = []
    groups: dict[tuple[str, int | None], list[ReportedStat]] = {}
    for stat in stats:
        if stat.kind == "descriptive" and not stat.low_confidence and stat.stat_name:
            groups.setdefault((stat.anchor, stat.table_index), []).append(stat)
    for (anchor, table_index), members in groups.items():
        if not any(member.stat_name == "percentage" for member in members):
            continue
        context = (contexts or {}).get(table_index, {})
        record = {
            "table_index": table_index,
            "anchor": anchor,
            "state": "unassessed",
            "reason": "distribution_not_established",
            "context": context,
            "policy_version": policy.version,
        }
        if assessment_records is not None:
            assessment_records.append(record)
        parts = [
            m
            for m in members
            if m.stat_name == "percentage"
            and _label(m) not in keywords.total_labels
            and _plain_label(m) not in policy.total_row_labels
        ]
        total_rows = [m for m in members if _plain_label(m) in policy.total_row_labels]
        if sum(m.stat_name == "percentage" for m in total_rows) > 1:
            record["reason"] = "multiple_totals"
            continue  # several totals: sub-sections, not one distribution
        if len(parts) < 2:
            record["reason"] = "insufficient_categories"
            continue  # one percentage alone says nothing about "sums to 100"
        if any(not 0 <= r.value <= policy.max_part_percent for r in parts):
            record.update(state="excluded", reason="not_percentage_shares")
            continue  # a share of a whole cannot exceed 100: these are rates
        header_text = title = caption = ""
        if tables is not None and table_index is not None and table_index < len(tables):
            if not table_statistical_cells_complete(tables[table_index], keywords):
                record["reason"] = "incomplete_table_cells"
                continue
            layout = table_layout(tables[table_index], keywords)
            if layout is not None:
                header_text = " | ".join(cell for row in layout.header_rows for cell in row)
                # A title line inside the grid (the survey question) can say the
                # categories overlap, just like a caption.
                title = " ".join(cell for row in layout.title_rows for cell in row)
            caption = tables[table_index].caption or ""
        declaration = f"{header_text}\n{title}\n{caption}\n{context.get('text', '')}"
        if _has_cue(declaration, policy.independent_header_cues) or has_pattern(
            declaration, context_policy["distribution_veto_patterns"]
        ):
            record.update(state="excluded", reason="independent_or_incomplete_categories")
            continue
        whole, whole_text, subtotal_basis = 100.0, None, None
        subtotal = next((m for m in total_rows if m.stat_name == "percentage"), None)
        missing = [r for r in parts if _plain_label(r) in policy.missing_row_labels]
        # The shares are held to 100. A Total below 100 is used instead only
        # when the table prints the Missing row that makes up the rest; then
        # the answered shares are compared with that valid subtotal.
        if subtotal is not None and subtotal.value < 100.0 and missing:
            remainder_allowance = rounding_allowance(
                [subtotal.raw_text, *(r.raw_text for r in missing)], None, policy
            )
            _, unaccounted = percentage_sum(
                [subtotal.value, *(r.value for r in missing)], remainder_allowance
            )
            if not unaccounted:
                parts = [r for r in parts if r not in missing]
                whole, whole_text = subtotal.value, subtotal.raw_text
                subtotal_basis = VALID_SUBTOTAL_BASIS
        tolerance = rounding_allowance([row.raw_text for row in parts], whole_text, policy)
        total, off = percentage_sum([row.value for row in parts], tolerance, whole)
        basis = subtotal_basis or next(
            (
                name
                for name, shown in (
                    ("total_row", bool(total_rows)),
                    ("whole_header", _has_cue(header_text, policy.whole_header_cues)),
                    (
                        "complete_distribution",
                        has_pattern(declaration, context_policy["complete_patterns"])
                        and has_pattern(declaration, context_policy["exclusive_patterns"]),
                    ),
                )
                if shown
            ),
            None,
        )
        if basis is None:
            continue
        record.update(
            state="assessed",
            reason=None,
            whole_basis=basis,
            total=total,
            whole=whole,
            allowance=tolerance,
        )
        if off:
            excerpt = ", ".join(f"{_name(r) or '?'}: {r.raw_text}" for r in parts)
            flags.append(
                ForensicsFlagDraft(
                    severity=FlagSeverity.low,
                    evidence_excerpt=excerpt,
                    page_anchor=anchor,
                    detail={
                        "kind": "percentage_sum_off",
                        "reason": percent_sum_wording(total, whole, tolerance, basis),
                        "total": total,
                        "whole": whole,
                        "tolerance": tolerance,
                        # The shares as read, so a misread one can be corrected
                        # and the sum rechecked later.
                        "parts": [{"label": _name(r), "value": r.value} for r in parts],
                        "whole_basis": basis,
                        "policy_version": policy.version,
                        "distribution_context": context,
                    },
                )
            )
    return flags


def evaluate_group_counts(
    stats: list[ReportedStat],
    keywords: ForensicsKeywords | None = None,
    *,
    tables: list[TableBlock] | None = None,
    policy: PercentageSumPolicy | None = None,
    assessment_records: list[dict] | None = None,
) -> list[ForensicsFlagDraft]:
    """Flag a table whose group sizes add up to more than its own Total row.
    A table with several Total rows (a valid subtotal and an overall total,
    or one per section), or with several blocks, is left unassessed rather
    than guessing which groups each covers; a Missing row is not a group."""
    keywords = keywords or load_keywords()
    policy = policy or load_percentage_policy()
    flags: list[ForensicsFlagDraft] = []
    for (anchor, table_index), rows in _by_table(stats, "n").items():
        total_rows = [r for r in rows if _label(r) in keywords.total_labels]
        group_rows = [
            r
            for r in rows
            if r not in total_rows and _plain_label(r) not in policy.missing_row_labels
        ]
        if not total_rows or len(group_rows) < 2:
            continue  # no stated total, or nothing to sum against it
        record = {"table_index": table_index, "anchor": anchor, "state": "assessed", "reason": None}
        if assessment_records is not None:
            assessment_records.append(record)
        if len(total_rows) > 1:
            record.update(state="unassessed", reason="multiple_totals")
            continue
        if (
            tables is not None
            and table_index is not None
            and table_index < len(tables)
            and not table_single_block(tables[table_index], keywords)
        ):
            # A second block may put other figures in the count column, so the
            # sum would not be this table's. Blank cells do not matter here.
            record.update(state="unassessed", reason="several_blocks")
            continue
        total_stated = total_rows[0].value
        group_sum, exceeds = group_count_excess([r.value for r in group_rows], total_stated)
        if exceeds:
            excerpt = ", ".join(f"{_name(r) or '?'}: {r.raw_text}" for r in group_rows)
            excerpt += f"; {_name(total_rows[0])}: {total_rows[0].raw_text}"
            flags.append(
                ForensicsFlagDraft(
                    severity=FlagSeverity.low,
                    evidence_excerpt=excerpt,
                    page_anchor=anchor,
                    detail={
                        "kind": "group_count_exceeds_total",
                        "reason": GROUP_COUNT_EXCEEDS_TOTAL_WORDING.format(
                            group_sum=int(group_sum), total=int(total_stated)
                        ),
                        "group_sum": group_sum,
                        "total": total_stated,
                        "groups": [{"label": _name(r), "value": r.value} for r in group_rows],
                    },
                )
            )
    return flags
