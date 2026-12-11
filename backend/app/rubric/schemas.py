"""Rubric decomposition contracts (F2.1): the LLM's structured-output
shape, and the persisted-criteria shape the API returns.
"""

import math
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.db import DbInt, DbText
from app.so.schemas import CriterionOutcomeOut, TagCarryReportOut, bounded_tag_ids


class LevelSource(BaseModel):
    """Where a level descriptor was found in the uploaded format (BUG-566).
    "exact": the whole text of the table cell named here (stored as that
    cell's text), or, with no table coordinates, one passage of the text
    outside tables. "unmatched": not traced to the document; the rubric
    carries a parse issue saying why. `table`/`row`/`col` are 1-based, as the decomposer saw
    them (empty columns dropped); `page` is the PDF page, None for DOCX."""

    match: Literal["exact", "unmatched"]
    page: DbInt | None = Field(default=None, ge=1)
    table: DbInt | None = Field(default=None, ge=1)
    row: DbInt | None = Field(default=None, ge=1)
    col: DbInt | None = Field(default=None, ge=1)
    cell_text: DbText | None = None
    # The row's own label cell(s) and the heading over this level's column,
    # so the instructor can find the cell in the original.
    row_label: DbText | None = None
    column_heading: DbText | None = None


class ParsedLevel(BaseModel):
    """One rung of a graded performance scale (V-069 AC1) — structured,
    never squashed into `evidence_needed` prose. `level` is the scale's own
    ordinal (1-based, ascending); `points` is whatever numeric value the
    source document assigns that rung (not assumed to equal `level` — a
    source could weight its top rung higher than its ordinal position)."""

    level: DbInt = Field(ge=1)
    name: DbText = Field(min_length=1)
    descriptor: DbText = Field(min_length=1)
    points: float = Field(ge=0)
    # Set by the source check, never taken from the model's answer (the
    # decomposition overwrites whatever a response puts here). None on
    # levels stored before BUG-566, and then left out of the payload entirely.
    source: LevelSource | None = Field(default=None, exclude_if=lambda value: value is None)

    @field_validator("name", "descriptor")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("must not be blank")
        return stripped


