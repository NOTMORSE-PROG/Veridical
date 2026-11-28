"""The grading call's suggestion for the student (V-102): why the manuscript
sits at the level it was given, what the next level asks for, and a few
concrete changes that would close the gap.

The suggestion is advice shown to the instructor, never evidence and never
part of the grade. Three rules follow from that:

* It must not fail a verdict. A bad suggestion is dropped, never retried,
  because a retry is a real model call and quota is scarce. So every check
  here returns a smaller suggestion (or none) instead of raising.
* It must not look like evidence. Only `evidence_quotes` are checked against
  the manuscript, so a field that quotes or copies the manuscript is dropped
  rather than shown as though it had been verified.
* It must not state a judgment as a number (scores, percentages), which the
  report never does (bands only).

Fields are dropped whole, never cut: a sentence with words removed can say
something the model did not. The patterns live in
`app/report/data/ai_suggestion_filters.json`, beside the label wording.
"""

import json
import re
import unicodedata
from collections.abc import Iterable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.checks.injection import detect_injection_signal
from app.checks.levels import is_levelled, match_level, max_points
from app.config import get_settings

_DEFAULT_FILTERS = (
    Path(__file__).resolve().parents[1] / "report" / "data" / "ai_suggestion_filters.json"
)
_WHITESPACE = re.compile(r"\s+")
_WORD = re.compile(r"\w+")


@dataclass(frozen=True)
class _Filters:
    quote_spans: tuple[re.Pattern[str], ...]
    drop_patterns: tuple[re.Pattern[str], ...]
    counts: tuple[re.Pattern[str], ...] = ()
    absences: tuple[re.Pattern[str], ...] = ()
    checkable: tuple[re.Pattern[str], ...] = ()


@lru_cache
def _load_filters(path: Path) -> _Filters:
    raw = json.loads(path.read_text(encoding="utf-8"))
    # A delimiter only opens and closes a quotation at a word boundary, so the
    # apostrophe in "the study's results" never reads as a straight quote.
    spans = tuple(
        re.compile(rf"(?<!\w){re.escape(open_)}([^{re.escape(close)}]+){re.escape(close)}(?!\w)")
        for open_, close in raw.get("quote_delimiters") or []
    )
    drops = tuple(
        re.compile(entry["regex"], re.IGNORECASE) for entry in raw.get("drop_patterns") or []
    )
    assertions = raw.get("assertion_patterns") or {}

    def compiled(*kinds: str) -> tuple[re.Pattern[str], ...]:
        return tuple(
            re.compile(regex, re.IGNORECASE)
            for kind in kinds
            for regex in assertions.get(kind) or []
        )

    return _Filters(
        spans,
        drops,
        compiled("count"),
        compiled("absence"),
        compiled("about_quotes", "about_levels"),
    )


def _filters() -> _Filters:
    return _load_filters(get_settings().semantic_suggestion_filters_file or _DEFAULT_FILTERS)


def _words(text: str) -> list[str]:
    """Word tokens folded the way PDF text and a model's transcription of
    it can both be compared (ligatures, case), punctuation ignored."""
    return _WORD.findall(unicodedata.normalize("NFKC", text).casefold())


@dataclass(frozen=True)
class SuggestionSource:
    """The batch's manuscript text, as word runs per contiguous scope, for
    telling copied or quoted manuscript text in a suggestion. Runs never
    join two scopes, the same rule quotation checking follows."""

    scopes: tuple[str, ...]
    shingles: frozenset[tuple[str, ...]]
    run_words: int

    @classmethod
    def from_texts(cls, texts: Iterable[str], run_words: int) -> "SuggestionSource":
        scopes: list[str] = []
        shingles: set[tuple[str, ...]] = set()
        for text in texts:
            words = _words(text)
            scopes.append(f" {' '.join(words)} ")
            shingles.update(
                tuple(words[i : i + run_words]) for i in range(len(words) - run_words + 1)
            )
        return cls(tuple(scopes), frozenset(shingles), run_words)

    def contains(self, phrase: str) -> bool:
        words = _words(phrase)
        needle = f" {' '.join(words)} "
        return bool(words) and any(needle in scope for scope in self.scopes)

    def copies(self, text: str) -> bool:
        words = _words(text)
        n = self.run_words
        return any(tuple(words[i : i + n]) in self.shingles for i in range(len(words) - n + 1))


