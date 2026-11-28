"""Semantic grading contracts (F3.3): the LLM's structured-output shape
for one batched grading call.
"""

from typing import Any

from pydantic import BaseModel, Field, ValidationInfo, field_validator, model_validator

from app.checks.suggestion import clean_actions, clean_text, looks_injected
from app.config import get_settings


class GradeVerdict(BaseModel):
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
    value this validator wouldn't have let through in the first place."""

    index: int
    verdict: str = Field(min_length=1)
    reasoning: str = Field(min_length=1)
    evidence_quotes: list[str]
    # V-102 (prompt v7): the suggestion for the student. Optional, so a v6
    # response, an old cached one, or a model that leaves them out still
    # parses. They are cleaned rather than validated: nothing in them can
    # invalidate the verdict, since that would spend a repair call on advice.
    level_rationale: str | None = None
    next_level_gap: str | None = None
    raise_actions: list[str] = Field(default_factory=list)

    @field_validator("evidence_quotes")
    @classmethod
    def _no_blank_quotes(cls, value: list[str], info: ValidationInfo) -> list[str]:
        cleaned = [q.strip() for q in value if q.strip()]
        if not cleaned and info.data.get("verdict") != "uncertain":
            raise ValueError("evidence_quotes must contain at least one non-blank quote")
        return cleaned

    @field_validator("level_rationale", "next_level_gap", mode="before")
    @classmethod
    def _bounded_text(cls, value: Any) -> str | None:
        return clean_text(value, get_settings().semantic_suggestion_text_max_chars)

    @field_validator("raise_actions", mode="before")
    @classmethod
    def _bounded_actions(cls, value: Any) -> list[str]:
        return clean_actions(value)

    @model_validator(mode="after")
    def _no_grader_directed_suggestion(self) -> "GradeVerdict":
        if looks_injected(self.level_rationale, self.next_level_gap, actions=self.raise_actions):
            self.level_rationale = None
            self.next_level_gap = None
            self.raise_actions = []
        return self

    def suggestion(self) -> dict[str, Any] | None:
        """The cleaned suggestion fields, or None when the model gave none."""
        if not (self.level_rationale or self.next_level_gap or self.raise_actions):
            return None
        return {
            "level_rationale": self.level_rationale,
            "next_level_gap": self.next_level_gap,
            "raise_actions": list(self.raise_actions),
        }


class GradeBatchResponse(BaseModel):
    verdicts: list[GradeVerdict] = Field(min_length=1)
