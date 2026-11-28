"""Request and response shapes for Student Outcome sets (V-101).

Outcome text is checked in `app/so/validate.py`, not here, so a typed-in
list and an imported file are refused with the same per-row error list
instead of two different error formats.
"""

from datetime import datetime

from pydantic import BaseModel, Field

from app.db import DbInt, DbText


class OutcomeIn(BaseModel):
    """One outcome as sent. On a replace, `id` keeps an existing outcome (and
    its criterion tags) even when its code changes; without `id`, an outcome
    whose code is unchanged keeps its id too."""

    id: DbInt | None = None
    code: DbText
    title: DbText
    description: DbText | None = None


class SoSetCreate(BaseModel):
    title: DbText
    program_id: DbInt | None = None
    outcomes: list[OutcomeIn] = Field(default_factory=list)


class SoSetUpdate(BaseModel):
    """Each field changes only when sent; `program_id: null` clears it."""

    title: DbText | None = None
    program_id: DbInt | None = None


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
    program_id: int | None
    program: str | None
    created_at: datetime
    updated_at: datetime
    outcomes: list[OutcomeOut]


class SoSetSummaryOut(BaseModel):
    id: int
    title: str
    program_id: int | None
    program: str | None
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
