"""What a stored grading result proposes for a score sheet row (V-103).

Reads `check_result.detail` only; no model is called. A paper criterion gets
a proposal in two strengths:

* "decided": the system itself decided the level. It is pre-filled on the
  sheet and "Accept all suggestions" may confirm it.
* "unsure": the grading passes agreed on a level but the system left the
  criterion for a person (the escalate policy sends every disagreement or
  low agreement there). It is the same level the instructor's "Accept the
  suggested level" offers, shown on the sheet for reference only: never
  pre-filled and never accepted in bulk.

When the instructor has since set the level, the system's own earlier level
(kept in `original_result`, or the verdict it left for review) is still the
proposal: the panel grades beside the system, and the instructor's level is
shown to the instructor only.
"""

from copy import deepcopy
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal

from app.checks.levels import normalize_verdict
from app.models.enums import ResultOutcome
from app.report.schemas import RubricLevelOut

# Only these outcomes carry a level the system decided. An escalated result
# was left for a person; not_applicable and the failure states decided nothing.
_DECIDED = {ResultOutcome.passed.value, ResultOutcome.failed.value}
# The stored result key another part of the product may fill with an
# explanation of the suggested level; copied as it is when present.
_SUGGESTION_KEY = "ai_suggestion"
# Kept inside the stored snapshot, so rows made before the strength existed
# need no migration: a snapshot without it is a decided proposal.
CONFIDENCE_KEY = "confidence"
# Why an unsure proposal was left for a person, when that changes how much it
# can be leaned on: today only text in the manuscript addressed to a grader.
UNSURE_REASON_KEY = "unsure_reason"
INJECTION_SUSPECTED = "injection_suspected"
DECIDED = "decided"
UNSURE = "unsure"

Confidence = Literal["decided", "unsure"]


@dataclass(frozen=True)
class Proposal:
    level_name: str
    points: Decimal
    snapshot: dict[str, Any]
    confidence: Confidence = DECIDED

    @property
    def decided(self) -> bool:
        return self.confidence == DECIDED


def snapshot_confidence(level_name: str | None, snapshot: Any) -> Confidence | None:
    """The strength of a stored row's proposal, or None when it has none."""
    if level_name is None:
        return None
    if isinstance(snapshot, dict) and snapshot.get(CONFIDENCE_KEY) == UNSURE:
        return UNSURE
    return DECIDED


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


def _verdict_level(detail: dict[str, Any], scale: list[RubricLevelOut]) -> RubricLevelOut | None:
    """The level the grading passes agreed on for a criterion left for
    review, matched the way the instructor's accept action matches it
    (spacing ignored, nothing else). None when there is no usable verdict:
    no majority, a verdict outside the scale, or a grade the quote check
    withheld (its verdict is moved aside). A verdict from a batch where text
    addressed to the grader was found is still the instructor's suggestion,
    so it is shown too, with that reason beside it (`UNSURE_REASON_KEY`)."""
    verdict = detail.get("verdict")
    if (
        not isinstance(verdict, str)
        or detail.get("verdict_unrecognized")
        or detail.get("support_withheld")
    ):
        return None
    target = normalize_verdict(verdict)
    matches = [level for level in scale if normalize_verdict(level.name) == target]
    return matches[0] if len(matches) == 1 else None


def ai_proposal(
    detail: dict[str, Any] | None, outcome: str | None, scale: list[RubricLevelOut]
) -> Proposal | None:
    """The system's own level for this criterion, decided or left for
    review, or None when it proposed none. A stored level that is not one of
    the criterion's levels today is not proposed: the panelist could not
    pick it."""
    detail = detail if isinstance(detail, dict) else {}
    original_outcome = outcome
    if detail.get("resolution"):
        original = detail.get("original_result")
        if not isinstance(original, dict):
            return None
        original_outcome = original.get("outcome")
        stored = original.get("level")
    else:
        stored = detail.get("level")
    if original_outcome in _DECIDED:
        level = level_by_name(scale, stored.get("name")) if isinstance(stored, dict) else None
        confidence: Confidence = DECIDED
    elif original_outcome == ResultOutcome.escalated.value:
        level = _verdict_level(detail, scale)
        confidence = UNSURE
    else:
        return None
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
    if confidence == UNSURE:
        snapshot[CONFIDENCE_KEY] = UNSURE
        if detail.get("injection_suspected"):
            snapshot[UNSURE_REASON_KEY] = INJECTION_SUSPECTED
    return Proposal(level.name, Decimal(str(level.points)), snapshot, confidence)


def instructor_level(
    detail: dict[str, Any] | None, scale: list[RubricLevelOut]
) -> RubricLevelOut | None:
    """The level the instructor set for this criterion on the report, if any."""
    detail = detail if isinstance(detail, dict) else {}
    if not detail.get("resolution"):
        return None
    stored = detail.get("level")
    return level_by_name(scale, stored.get("name")) if isinstance(stored, dict) else None
