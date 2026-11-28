"""What a stored grading result proposes for a score sheet row (V-103).

Reads `check_result.detail` only; no model is called. A row gets a proposal
only when the system itself decided a level for a paper criterion. When the
instructor has since set the level, the system's own earlier level (kept in
`original_result`) is still the proposal: the panel grades beside the
system, and the instructor's level is shown to the instructor only.
"""

from copy import deepcopy
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from app.models.enums import ResultOutcome
from app.report.schemas import RubricLevelOut

# Only these outcomes carry a level the system decided. An escalated result
# was left for a person; not_applicable and the failure states decided nothing.
_DECIDED = {ResultOutcome.passed.value, ResultOutcome.failed.value}
# The stored result key another part of the product may fill with an
# explanation of the suggested level; copied as it is when present.
_SUGGESTION_KEY = "ai_suggestion"


@dataclass(frozen=True)
class Proposal:
    level_name: str
    points: Decimal
    snapshot: dict[str, Any]


def level_by_name(scale: list[RubricLevelOut], name: str | None) -> RubricLevelOut | None:
    if name is None:
        return None
    return next((level for level in scale if level.name == name), None)


def _evidence(detail: dict[str, Any]) -> list[dict[str, str]]:
    items = detail.get("evidence")
    if not isinstance(items, list):
        return []
    return [
        {"quote": item["quote"], "anchor": item["anchor"]}
        for item in items
        if isinstance(item, dict)
        and isinstance(item.get("quote"), str)
        and isinstance(item.get("anchor"), str)
    ]


def ai_proposal(
    detail: dict[str, Any] | None, outcome: str | None, scale: list[RubricLevelOut]
) -> Proposal | None:
    """The system's own decided level for this criterion, or None when it
    decided none. A stored level that is not one of the criterion's levels
    today is not proposed: the panelist could not pick it."""
    detail = detail if isinstance(detail, dict) else {}
    if detail.get("resolution"):
        original = detail.get("original_result")
        if not isinstance(original, dict) or original.get("outcome") not in _DECIDED:
            return None
        stored = original.get("level")
    else:
        if outcome not in _DECIDED:
            return None
        stored = detail.get("level")
    if not isinstance(stored, dict):
        return None
    level = level_by_name(scale, stored.get("name"))
    if level is None:
        return None
    snapshot: dict[str, Any] = {
        "reasoning": detail.get("reasoning") if isinstance(detail.get("reasoning"), str) else None,
        "evidence": _evidence(detail),
        "level": {
            "name": level.name,
            "ordinal": level.level,
            "points": level.points,
            "descriptor": level.descriptor,
        },
    }
    if isinstance(detail.get("grading_reasoning"), str):
        snapshot["grading_reasoning"] = detail["grading_reasoning"]
    if isinstance(detail.get(_SUGGESTION_KEY), dict):
        snapshot[_SUGGESTION_KEY] = deepcopy(detail[_SUGGESTION_KEY])
    return Proposal(level.name, Decimal(str(level.points)), snapshot)


def instructor_level(
    detail: dict[str, Any] | None, scale: list[RubricLevelOut]
) -> RubricLevelOut | None:
    """The level the instructor set for this criterion on the report, if any."""
    detail = detail if isinstance(detail, dict) else {}
    if not detail.get("resolution"):
        return None
    stored = detail.get("level")
    return level_by_name(scale, stored.get("name")) if isinstance(stored, dict) else None
