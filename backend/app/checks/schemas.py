"""Semantic grading contracts (F3.3): the LLM's structured-output shape
for one batched grading call, and for the separate explanation of each
automatic level (V-102).
"""

from typing import Any

from pydantic import BaseModel, Field, ValidationInfo, field_validator, model_validator

from app.checks.suggestion import clean_actions, clean_text, looks_injected
from app.config import get_settings


class SuggestionFields(BaseModel):
    """Why a level was given and what would raise it (V-102). Optional and
    cleaned rather than validated: nothing in them may make the item they ride
    on invalid, since that would spend a repair call on advice."""

    level_rationale: str | None = None
    next_level_gap: str | None = None
    raise_actions: list[str] = Field(default_factory=list)

    @field_validator("level_rationale", "next_level_gap", mode="before")
    @classmethod
    def _bounded_text(cls, value: Any) -> str | None:
        return clean_text(value, get_settings().semantic_suggestion_text_max_chars)

    @field_validator("raise_actions", mode="before")
    @classmethod
    def _bounded_actions(cls, value: Any) -> list[str]:
        return clean_actions(value)

    @model_validator(mode="after")
    def _no_grader_directed_suggestion(self) -> "SuggestionFields":
        if looks_injected(self.level_rationale, self.next_level_gap, actions=self.raise_actions):
            self.level_rationale = None
            self.next_level_gap = None
            self.raise_actions = []
        return self

    def suggestion(self) -> dict[str, Any] | None:
        """The cleaned fields, or None when none is usable."""
        if not (self.level_rationale or self.next_level_gap or self.raise_actions):
            return None
        return {
            "level_rationale": self.level_rationale,
            "next_level_gap": self.next_level_gap,
            "raise_actions": list(self.raise_actions),
        }


class GradeVerdict(SuggestionFields):
    """One criterion's verdict within a batch response. `index` ties it
    back to the criterion at that position in the request's own
    "--- CRITERIA ---" listing (stable within one call; never a DB id, so
    the model never has to echo one back correctly).

    V-069: `verdict` was `Literal["pass", "partial", "fail"]` until this
    ticket — relaxed to a plain string so a levelled criterion's own level
    NAME (e.g. "Proficient") validates too. This schema has no way to know
    which criterion index it belongs to, so it can't validate the string
    against that criterion's own scale here; `app.checks.levels.
    outcome_and_score` does that per-criterion check downstream and
    escalates an unrecognized string rather than guessing (charter rule 1)
    — a strictly safer fallback than the old Literal's `KeyError` on any
    value this validator wouldn't have let through in the first place.

    The suggestion fields come from `SuggestionFields` only so a cached
    answer to the short-lived grading prompt v7, which asked for them, still
    parses. The grading prompt (v6) does not ask for them and the grading
    pipeline does not read them; the explanation step does (V-102)."""

    index: int
    verdict: str = Field(min_length=1)
    reasoning: str = Field(min_length=1)
    evidence_quotes: list[str]

    @field_validator("evidence_quotes")
    @classmethod
    def _no_blank_quotes(cls, value: list[str], info: ValidationInfo) -> list[str]:
        cleaned = [q.strip() for q in value if q.strip()]
        if not cleaned and info.data.get("verdict") != "uncertain":
            raise ValueError("evidence_quotes must contain at least one non-blank quote")
        return cleaned


class LevelExplanationEntry(SuggestionFields):
    """One criterion's explanation in a `level_explanation` answer. `index` is
    the item's position in the request's task list."""

    index: int


class GradeBatchResponse(BaseModel):
    verdicts: list[GradeVerdict] = Field(min_length=1)