class CriterionLevel(ParsedLevel):
    """A level as stored and edited on the criteria screen (V-108). `origin`
    is "instructor" for a scale the instructor wrote, extended or reordered
    by hand: that scale is theirs, so it is not traced to the uploaded
    document and raises no source issue. A parsed level has no origin and is
    traced again on every save. Never part of the decomposer's answer."""

    origin: Literal["instructor"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


def hand_scale_problem(levels: list[CriterionLevel]) -> str | None:
    """Why a saved scale cannot be stored, or None. The parser's rules apply
    to every scale; a scale the instructor wrote is also bounded and needs
    distinct level names, because nothing else tells the people grading with
    it one level from another."""
    from app.config import get_settings

    if len(levels) < 2:
        return "A scale needs at least two levels. Remove the last level to have no scale."
    ordinals = [level.level for level in levels]
    if ordinals != sorted(ordinals) or len(set(ordinals)) != len(ordinals):
        return "Levels must be numbered in order, each number once."
    if any(not math.isfinite(level.points) for level in levels):
        return "Each level needs its points as a number."
    if all(level.points <= 0 for level in levels):
        return "At least one level must be worth more than 0 points."
    if not any(level.origin == "instructor" for level in levels):
        return None
    settings = get_settings()
    if len(levels) > settings.rubric_level_max_count:
        return f"A criterion can have at most {settings.rubric_level_max_count} levels."
    if any(level.points > settings.rubric_level_max_points for level in levels):
        return f"Points can be at most {settings.rubric_level_max_points:g} for one level."
    names = [level.name.casefold() for level in levels]
    if len(set(names)) != len(names):
        return "Each level needs its own name."
    if any(len(level.name) > settings.rubric_level_name_max_chars for level in levels):
        return f"A level name can be at most {settings.rubric_level_name_max_chars} characters."
    if any(len(level.descriptor) > settings.rubric_level_descriptor_max_chars for level in levels):
        return (
            "A level description can be at most "
            f"{settings.rubric_level_descriptor_max_chars} characters."
        )
    return None


class ParsedCriterion(BaseModel):
    """Exactly what the decomposition prompt is asked to return per
    criterion — validated before anything touches the database."""

    text: str = Field(min_length=1)
    type: Literal["structural", "semantic", "not_assessable"]
    evidence_needed: str | None = None
    weight: float = Field(gt=0)
    # V-069 AC1/AC3: present only for a criterion the source document
    # itself describes as a graded scale (>=2 named levels) — absent for
    # an ordinary pass/fail requirement, never invented (the prompt is
    # explicit: don't force a scale onto a format that doesn't have one).
    levels: list[ParsedLevel] | None = None

    @field_validator("text")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("criterion text must not be blank")
        return stripped

    @field_validator("levels")
    @classmethod
    def _levels_are_a_real_scale(cls, value: list[ParsedLevel] | None) -> list[ParsedLevel] | None:
        if value is None:
            return None
        if len(value) < 2:
            raise ValueError("levels must describe at least 2 rungs, or be omitted entirely")
        ordinals = [lvl.level for lvl in value]
        if ordinals != sorted(ordinals) or len(set(ordinals)) != len(ordinals):
            raise ValueError("levels must have distinct, ascending `level` ordinals")
        # backend review finding (live-reproduced): an all-zero-points
        # scale makes `max_points` 0, which crashed the resolve endpoint's
        # points/max_points arithmetic with a raw `ZeroDivisionError`
        # instead of an honest, catchable error. Caught here at the
        # source, before it can ever reach a stored Criterion.
        if all(lvl.points <= 0 for lvl in value):
            raise ValueError("levels must have at least one rung worth more than 0 points")
        return value


class RubricDecomposition(BaseModel):
    """The full model response for one decomposition call."""

    criteria: list[ParsedCriterion] = Field(min_length=1)


class CriterionOut(BaseModel):
    id: int
    type: Literal["structural", "semantic", "not_assessable"]
    text: str
    evidence: str | None
    weight: float
    position: int
    levels: list[CriterionLevel] | None = None
    # V-099: "presentation" criteria are graded by people at the defense and
    # are never graded automatically.
    scope: Literal["paper", "presentation"] = "paper"
    # V-101: the Student Outcomes this criterion counts toward, in set and
    # outcome order. Empty when it is untagged.
    student_outcomes: list[CriterionOutcomeOut] = Field(default_factory=list)

    model_config = {"from_attributes": True}


class CitationRecencySettingsOut(BaseModel):
    """Effective values, each with where it came from ("format" when this
    format set it, "default" when the configured default applies)."""

    enabled: bool
    policy_version: str | None = None
    window_years: int
    reference_year_basis: Literal["manuscript_year", "check_date"]
    counts_toward_readiness: bool
    setting_sources: dict[str, Literal["format", "default"]]
    # True when the saved setting no longer validates. Checks then report
    # recency as unassessed rather than use the defaults shown here.
    saved_setting_invalid: bool = False


IssueCodeOut = Literal[
    "not_in_source",
    "joins_cells",
    "partial_cell",
    "not_one_row",
    "wrong_row",
    "wrong_column",
    "shared_cell",
    "level_left_out",
    "other",
]
# "compared_whole_format": the instructor compared the criteria with the
# whole original, for an item about the whole format; the other reasons are
# about one level's wording.
AcknowledgementReason = Literal[
    "document_wording", "outside_table", "compared_whole_format", "other"
]


class IssueResolution(BaseModel):
    """How an issue stopped being open. "acknowledged": the instructor kept
    the wording, with a reason; "rechecked": an edit made the level match the
    document; "criterion_removed": the criterion it was about was removed."""

    kind: Literal["acknowledged", "rechecked", "criterion_removed"]
    reason_code: AcknowledgementReason | None = None
    note: str | None = None
    by_instructor_id: int | None = None
    by_name: str | None = None
    at: datetime


class ParseIssueDetail(BaseModel):
    """One parse issue (BUG-566). A level descriptor "not_in_source", that
    "joins_cells" or is only part of one ("partial_cell"); levels not on one
    row, in order ("not_one_row"); levels from a row labelled for another
    criterion, or one level's cell in another row ("wrong_row"); a level under
    another level's column ("wrong_column"); a "shared_cell" between
    criteria; a "level_left_out" of its row; or "other" (whole-draft notes,
    and text that differs between repeated copies), shown as `message`.
    `criterion_id` and `level` are null for whole-draft notes, `level` is
    null for an issue about the whole row, and `criterion_id` can name a
    criterion since removed. `id` is never reused within a rubric."""

    id: int
    code: IssueCodeOut
    criterion_id: int | None = None
    level: int | None = None
    message: str
    status: Literal["open", "resolved", "acknowledged"] = "open"
    resolution: IssueResolution | None = None


class SourceSummary(BaseModel):
    """How the format was read: every page a repeated table appears on (it
    was read once, from the first) and how many values that differ between
    the copies were left out. The values themselves are never sent."""

    copy_pages: list[int]
    withheld_count: int


class IssueAcknowledgement(BaseModel):
    """The instructor keeps a flagged wording as it is, saying why. The server
    records who and when."""

    issue_id: DbInt
    reason_code: AcknowledgementReason
    note: DbText | None = None

    @field_validator("note")
    @classmethod
    def _bounded(cls, value: str | None) -> str | None:
        from app.config import get_settings

        if value is None or not value.strip():
            return None
        limit = get_settings().rubric_acknowledgement_note_max_chars
        if len(value) > limit:
            raise ValueError(f"note must be at most {limit} characters")
        return value.strip()


class RubricPointsSummaryOut(BaseModel):
    panel_max_points: float
    paper_max_points: float
    presentation_max_points: float
    # Pass mark as points of each total (null when the rubric has no scale).
    pass_points_panel: float | None = None
    pass_points_paper: float | None = None
    # One plain sentence saying which total is which.
    note: str | None = None


class RubricOut(BaseModel):
    id: int
    rubric_family_id: uuid.UUID
    version: int
    title: str
    # F2.2 (V-011): "needs_review" means retries were exhausted — the
    # review screen (V-012) shows `parse_issues` as the banner explaining
    # why, over whatever partial criteria list came back.
    parse_status: Literal["parsed", "needs_review"]
    parse_issues: list[str] | None
    # BUG-566: `parse_issues` again, one object per message in the same order,
    # saying which criterion and level each is about. None for rubrics parsed
    # before this field existed.
    parse_issue_details: list[ParseIssueDetail] | None = None
    # None for versions read before BUG-566.
    source_summary: SourceSummary | None = None
    # Echo it as `expected_revision` on the next save.
    revision: int = 0
    # F2.3 (V-012): nothing runs against a rubric until the instructor
    # confirms — this flips true only via PUT /rubrics/{id}/criteria
    # {confirm: true} or POST /rubrics/{id}/activate.
    is_active: bool
    # F2.4 (V-013): false means a NEWER version exists in this rubric's
    # family — the review screen renders read-only for it (history is
    # immutable). A freshly uploaded, not-yet-confirmed rubric is always
    # its own family's only (hence latest) version, so this never blocks
    # the first-time confirm flow (V-012).
    is_latest_version: bool
    # Authoritative edit gate: history and any version referenced by a check
    # are immutable even when another version becomes active.
    can_edit_criteria: bool = False
    # The programs this format is offered for (a family-level setting, kept
    # equal across versions). Empty = every program; never guessed.
    program_ids: list[int] = []
    programs: list[str] = []
    # Deprecated: the first of `programs`, or None. Use `programs`.
    program: str | None
    # V-099: what this rubric grades, and the rating (percent of its own
    # points) a paper must reach on it. `pass_mark` is what this rubric
    # stores (null when it sets none); `effective_pass_mark` is the value
    # reports use, the configured default when none is stored.
    kind: Literal["general", "student_outcome"] = "general"
    pass_mark: float | None = None
    effective_pass_mark: float = 0.0
    # The points this rubric offers, and what each total covers: the panel's
    # score sheets include the presentation criteria, the system's reading of
    # the written paper does not. The pass mark is the same share of either.
    points_summary: "RubricPointsSummaryOut | None" = None
    criteria: list[CriterionOut]
    # V-101: for a re-uploaded version, the earlier criteria whose Student
    # Outcome tags could not be copied over. None for a first version.
    tag_carry_report: TagCarryReportOut | None = None
    # V-092: the citation recency values this format's next check will use.
    citation_recency: CitationRecencySettingsOut | None = Field(
        default=None, validation_alias="citation_recency_settings"
    )

    model_config = {"from_attributes": True}


class RubricListItem(BaseModel):
    """One row of a version list (screen 4m) — no full criteria payload,
    just what the list needs."""

    id: int
    rubric_family_id: uuid.UUID
    version: int
    title: str
    is_active: bool
    created_at: datetime
    criteria_count: int
    report_count: int
    # Deprecated: the first of `programs`, or None. Use `programs`.
    program: str | None = None
    program_ids: list[int] = []
    programs: list[str] = []


class CriterionIn(BaseModel):
    """One row of the editable criteria table (screen 4d). `id` present =
    update an existing criterion; `id` absent/null = a new one the
    instructor added by hand."""

    id: DbInt | None = None
    type: Literal["structural", "semantic", "not_assessable"]
    text: DbText = Field(min_length=1)
    evidence: DbText | None = None
    weight: float = Field(gt=0)
    # V-069 round-trips the parsed scale; since V-108 the criteria screen
    # also edits it: levels added, removed, reordered or given points by
    # hand, or a scale written for a criterion that had none. The whole list
    # is sent on every save (`update_criteria` replaces the set), so leaving
    # it out would strip the scale. An empty list removes it.
    levels: list[CriterionLevel] | None = None
    # V-099: omitted keeps the scope the criterion already has (a criterion
    # added by hand starts as "paper"), so a client that does not know the
    # field never resets a presentation criterion.
    scope: Literal["paper", "presentation"] | None = None
    # V-101: the Student Outcomes this criterion counts toward. Omitted keeps
    # the tags it has (same rule as `scope`); a list, even an empty one,
    # replaces them. Repeated ids are kept once.
    so_outcome_ids: list[DbInt] | None = None

    @field_validator("text")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("criterion text must not be blank")
        return stripped

    @field_validator("so_outcome_ids")
    @classmethod
    def _bounded_tags(cls, value: list[int] | None) -> list[int] | None:
        return None if value is None else bounded_tag_ids(value)

    @field_validator("levels")
    @classmethod
    def _a_real_scale(cls, value: list[CriterionLevel] | None) -> list[CriterionLevel] | None:
        if not value:
            return None
        problem = hand_scale_problem(value)
        if problem:
            raise ValueError(problem)
        if any(level.origin == "instructor" for level in value):
            # The whole scale is the instructor's: no level of it claims a
            # place in the document.
            return [
                level.model_copy(update={"origin": "instructor", "source": None}) for level in value
            ]
        return value


class SetRubricFamilyTitleRequest(BaseModel):
    """PUT /rubric-families/{family_id}/title body (V-108): the name every
    version of the rubric is shown under. A display name only; what any
    check measured does not change."""

    title: DbText

    @field_validator("title")
    @classmethod
    def _named(cls, value: str) -> str:
        from app.config import get_settings

        stripped = " ".join(value.split())
        if not stripped:
            raise ValueError("Enter a name for the rubric.")
        limit = get_settings().rubric_title_max_chars
        if len(stripped) > limit:
            raise ValueError(f"A rubric name can be at most {limit} characters.")
        return stripped


class SetRubricFamilyProgramRequest(BaseModel):
    """PUT /rubric-families/{family_id}/program body. `program_ids` lists the
    programs the format is for; an empty list means every program. The old
    single `program_id` (null clears) is still read when `program_ids` is
    not sent."""

    program_ids: list[DbInt] | None = None
    program_id: DbInt | None = None

    @model_validator(mode="after")
    def _one_way_to_say_it(self) -> "SetRubricFamilyProgramRequest":
        if self.program_ids is None:
            if "program_id" not in self.model_fields_set:
                raise ValueError("Send program_ids (an empty list means every program).")
            self.program_ids = [] if self.program_id is None else [self.program_id]
        return self


class UpdateCriteriaRequest(BaseModel):
    """PUT /rubrics/{id}/criteria body: the full edited criteria set
    (replace, not patch — the review table always saves its whole
    state) and whether this save also confirms the rubric."""

    criteria: list[CriterionIn] = Field(min_length=1)
    confirm: bool = False
    # The `revision` this edit was made on; a save on an older one is refused
    # (409 rubric_changed). Omitted, the save is not checked (older clients).
    expected_revision: DbInt | None = None
    # Flagged wordings the instructor keeps as written (BUG-566).
    acknowledgements: list[IssueAcknowledgement] = Field(default_factory=list)
    # V-099: each is changed only when sent. `pass_mark: null` clears the
    # rubric's own pass mark, so the configured default applies again.
    kind: Literal["general", "student_outcome"] | None = None
    pass_mark: Decimal | None = Field(default=None, ge=0, le=100)
