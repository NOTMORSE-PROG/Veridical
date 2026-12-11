"""One reading of a finding for every role: its title, the check family it
belongs to and what to check. The words come from `data/finding_copy.json`
and the problem titles from the report's `problem_labels.json`, so the
instructor's detail and the panelist's desk never word the same finding
differently."""

import json
from functools import lru_cache
from pathlib import Path

_DATA = Path(__file__).parent / "data" / "finding_copy.json"
_PROBLEM_LABELS = Path(__file__).parent.parent / "report" / "data" / "problem_labels.json"


@lru_cache
def _copy() -> dict:
    return json.loads(_DATA.read_text("utf-8"))


@lru_cache
def _problem_labels() -> dict[str, str]:
    return json.loads(_PROBLEM_LABELS.read_text("utf-8"))


def family_label(check_kind: str) -> str:
    family = _copy()["families"].get(check_kind)
    return family["label"] if family else check_kind.replace("_", " ").capitalize()


def finding_title(check_kind: str, problem_kind: str | None, criterion_text: str | None) -> str:
    labelled = _problem_labels().get(problem_kind or "")
    if labelled:
        return labelled
    if criterion_text:
        return criterion_text
    family = _copy()["families"].get(check_kind)
    return family["title"] if family else _copy()["unknown_family"]["title"]


def what_to_check(
    check_kind: str,
    problem_kind: str | None,
    *,
    has_pair: bool = False,
    has_citation_comparison: bool = False,
) -> str:
    copy = _copy()
    by_problem = copy["by_problem"]
    if check_kind == "citation_integrity" and problem_kind == "possible_metadata_mismatch":
        entry = by_problem["possible_metadata_mismatch"]
        return entry["with_comparison" if has_citation_comparison else "without_comparison"]
    if check_kind == "internal_agreement":
        if problem_kind == "agreement_unmatched_intent":
            return by_problem["agreement_unmatched_intent"]["any"]
        return copy["agreement_default"]
    if problem_kind in by_problem and problem_kind != "possible_metadata_mismatch":
        return by_problem[problem_kind]["any"]
    family = copy["families"].get(check_kind)
    if family is None:
        return copy["unknown_family"]["check"]
    if has_pair:
        return family["check"]
    return family.get("check_without_comparison", family["check"])
