"""Recheck of a statistics finding on values the instructor corrected (F6,
V-105).

Nothing here does its own mathematics. GRIM, GRIMMER, the p recalculation
and the two sum rules are the functions the manuscript check itself calls;
this module hands them the corrected values and words the outcome.

It reaches the statistics libraries, so it is loaded only when a recheck
runs, in a worker thread, the way the pipeline loads the check itself.
"""

from typing import Any

from app.checks.forensics.checks import GRIM_INCONSISTENT_WORDING, GRIMMER_INCONSISTENT_WORDING
from app.checks.forensics.correction_inputs import (
    GRIM_CONSISTENT_WORDING,
    GRIMMER_CONSISTENT_WORDING,
    GROUP_CONSISTENT_WORDING,
    NOT_RECHECKED_WORDING,
    P_CONSISTENT_WORDING,
    P_TAIL_UNSETTLED_WORDING,
    PERCENT_CONSISTENT_WORDING,
    PERCENT_SUBTOTAL_CONSISTENT_WORDING,
    SEVERITY_NOTE,
    STATE_CONSISTENT,
    STATE_NOT_RECHECKED,
    STATE_STILL_INCONSISTENT,
    Number,
    outcome,
    p_display_places,
    reported_p_format,
)
from app.checks.forensics.extract import ReportedStat
from app.checks.forensics.grim import grim_check, grimmer_check
from app.checks.forensics.pcheck import judge_p_stat
from app.checks.forensics.sanity import (
    GROUP_COUNT_EXCEEDS_TOTAL_WORDING,
    compared_with_subtotal,
    group_count_excess,
    percent_sum_wording,
    percentage_sum,
)


def _recheck_mean(values: dict[str, Number], *, with_sd: bool) -> dict:
    n, mean, places = values["n"], values["mean"], values["mean_precision"]
    mean_text = f"{mean:.{places}f}"
    arithmetic: dict[str, Any] = {"n": n, "mean": mean, "mean_precision": places}
    if not grim_check(n, mean, prec=places):
        # As in the manuscript check: an SD cannot be consistent with a mean
        # that is itself not reachable, so the mean is the finding.
        return outcome(
            STATE_STILL_INCONSISTENT,
            "grim_inconsistent",
            GRIM_INCONSISTENT_WORDING.format(mean=mean_text, n=n),
            arithmetic,
        )
    if not with_sd:
        return outcome(
            STATE_CONSISTENT, None, GRIM_CONSISTENT_WORDING.format(mean=mean_text, n=n), arithmetic
        )
    sd, sd_places = values["sd"], values["sd_precision"]
    sd_text = f"{sd:.{sd_places}f}"
    arithmetic.update(sd=sd, sd_precision=sd_places)
    sd_check = grimmer_check(mean, sd, n, m_prec=places, sd_prec=sd_places)
    if sd_check.unassessed_reason:
        arithmetic["unassessed_reason"] = sd_check.unassessed_reason
        return outcome(
            STATE_NOT_RECHECKED, "grimmer_inconsistent", NOT_RECHECKED_WORDING, arithmetic
        )
    if sd_check.passed:
        return outcome(
            STATE_CONSISTENT,
            None,
            GRIMMER_CONSISTENT_WORDING.format(sd=sd_text, mean=mean_text, n=n),
            arithmetic,
        )
    return outcome(
        STATE_STILL_INCONSISTENT,
        "grimmer_inconsistent",
        GRIMMER_INCONSISTENT_WORDING.format(sd=sd_text, mean=mean_text, n=n),
        arithmetic,
    )


