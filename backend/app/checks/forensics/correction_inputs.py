"""The values of a statistics finding the instructor may correct after a
misread, and the validation of what they enter (F6, V-105).

A finding stands on the numbers the extraction read. When one of them was
read wrongly (an n, a mean, a p-value, a percentage), the honest answer is
not to argue with the finding but to let the instructor enter what the
manuscript really prints and run the same arithmetic again. This module
reads the stored inputs back out of a finding and validates the corrected
ones; `correction.py` runs the recheck.

Kept free of the statistics libraries on purpose: every finding page reads
its correctable values through here, and those libraries are loaded only
when a recheck actually runs.

Decimal places are their own fields because GRIM and the p recalculation
judge at the printed precision and a JSON number cannot carry it: 0.050
arrives as 0.05.
"""

import json
import math
import re
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.checks.forensics.percentage_policy import load_percentage_policy
from app.errors import StatCorrectionInvalidError

_DEFAULT_FILE = Path(__file__).parent / "data" / "stat_correction_policy.json"

Number = int | float

STATE_CONSISTENT = "consistent"
STATE_STILL_INCONSISTENT = "still_inconsistent"
STATE_NOT_RECHECKED = "not_rechecked"
STATE_ORIGINAL_RESTORED = "original_restored"

# The reason recorded on a finding that is set aside because the corrected
# values are consistent. Written by the system, never by the instructor.
SET_ASIDE_REASON = (
    "Set aside after the instructor corrected the values read from the "
    "manuscript; the corrected values are consistent."
)

GRIM_CONSISTENT_WORDING = (
    "With the corrected values, the mean ({mean}) is consistent with the "
    "sample size (n = {n}) at the reported precision."
)
GRIMMER_CONSISTENT_WORDING = (
    "With the corrected values, the standard deviation ({sd}) is consistent "
    "with the mean ({mean}) and sample size (n = {n})."
)
P_CONSISTENT_WORDING = (
    "With the corrected values, the reported p-value ({reported_p}) is "
    "consistent with the recalculated value ({computed_p}) for this "
    "{test_type} test."
)
P_TAIL_UNSETTLED_WORDING = (
    "With the corrected values, the reported p-value ({reported_p}) is "
    "consistent with a one-tailed recalculation for this {test_type} test. "
    "Some source content was excluded, so the manuscript's test-tail "
    "description could not be fully checked and no inconsistency is established."
)
PERCENT_CONSISTENT_WORDING = (
    "With the corrected values, the percentages sum to {total:.1f}%, within "
    "{tolerance:g} pt of 100%, which rounding can explain."
)
PERCENT_SUBTOTAL_CONSISTENT_WORDING = (
    "With the corrected values, the answered percentages sum to {total:.1f}%, "
    "within {tolerance:g} pt of the {whole:g}% the table gives as its valid "
    "subtotal, which rounding can explain."
)
GROUP_CONSISTENT_WORDING = (
    "With the corrected values, the group sample sizes sum to {group_sum}, "
    "which does not exceed the stated total of {total}."
)
NOT_RECHECKED_WORDING = (
    "The corrected values could not be rechecked by this test, so they do not "
    "settle the finding. Please verify the values against the manuscript."
)
ORIGINAL_RESTORED_WORDING = (
    "The values are back to the original reading from the manuscript, so the original finding "
    "applies again."
)

# Readiness counts a finding at the severity it was first given. When the
# corrected values still show a possible inconsistency, but a different one,
# that severity is not recalculated, and the instructor is told so.
SEVERITY_NOTE = (
    "The corrected values show a different possible inconsistency than the "
    "original finding. Readiness still counts this finding at its original "
    "severity, which is not recalculated after a correction."
)

NOTHING_CHANGED_MESSAGE = (
    "No value was changed. Enter the value as the manuscript prints it, then recheck."
)
INVALID_MESSAGE = "Some corrected values cannot be used. Nothing was saved."
UNKNOWN_FIELD_MESSAGE = "This finding has no value with this name."
MISSING_FIELD_MESSAGE = "This value is missing. Send every value of the finding, changed or not."
NOT_FINITE_MESSAGE = "Enter a finite number."
NOT_WHOLE_MESSAGE = "Enter a whole number."
RANGE_MESSAGE = "Enter a value from {minimum} to {maximum}."
ABOVE_MESSAGE = "Enter a value greater than {minimum}, up to {maximum}."
TOO_MANY_DECIMALS_MESSAGE = (
    "This value has more decimal places than the {places} stated for it. "
    "Correct the number of decimal places as well."
)

