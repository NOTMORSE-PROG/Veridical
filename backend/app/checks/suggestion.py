"""The grading call's suggestion for the student (V-102): why the manuscript
sits at the level it was given, what the next level asks for, and a few
concrete changes that would close the gap.

The suggestion is advice shown to the instructor, never evidence and never
part of the grade. Two rules follow from that:

* It must not fail a verdict. A bad suggestion is dropped, never retried,
  because a retry is a real model call and quota is scarce. So every check
  here returns a smaller suggestion (or none) instead of raising.
* It must not look like evidence. Only `evidence_quotes` are checked against
  the manuscript, so a suggestion that quotes the manuscript is dropped
  rather than shown as though it had been verified.
"""

import re
from typing import Any

from app.checks.injection import detect_injection_signal
from app.checks.levels import is_levelled, match_level, max_points
from app.config import get_settings

# Straight and curly double quotes, guillemets, and curly single quotes. A
# straight single quote is left out: it is also the apostrophe.
_QUOTED_SPAN = (
    r'"([^"]{{{n},}})"',
    r"“([^”]{{{n},}})”",
    r"«([^»]{{{n},}})»",
    r"‘([^’]{{{n},}})’",
)
_WHITESPACE = re.compile(r"\s+")


def _quotes_manuscript(text: str, min_chars: int) -> bool:
    return any(re.search(pattern.format(n=min_chars), text) for pattern in _QUOTED_SPAN)


def clean_text(value: Any, max_chars: int) -> str | None:
    """One sentence-level field: plain text within bounds, or None. Overlong
    text is dropped rather than cut, since a cut sentence can say something
    the model did not."""
    if not isinstance(value, str):
        return None
    text = _WHITESPACE.sub(" ", value).strip()
    if not text or len(text) > max_chars:
        return None
    if _quotes_manuscript(text, get_settings().semantic_suggestion_quote_min_chars):
        return None
    return text


def clean_actions(value: Any) -> list[str]:
    """At most the configured number of short actions, in the model's order.
    A single string is read as one action; anything unusable is skipped."""
    settings = get_settings()
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    kept: list[str] = []
    for item in value:
        if len(kept) >= settings.semantic_suggestion_max_raise_actions:
            break
        text = clean_text(item, settings.semantic_suggestion_action_max_chars)
        if text is not None and text not in kept:
            kept.append(text)
    return kept


def looks_injected(*texts: str | None, actions: list[str] | None = None) -> bool:
    """The same grader-directed wording check the manuscript gets: a
    suggestion that talks to a grader is not advice for a student."""
    joined = "\n".join([t for t in texts if t] + list(actions or []))
    return bool(joined) and detect_injection_signal(joined).suspected


def is_top_level(criterion: Any, verdict: str) -> bool:
    """The highest rung of the criterion's own scale, or "pass" for a
    criterion without levels. Nothing raises a grade that is already there."""
    if is_levelled(criterion):
        match = match_level(criterion, verdict)
        return match is not None and match.points == max_points(criterion)
    return verdict == "pass"


def stored_suggestion(
    criterion: Any,
    verdict: str | None,
    suggestion: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """What `check_result.detail["ai_suggestion"]` stores for one decided
    verdict, or None. `for_level` names the level the suggestion explains:
    the AI's own verdict, which may later differ from the final grade.

    A verdict outside the criterion's scale gets no suggestion: it would
    explain a level the rubric does not have. At the top level the gap and
    the actions are cleared whatever the model wrote."""
    if not suggestion or not verdict:
        return None
    if is_levelled(criterion):
        match = match_level(criterion, verdict)
        if match is None:
            return None
        for_level = match.name
    elif verdict in ("pass", "partial", "fail"):
        for_level = verdict
    else:
        return None
    rationale = suggestion.get("level_rationale")
    gap = suggestion.get("next_level_gap")
    actions = list(suggestion.get("raise_actions") or [])
    if is_top_level(criterion, verdict):
        gap, actions = None, []
    if not rationale and not gap and not actions:
        return None
    return {
        "level_rationale": rationale,
        "next_level_gap": gap,
        "raise_actions": actions,
        "for_level": for_level,
    }
