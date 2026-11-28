"""The explanation of an automatic level, as the instructor report shows it
(V-102). Written by `app.checks.explanation` after grading.

The stored suggestion explains the level the AI proposed. When the recorded
grade is a different level, or the row is still waiting for review, the label
says so, so nobody reads the advice as the reason for a grade it does not
explain. Labels are wording data in data/ai_suggestion_copy.json.
"""

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.checks.levels import normalize_verdict, verdict_for_score
from app.models.enums import ResultOutcome
from app.models.run import CheckResult
from app.report.schemas import AiSuggestionOut


@lru_cache
def _copy() -> dict[str, str]:
    return json.loads(
        (Path(__file__).parent / "data" / "ai_suggestion_copy.json").read_text("utf-8")
    )


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value.strip() else None


def _final_level(result: CheckResult, detail: dict[str, Any]) -> str | None:
    """The grade the row now records, named the way `for_level` is: the
    level name for a levelled criterion, "pass"/"partial"/"fail" otherwise.
    None while the row is undecided (escalated, withheld, unavailable).

    Whoever decided it does not matter here: an instructor who accepts the
    AI's level, or marks the same level, leaves the suggestion explaining
    the recorded grade."""
    if result.outcome not in (ResultOutcome.passed, ResultOutcome.failed):
        return None
    level = detail.get("level")
    if isinstance(level, dict):
        return _text(level.get("name"))
    if result.outcome == ResultOutcome.failed:
        return "fail"
    return verdict_for_score(float(result.score) if result.score is not None else None)


SKIPPED_REASONS = frozenset({"quota", "failed"})


def skipped_message(code: str | None) -> str | None:
    """The sentence that says why explanations are missing, or None."""
    return _copy().get(f"skipped_{code}") if code in SKIPPED_REASONS else None


def project_skipped_reason(detail: dict[str, Any]) -> str | None:
    """Why a row has no explanation: "quota" (skipped to save calls) or
    "failed" (the explanation could not be produced); None otherwise,
    including rows that were never eligible."""
    if isinstance(detail.get("ai_suggestion"), dict):
        return None
    reason = detail.get("ai_suggestion_skipped")
    return reason if reason in SKIPPED_REASONS else None


def project_ai_suggestion(result: CheckResult, detail: dict[str, Any]) -> AiSuggestionOut | None:
    """None when nothing usable was stored (rows graded before V-102, rows
    the explanation step skipped or did not cover, and rows whose explanation
    was dropped by the cleaning rules)."""
    stored = detail.get("ai_suggestion")
    if not isinstance(stored, dict):
        return None
    for_level = _text(stored.get("for_level"))
    actions = stored.get("raise_actions")
    actions = [a for a in actions if _text(a)] if isinstance(actions, list) else []
    rationale = _text(stored.get("level_rationale"))
    gap = _text(stored.get("next_level_gap"))
    if for_level is None or not (rationale or gap or actions):
        return None
    final = _final_level(result, detail)
    proposed_only = final is None or normalize_verdict(final) != normalize_verdict(for_level)
    copy = _copy()
    return AiSuggestionOut(
        level_rationale=rationale,
        next_level_gap=gap,
        raise_actions=actions,
        for_level=for_level,
        label=copy["label_proposed_only" if proposed_only else "label"],
        proposed_only=proposed_only,
    )