# Each printed value and the field holding its printed decimal places.
_PRECISION_OF = {
    "mean": "mean_precision",
    "sd": "sd_precision",
    "test_value": "test_value_precision",
    "p_value": "p_value_precision",
}

_REPORTED_P_DISPLAY = re.compile(r"^([=<>]) (\d+(?:\.(\d+))?)$")
_PLAIN_NUMBER = re.compile(r"^[-+]?\d+(?:\.(\d+))?$")
_CELL_NUMBER = re.compile(r"^\s*([-+]?\d+(?:\.\d+)?)\s*%?\s*$")


@dataclass(frozen=True)
class FieldRule:
    label: str
    label_unnamed: str | None
    value_type: str  # "integer" | "number"
    minimum: float
    maximum: float
    exclusive_minimum: bool


@dataclass(frozen=True)
class CorrectionPolicy:
    version: str
    max_fields: int
    max_note_chars: int
    # How much of an unrecognised value name is repeated back in an error.
    max_key_chars: int
    fields: dict[str, FieldRule]


@dataclass(frozen=True)
class StatField:
    """One value the instructor may correct, as it was read."""

    key: str
    label: str
    value: Number
    value_type: str
    minimum: float
    maximum: float
    exclusive_minimum: bool = False


_VALUE_TYPES = ("integer", "number")
# Every kind of value the code offers for correction must be described.
_REQUIRED_FIELDS = (
    "n",
    "mean",
    "mean_precision",
    "sd",
    "sd_precision",
    "test_value",
    "test_value_precision",
    "df1",
    "df2",
    "p_value",
    "p_value_precision",
    "part",
    "group",
    "total",
)
# Rows of a table: labelled by the row's own label, or by position without one.
_ROW_FIELDS = ("part", "group")


def _field_rule(name: str, rule: object, source: Path) -> FieldRule:
    def fail(problem: str) -> ValueError:
        return ValueError(f"{source}: field {name!r} {problem}")

    if not isinstance(rule, dict):
        raise fail("must be an object")
    label = rule.get("label")
    if not isinstance(label, str) or not label.strip():
        raise fail("needs a label")
    if rule.get("type") not in _VALUE_TYPES:
        raise fail(f"needs a type of {' or '.join(_VALUE_TYPES)}")
    for bound in ("min", "max"):
        value = rule.get(bound)
        if isinstance(value, bool) or not isinstance(value, int | float):
            raise fail(f"needs a numeric {bound}")
        if not math.isfinite(value):
            raise fail(f"needs a finite {bound}")
    if rule["min"] > rule["max"]:
        raise fail("has a min above its max")
    unnamed = rule.get("label_unnamed")
    if name in _ROW_FIELDS and not (isinstance(unnamed, str) and unnamed.strip()):
        raise fail("needs a label_unnamed for rows without a label")
    return FieldRule(
        label=label,
        label_unnamed=unnamed if name in _ROW_FIELDS else None,
        value_type=rule["type"],
        minimum=rule["min"],
        maximum=rule["max"],
        exclusive_minimum=bool(rule.get("exclusive_min", False)),
    )


@lru_cache(maxsize=4)
def _read_policy(source: Path) -> CorrectionPolicy:
    """Read and check the policy file once. A file that leaves a value without
    a range would let any number through, so it is refused here, by name,
    rather than discovered on a request."""
    raw = json.loads(source.read_text(encoding="utf-8"))
    if not isinstance(raw, dict) or not isinstance(raw.get("fields"), dict):
        raise ValueError(f"{source}: needs a 'fields' object")
    missing = [name for name in _REQUIRED_FIELDS if name not in raw["fields"]]
    if missing:
        raise ValueError(f"{source}: missing field(s) {', '.join(missing)}")
    limits = {}
    for key in ("max_fields", "max_note_chars", "max_key_chars"):
        value = raw.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            raise ValueError(f"{source}: {key!r} must be a whole number of at least 1")
        limits[key] = value
    if not isinstance(raw.get("version"), str) or not raw["version"].strip():
        raise ValueError(f"{source}: needs a version")
    return CorrectionPolicy(
        version=raw["version"],
        fields={name: _field_rule(name, rule, source) for name, rule in raw["fields"].items()},
        **limits,
    )