def clean_text(value: Any, max_chars: int) -> str | None:
    """One sentence-level field: plain text within bounds, or None. Checks
    that need no manuscript (length, block-quote markers, scores,
    percentages, dashes) run here, at parse time."""
    if not isinstance(value, str):
        return None
    if any(pattern.search(value) for pattern in _filters().drop_patterns):
        return None
    text = _WHITESPACE.sub(" ", value).strip()
    if not text or len(text) > max_chars:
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


_SENTENCE_END = re.compile(r"(?<=[.!?])\s+")


def drop_assertions(text: str | None, *, counts: bool = True) -> tuple[str | None, int]:
    """`text` without the sentences that state a count or that something is
    absent, and how many were dropped. The explanation sees only the quotes,
    so it cannot know how many references a paper has or that a section is
    missing. A sentence about what the quotes show or do not show, or about
    what a level's descriptor asks for, is kept: the reader can check it
    against the quotes and descriptors beside it. Whole sentences go, never
    words inside one.

    `counts=False` is for the suggested changes, which are instructions: "add
    several sources" states no count of the manuscript, while "correct the
    missing articles" still asserts something the quotes may not show."""
    if not text:
        return text, 0
    filters = _filters()
    patterns = (filters.counts if counts else ()) + filters.absences
    kept, dropped = [], 0
    for sentence in _SENTENCE_END.split(text):
        claims = any(pattern.search(sentence) for pattern in patterns)
        if claims and not any(pattern.search(sentence) for pattern in filters.checkable):
            dropped += 1
        else:
            kept.append(sentence)
    return (" ".join(kept) or None), dropped


def looks_injected(*texts: str | None, actions: list[str] | None = None) -> bool:
    """The same grader-directed wording check the manuscript gets: a
    suggestion that talks to a grader is not advice for a student."""
    joined = "\n".join([t for t in texts if t] + list(actions or []))
    return bool(joined) and detect_injection_signal(joined).suspected


def _quotes_manuscript(text: str, source: SuggestionSource) -> bool:
    """A quoted span reads as a quotation of the manuscript unless it is
    very short, or is a short phrase the manuscript does not contain (a
    rubric section title such as a quoted "Scope and Limitations")."""
    settings = get_settings()
    for pattern in _filters().quote_spans:
        for match in pattern.finditer(text):
            span = match.group(1).strip()
            if len(span) < settings.semantic_suggestion_quote_min_chars:
                continue
            short = len(_words(span)) <= settings.semantic_suggestion_quoted_name_max_words
            if short and not source.contains(span):
                continue
            return True
    return False


def _shown(text: str | None, source: SuggestionSource) -> str | None:
    if text is None or _quotes_manuscript(text, source) or source.copies(text):
        return None
    return text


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
    source: SuggestionSource,
) -> dict[str, Any] | None:
    """What `check_result.detail["ai_suggestion"]` stores for one decided
    verdict, or None. `for_level` names the level the suggestion explains:
    the AI's own verdict, which may later differ from the final grade.

    A verdict outside the criterion's scale gets no suggestion: it would
    explain a level the rubric does not have. At the top level the gap and
    the actions are cleared whatever the model wrote. A field or action that
    quotes or copies the text the model was given (`source`) is dropped, and
    so is any sentence stating a count or an absence (`drop_assertions`);
    `n_sentences_dropped` records how many such sentences went."""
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
    rationale, dropped_rationale = drop_assertions(
        _shown(suggestion.get("level_rationale"), source)
    )
    gap, dropped_gap = drop_assertions(_shown(suggestion.get("next_level_gap"), source))
    actions, dropped_actions = [], 0
    for action in suggestion.get("raise_actions") or []:
        kept, dropped = drop_assertions(_shown(action, source), counts=False)
        dropped_actions += dropped
        if kept is not None and not dropped:
            actions.append(kept)
    if is_top_level(criterion, verdict):
        gap, actions = None, []
    if not rationale and not gap and not actions:
        return None
    return {
        "level_rationale": rationale,
        "next_level_gap": gap,
        "raise_actions": actions,
        "for_level": for_level,
        "n_sentences_dropped": dropped_rationale + dropped_gap + dropped_actions,
    }