def _recheck_p(detail: dict, values: dict[str, Number]) -> dict:
    comparison, _ = reported_p_format(detail) or ("=", 0)
    p_places = values["p_value_precision"]
    # Judged at the printed places; shown the way the check shows it.
    shown_places = p_display_places(p_places)
    reported_text = f"{comparison} {values['p_value']:.{shown_places}f}"
    stat = ReportedStat(
        kind="inferential",
        anchor="",
        page=None,
        paragraph=None,
        source="text",
        # Only its presence matters to the judgement; no manuscript text here.
        raw_text="corrected values",
        test_type=detail["test_type"],
        df1=values.get("df1"),
        df2=values.get("df2"),
        test_value=values["test_value"],
        test_comparison="=",
        p_value=values["p_value"],
        p_comparison=comparison,
        test_value_precision=values["test_value_precision"],
        p_value_precision=p_places,
    )
    tail_complete = detail.get("tail_context_complete") is not False
    judgement = judge_p_stat(
        stat,
        one_tailed_in_text=bool(detail.get("one_tailed_in_text")),
        tail_context_complete=tail_complete,
    )
    arithmetic: dict[str, Any] = {"reported_p_display": reported_text}
    if judgement.result is None:
        return outcome(STATE_NOT_RECHECKED, detail.get("kind"), NOT_RECHECKED_WORDING, arithmetic)
    if judgement.flag is not None:
        found = judgement.flag.detail
        arithmetic.update(
            computed_p=found["computed_p"], computed_p_display=found["computed_p_display"]
        )
        if "one_tailed_computed_p" in found:
            arithmetic["one_tailed_computed_p"] = found["one_tailed_computed_p"]
        return outcome(STATE_STILL_INCONSISTENT, found["kind"], found["reason"], arithmetic)
    computed_text = f"{judgement.result.computed_p:.{shown_places}f}"
    arithmetic.update(
        computed_p=judgement.result.computed_p, computed_p_display=f"≈ {computed_text}"
    )
    # A two-tailed mismatch that a one-tailed reading would resolve is not a
    # finding when the tail description could not be read; say exactly that.
    wording = P_TAIL_UNSETTLED_WORDING if judgement.result.error else P_CONSISTENT_WORDING
    return outcome(
        STATE_CONSISTENT,
        None,
        wording.format(
            reported_p=reported_text, computed_p=computed_text, test_type=detail["test_type"]
        ),
        arithmetic,
    )


def _numbered(values: dict[str, Number], prefix: str) -> list[Number]:
    out: list[Number] = []
    while f"{prefix}_{len(out) + 1}" in values:
        out.append(values[f"{prefix}_{len(out) + 1}"])
    return out


def _recheck_percentages(detail: dict, values: dict[str, Number]) -> dict:
    tolerance = detail["tolerance"]
    # Findings saved before the whole was recorded were always held to 100.
    whole = detail.get("whole", 100.0)
    basis = detail.get("whole_basis")
    total, off = percentage_sum(_numbered(values, "part"), tolerance, whole)
    arithmetic = {"total": total, "tolerance": tolerance, "whole": whole}
    if off:
        return outcome(
            STATE_STILL_INCONSISTENT,
            "percentage_sum_off",
            percent_sum_wording(total, whole, tolerance, basis),
            arithmetic,
        )
    consistent = (
        PERCENT_SUBTOTAL_CONSISTENT_WORDING
        if compared_with_subtotal(whole, basis)
        else PERCENT_CONSISTENT_WORDING
    )
    return outcome(
        STATE_CONSISTENT,
        None,
        consistent.format(total=total, whole=whole, tolerance=tolerance),
        arithmetic,
    )


def _recheck_groups(values: dict[str, Number]) -> dict:
    total = values["total"]
    group_sum, exceeds = group_count_excess(_numbered(values, "group"), total)
    arithmetic = {"group_sum": group_sum, "total": total}
    wording = GROUP_COUNT_EXCEEDS_TOTAL_WORDING if exceeds else GROUP_CONSISTENT_WORDING
    return outcome(
        STATE_STILL_INCONSISTENT if exceeds else STATE_CONSISTENT,
        "group_count_exceeds_total" if exceeds else None,
        wording.format(group_sum=int(group_sum), total=int(total)),
        arithmetic,
    )


def _recheck_kind(detail: dict, values: dict[str, Number]) -> dict:
    kind = detail.get("kind")
    if kind == "grim_inconsistent":
        return _recheck_mean(values, with_sd=False)
    if kind == "grimmer_inconsistent":
        return _recheck_mean(values, with_sd=True)
    if kind in ("p_value_mismatch", "p_value_decision_error"):
        return _recheck_p(detail, values)
    if kind == "percentage_sum_off":
        return _recheck_percentages(detail, values)
    if kind == "group_count_exceeds_total":
        return _recheck_groups(values)
    raise ValueError(f"no recheck for finding kind {kind!r}")


def recheck(detail: dict, values: dict[str, Number]) -> dict:
    """Run the finding's own check on a validated corrected value set.

    Deterministic: the same finding and values always give the same result.
    `kind` in the result names the possible inconsistency that applies to
    the corrected values, which can differ from the original finding's (a
    corrected SD row may now fail on its mean, a decision error may become a
    plain mismatch). The finding keeps the severity it was first given, so
    that case carries a note saying so.
    """
    result = _recheck_kind(detail, values)
    if result["state"] == STATE_STILL_INCONSISTENT and result["kind"] != detail.get("kind"):
        result["severity_note"] = SEVERITY_NOTE
    return result