def load_correction_policy(path: Path | None = None) -> CorrectionPolicy:
    """The correction policy, read from disk once per file and then reused."""
    if path is None:
        from app.config import get_settings

        path = get_settings().forensics_stat_correction_policy_file
    return _read_policy(Path(path or _DEFAULT_FILE))


def _is_number(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


def _is_whole(value: object, *, at_least: int = 0) -> bool:
    return _is_number(value) and value == int(value) and value >= at_least


def _decimals(value: Number) -> int:
    """Decimal places in the shortest text that reads back as this number."""
    # Normalised, so that 1.0 has none and 0.050 has two.
    return max(0, -Decimal(repr(float(value))).normalize().as_tuple().exponent)


def _field(
    policy: CorrectionPolicy,
    rule_name: str,
    key: str,
    value: Number,
    *,
    row_label: str | None = None,
    index: int | None = None,
    at_least: float | None = None,
    at_most: float | None = None,
) -> StatField:
    rule = policy.fields[rule_name]
    if rule.label_unnamed is None:
        label = rule.label
    elif row_label:
        label = rule.label.format(label=row_label)
    else:
        label = rule.label_unnamed.format(index=index)
    return StatField(
        key=key,
        label=label,
        value=int(value) if rule.value_type == "integer" else float(value),
        value_type=rule.value_type,
        # A limit the check itself works under can only narrow the range.
        minimum=rule.minimum if at_least is None else max(rule.minimum, at_least),
        maximum=rule.maximum if at_most is None else min(rule.maximum, at_most),
        exclusive_minimum=rule.exclusive_minimum,
    )


def _mean_fields(
    detail: dict, policy: CorrectionPolicy, *, with_sd: bool
) -> list[StatField] | None:
    from app.config import get_settings

    n, mean, mean_precision = detail.get("n"), detail.get("mean"), detail.get("mean_precision")
    if not (_is_whole(n, at_least=1) and _is_number(mean) and _is_whole(mean_precision)):
        return None
    fields = [
        _field(
            policy,
            "n",
            "n",
            n,
            # An SD needs two observations; a mean needs one.
            at_least=2 if with_sd else None,
            at_most=get_settings().forensics_grimmer_max_observations,
        ),
        _field(policy, "mean", "mean", mean),
        _field(policy, "mean_precision", "mean_precision", mean_precision),
    ]
    if with_sd:
        sd, sd_precision = detail.get("sd"), detail.get("sd_precision")
        if not (_is_number(sd) and sd >= 0 and _is_whole(sd_precision)):
            return None
        fields += [
            _field(policy, "sd", "sd", sd),
            _field(policy, "sd_precision", "sd_precision", sd_precision),
        ]
    return fields


# The check shows a p-value printed without decimals at this many places.
P_DISPLAY_PLACES_WITHOUT_DECIMALS = 3


def p_display_places(places: int) -> int:
    """Decimal places the check shows a reported p with: its own, or the
    display default when it was printed with none."""
    return places or P_DISPLAY_PLACES_WITHOUT_DECIMALS


def reported_p_format(detail: dict) -> tuple[str, int] | None:
    """The comparison sign and printed decimal places of the reported p.

    The places are the ones the check judged with. Newer findings store them.
    For an older one they are read from the display text, except where that
    text cannot tell: a p printed as "1" is displayed as "1.000", the same as
    one printed "1.000". Such a finding is left uncorrectable, not guessed.
    """
    display = detail.get("reported_p_display")
    match = _REPORTED_P_DISPLAY.match(display) if isinstance(display, str) else None
    if match is None:
        return None
    shown = len(match.group(3) or "")
    stored = detail.get("p_value_precision")
    if stored is not None:
        if not _is_whole(stored) or p_display_places(int(stored)) != shown:
            return None
        return match.group(1), int(stored)
    p_value = detail.get("reported_p")
    ambiguous = (
        shown == P_DISPLAY_PLACES_WITHOUT_DECIMALS and _is_number(p_value) and _is_whole(p_value)
    )
    return None if ambiguous else (match.group(1), shown)


def _p_fields(detail: dict, policy: CorrectionPolicy) -> list[StatField] | None:
    test_display = detail.get("test_value_display")
    test_match = _PLAIN_NUMBER.match(test_display) if isinstance(test_display, str) else None
    reported = reported_p_format(detail)
    p_value = detail.get("reported_p")
    if (
        test_match is None
        or reported is None
        or not isinstance(detail.get("test_type"), str)
        or not (_is_number(p_value) and 0 <= p_value <= 1)
    ):
        return None  # saved before these inputs were kept: nothing to recheck from
    fields = [
        _field(policy, "test_value", "test_value", float(test_display)),
        _field(
            policy,
            "test_value_precision",
            "test_value_precision",
            len(test_match.group(1) or ""),
        ),
    ]
    for key in ("df1", "df2"):
        value = detail.get(key)
        if value is None:
            continue
        if not (_is_number(value) and value > 0):
            return None
        fields.append(_field(policy, key, key, value))
    fields += [
        _field(policy, "p_value", "p_value", p_value),
        _field(policy, "p_value_precision", "p_value_precision", reported[1]),
    ]
    return fields


def _stored_rows(rows: object) -> list[tuple[str | None, float]] | None:
    if not isinstance(rows, list) or not rows:
        return None
    out: list[tuple[str | None, float]] = []
    for row in rows:
        if not isinstance(row, dict) or not _is_number(row.get("value")):
            return None
        label = row.get("label")
        out.append((label if isinstance(label, str) and label.strip() else None, row["value"]))
    return out


def _excerpt_rows(excerpt: str) -> list[tuple[str | None, float]] | None:
    """Rows of a 'label: text, label: text' excerpt, for findings saved before
    their values were kept. The caller accepts them only when they add up to
    the stored total, since a label may itself contain a comma or a colon."""
    out: list[tuple[str | None, float]] = []
    for piece in excerpt.split(", "):
        label, separator, cell = piece.rpartition(": ")
        match = _CELL_NUMBER.match(cell)
        if not separator or match is None:
            return None
        label = label.strip()
        out.append((label if label and label != "?" else None, float(match.group(1))))
    return out or None


def _adds_up(rows: list[tuple[str | None, float]], stored_sum: object) -> bool:
    return _is_number(stored_sum) and math.isclose(
        sum(value for _, value in rows), stored_sum, abs_tol=1e-6
    )


def _percentage_fields(
    detail: dict, excerpt: str, policy: CorrectionPolicy
) -> list[StatField] | None:
    if not _is_number(detail.get("tolerance")):
        return None
    rows = _stored_rows(detail.get("parts")) or _excerpt_rows(excerpt)
    if rows is None or len(rows) < 2 or not _adds_up(rows, detail.get("total")):
        return None
    ceiling = load_percentage_policy().max_part_percent
    return [
        _field(policy, "part", f"part_{i}", value, row_label=label, index=i, at_most=ceiling)
        for i, (label, value) in enumerate(rows, start=1)
    ]


def _group_fields(detail: dict, excerpt: str, policy: CorrectionPolicy) -> list[StatField] | None:
    total = detail.get("total")
    rows = _stored_rows(detail.get("groups"))
    if rows is None:
        groups_text, separator, total_text = excerpt.rpartition("; ")
        total_rows = _excerpt_rows(total_text) if separator else None
        rows = _excerpt_rows(groups_text) if separator else None
        if total_rows is None or len(total_rows) != 1 or total_rows[0][1] != total:
            return None
    if (
        rows is None
        or len(rows) < 2
        or not _is_whole(total)
        or not all(_is_whole(value) for _, value in rows)
        or not _adds_up(rows, detail.get("group_sum"))
    ):
        return None
    fields = [
        _field(policy, "group", f"group_{i}", value, row_label=label, index=i)
        for i, (label, value) in enumerate(rows, start=1)
    ]
    return [*fields, _field(policy, "total", "total", total)]


def correctable_fields(
    detail: dict | None, evidence_excerpt: str, policy: CorrectionPolicy | None = None
) -> list[StatField] | None:
    """The values of a statistics finding that can be corrected, as read.

    None when the finding is not one of the recheckable kinds, or was saved
    without the inputs its check needs. Never a guess at a missing input.
    """
    detail = detail or {}
    policy = policy or load_correction_policy()
    kind = detail.get("kind")
    if kind == "grim_inconsistent":
        fields = _mean_fields(detail, policy, with_sd=False)
    elif kind == "grimmer_inconsistent":
        fields = _mean_fields(detail, policy, with_sd=True)
    elif kind in ("p_value_mismatch", "p_value_decision_error"):
        fields = _p_fields(detail, policy)
    elif kind == "percentage_sum_off":
        fields = _percentage_fields(detail, evidence_excerpt, policy)
    elif kind == "group_count_exceeds_total":
        fields = _group_fields(detail, evidence_excerpt, policy)
    else:
        return None
    if fields is None or len(fields) > policy.max_fields:
        return None
    return fields


def values_as_read(fields: list[StatField]) -> dict[str, Number]:
    return {field.key: field.value for field in fields}


def _plain(number: float) -> str:
    return str(int(number)) if number == int(number) else str(number)


def _value_error(field: StatField, value: object) -> str | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return NOT_FINITE_MESSAGE
    if isinstance(value, float) and not math.isfinite(value):
        return NOT_FINITE_MESSAGE
    # Bounds before anything else touches the number: a JSON integer can be
    # too large for a float, and comparing does not convert it.
    below = value <= field.minimum if field.exclusive_minimum else value < field.minimum
    if below or value > field.maximum:
        wording = ABOVE_MESSAGE if field.exclusive_minimum else RANGE_MESSAGE
        return wording.format(minimum=_plain(field.minimum), maximum=_plain(field.maximum))
    if field.value_type == "integer" and value != int(value):
        return NOT_WHOLE_MESSAGE
    return None


def _echoed(key: str, policy: CorrectionPolicy) -> str:
    """A value name as repeated in an error: never more than a short prefix of
    what the client sent."""
    return key if len(key) <= policy.max_key_chars else key[: policy.max_key_chars] + "..."


def validate_correction(
    fields: list[StatField],
    submitted: dict[str, Any],
    current: dict[str, Number],
    policy: CorrectionPolicy | None = None,
) -> dict[str, Number]:
    """The corrected value set, checked. Every value of the finding must be
    sent, changed or not, so that what is rechecked is exactly what the
    instructor saw and submitted. Raises with every rejected value named.

    `current` is the set in force now (the latest correction, or the original
    reading); submitting it again changes nothing and is refused.
    """
    policy = policy or load_correction_policy()
    by_key = {field.key: field for field in fields}
    errors: list[dict[str, str]] = []
    corrected: dict[str, Number] = {}
    for key, value in submitted.items():
        field = by_key.get(key)
        if field is None:
            errors.append({"field": _echoed(key, policy), "message": UNKNOWN_FIELD_MESSAGE})
            continue
        message = _value_error(field, value)
        if message is not None:
            errors.append({"field": key, "message": message})
            continue
        corrected[key] = int(value) if field.value_type == "integer" else float(value)
    errors += [
        {"field": field.key, "message": MISSING_FIELD_MESSAGE}
        for field in fields
        if field.key not in submitted
    ]
    if not errors:
        for key, places_key in _PRECISION_OF.items():
            if key in corrected and _decimals(corrected[key]) > corrected[places_key]:
                errors.append(
                    {
                        "field": key,
                        "message": TOO_MANY_DECIMALS_MESSAGE.format(places=corrected[places_key]),
                    }
                )
    if errors:
        raise StatCorrectionInvalidError(INVALID_MESSAGE, errors)
    # In the finding's own order, whatever order the values were sent in.
    corrected = {field.key: corrected[field.key] for field in fields}
    if corrected == current:
        raise StatCorrectionInvalidError(
            NOTHING_CHANGED_MESSAGE, [{"field": "values", "message": NOTHING_CHANGED_MESSAGE}]
        )
    return corrected


def outcome(state: str, kind: str | None, summary: str, arithmetic: dict[str, Any]) -> dict:
    return {"state": state, "kind": kind, "summary": summary, "arithmetic": arithmetic}


def original_restored(detail: dict) -> dict:
    """The outcome when the values are put back to the original reading: the
    original finding itself, not a second calculation of it."""
    reason = detail.get("reason")
    summary = ORIGINAL_RESTORED_WORDING
    if isinstance(reason, str) and reason.strip():
        summary = f"{summary} {reason}"
    return outcome(STATE_ORIGINAL_RESTORED, detail.get("kind"), summary, {})
