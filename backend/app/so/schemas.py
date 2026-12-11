"""Request and response shapes for Student Outcome sets (V-101).

Outcome text is checked in `app/so/validate.py`, not here, so a typed-in
list and an imported file are refused with the same per-row error list
instead of two different error formats.
"""

from datetime import datetime

from pydantic import BaseModel, Field, field_validator, model_validator

from app.db import DbInt, DbText


def bounded_tag_ids(value: list[int]) -> list[int]:
    """Repeated ids kept once; at most `so_criterion_max_tags` per criterion."""
    from app.config import get_settings

    unique = list(dict.fromkeys(value))
    limit = get_settings().so_criterion_max_tags
    if len(unique) > limit:
        raise ValueError(f"a criterion can count toward at most {limit} outcomes")
    return unique


class OutcomeIn(BaseModel):
    """One outcome as sent. On a replace, `id` keeps an existing outcome (and
    its criterion tags) even when its code changes; without `id`, an outcome
    whose code is unchanged keeps its id too."""

    id: DbInt | None = None
    code: DbText
    title: DbText
    description: DbText | None = None


def _programs_from_either(
    program_ids: list[int] | None, program_id: int | None, program_id_sent: bool
) -> list[int] | None:
    """`program_ids` wins; the deprecated single `program_id` (null = every
    program) is read only when `program_ids` is not sent."""
    if program_ids is not None or not program_id_sent:
        return program_ids
    return [] if program_id is None else [program_id]


class SoSetCreate(BaseModel):
    """`program_ids` lists the programs the set is for (empty = every program).
    The single `program_id` is deprecated and read only without `program_ids`."""

    title: DbText
    program_ids: list[DbInt] = Field(default_factory=list)
    program_id: DbInt | None = None
    outcomes: list[OutcomeIn] = Field(default_factory=list)

    @model_validator(mode="after")
    def _fold_single_program(self) -> "SoSetCreate":
        if not self.program_ids:
            self.program_ids = (
                _programs_from_either(None, self.program_id, "program_id" in self.model_fields_set)
                or []
            )
        return self


class SoSetUpdate(BaseModel):
    """Each field changes only when sent; `program_ids: []` makes the set
    for every program. The single `program_id` is deprecated."""

    title: DbText | None = None
    program_ids: list[DbInt] | None = None
    program_id: DbInt | None = None

    @model_validator(mode="after")
    def _fold_single_program(self) -> "SoSetUpdate":
        self.program_ids = _programs_from_either(
            self.program_ids, self.program_id, "program_id" in self.model_fields_set
        )
        return self


class OutcomesReplace(BaseModel):
    outcomes: list[OutcomeIn]


class OutcomeOut(BaseModel):
    id: int
    code: str
    title: str
    description: str | None
    position: int
    # How many criteria, across all of this instructor's formats, carry it.
    tagged_criteria_count: int = 0


class SoSetOut(BaseModel):
    id: int
    title: str
    # Deprecated: the first of `program_ids` / `programs`, or None.
    program_id: int | None
    program: str | None
    # The programs the set is for; empty = every program.
    program_ids: list[int] = []
    programs: list[str] = []
    created_at: datetime
    updated_at: datetime
    outcomes: list[OutcomeOut]


class SoSetSummaryOut(BaseModel):
    id: int
    title: str
    # Deprecated: the first of `program_ids` / `programs`, or None.
    program_id: int | None
    program: str | None
    # The programs the set is for; empty = every program.
    program_ids: list[int] = []
    programs: list[str] = []
    created_at: datetime
    updated_at: datetime
    outcome_count: int
    tagged_criteria_count: int


class PaginatedSoSets(BaseModel):
    items: list[SoSetSummaryOut]
    total: int
    page: int
    page_size: int


class OutcomesReplaceOut(BaseModel):
    so_set: SoSetOut
    removed_outcome_ids: list[int]
    # Criterion tags removed with those outcomes (0 unless sent with force).
    removed_tag_count: int


class SoSetDeleteOut(BaseModel):
    deleted_so_set_id: int
    removed_tag_count: int


class CriterionOutcomeOut(BaseModel):
    """A criterion's tag, as returned on a format's criteria."""

    id: int
    code: str
    title: str
    so_set_id: int


class OutcomeTagsRefreshIn(BaseModel):
    # Required once the check's final decision is recorded.
    confirm_after_decision: bool = False


class OutcomeTagsRefreshOut(BaseModel):
    check_run_id: int
    rows_before: int
    rows_after: int
    refreshed_at: datetime
    # True when the check's final decision was already recorded.
    after_decision: bool


class CriterionTagsIn(BaseModel):
    criterion_id: DbInt
    # The full list for this criterion; an empty list removes its tags.
    so_outcome_ids: list[DbInt]

    @field_validator("so_outcome_ids")
    @classmethod
    def _bounded(cls, value: list[int]) -> list[int]:
        return bounded_tag_ids(value)


class OutcomeTagsUpdate(BaseModel):
    """PUT /rubrics/{id}/outcome-tags: tags only, on any version of a format,
    including one a check already used. Criteria not listed keep their tags.
    Finished checks keep their own copy, so only new checks see the change."""

    criteria: list[CriterionTagsIn] = Field(min_length=1)


class TagNotCarriedOut(BaseModel):
    """A criterion of the version before whose tags were not copied to the
    new version. `reason`: "no_match" (no criterion with the same text),
    "ambiguous" (the same text appears more than once in either version),
    "outcome_not_allowed" (some of its outcomes are no longer the
    instructor's or belong to another program; the others were copied)."""

    criterion_id: int
    text: str
    reason: str


class TagCarryReportOut(BaseModel):
    from_rubric_id: int
    from_version: int
    carried_count: int
    not_carried_count: int
    not_carried: list[TagNotCarriedOut]
