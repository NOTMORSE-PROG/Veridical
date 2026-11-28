"""The grading call's suggestion for the student, as the instructor report
shows it (V-102).

The stored suggestion explains the level the AI proposed. When that level is
not the final grade (an instructor decided it, or the row is still waiting for
review) the label says so, so nobody reads the advice as the reason for a
grade the AI did not give. Labels are wording data in
data/ai_suggestion_copy.json.
"""

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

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


def project_ai_suggestion(result: CheckResult, detail: dict[str, Any]) -> AiSuggestionOut | None:
    """None when nothing usable was stored (every row graded before prompt
    v7, and every row whose suggestion was dropped)."""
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
    proposed_only = bool(detail.get("resolution")) or result.outcome not in (
        ResultOutcome.passed,
        ResultOutcome.failed,
    )
    copy = _copy()
    return AiSuggestionOut(
        level_rationale=rationale,
        next_level_gap=gap,
        raise_actions=actions,
        for_level=for_level,
        label=copy["label_proposed_only" if proposed_only else "label"],
        proposed_only=proposed_only,
    )
