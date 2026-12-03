"""Check-run HTTP contracts (screens 4f/4g)."""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from app.db import DbInt

RubricRole = Literal["counts", "reported_only"]


class CreateCheckRunRequest(BaseModel):
    """`rubric_ids` lists every rubric the check applies, in the order their
    sections are shown; the first is the primary rubric. A body with only
    the older single `rubric_id` means a one-rubric check. How many rubrics
    a check may apply, and that none repeats, is checked by the service so
    the limit stays configuration.

    `rubric_roles` optionally says, per rubric id, whether that rubric
    "counts" toward the readiness band or is "reported_only". A rubric left
    out takes the default for its kind."""

    manuscript_id: DbInt
    rubric_id: DbInt | None = None
    rubric_ids: list[DbInt] | None = Field(default=None, min_length=1)
    rubric_roles: dict[DbInt, RubricRole] | None = None

    @model_validator(mode="after")
    def _names_its_rubrics(self) -> "CreateCheckRunRequest":
        if self.rubric_ids is None and self.rubric_id is None:
            raise ValueError("Provide rubric_ids, or the older single rubric_id.")
        if (
            self.rubric_ids is not None
            and self.rubric_id is not None
            and self.rubric_ids[0] != self.rubric_id
        ):
            raise ValueError("rubric_id must be the first of rubric_ids when both are sent.")
        return self

    def selected_rubric_ids(self) -> list[int]:
        if self.rubric_ids is not None:
            return list(self.rubric_ids)
        return [self.rubric_id] if self.rubric_id is not None else []


class CheckRunRubricOut(BaseModel):
    id: int
    title: str
    kind: str
    position: int
    # False: reported only in this check, not part of the readiness band.
    counts_toward_readiness: bool = True


class CheckRunOut(BaseModel):
    id: int
    manuscript_id: int
    rubric_id: int
    status: str
    stage_status: dict[str, Any] | None
    cancel_requested_at: datetime | None
    queue_position: int | None = Field(
        deprecated=True,
        description="Always null; creation order does not represent execution order.",
    )
    started_at: datetime | None
    finished_at: datetime | None
    created_at: datetime
    # Display-only, for screen 4g (identifying which manuscript/rubric a
    # check is running against without the instructor holding an ID
    # number in their head). Optional: a manuscript/rubric could
    # theoretically be gone by the time this is read.
    manuscript_group_label: str | None = None
    # BUG-022: group_label alone can't distinguish two manuscripts
    # (defaults to "Ungrouped"); None if the manuscript predates this
    # column, or is gone.
    manuscript_original_filename: str | None = None
    manuscript_uploaded_at: datetime | None = None
    rubric_title: str | None = None
    # V-099: every rubric this check applies, in order. `rubric_id` and
    # `rubric_title` above stay as the first (primary) one.
    rubrics: list[CheckRunRubricOut] = Field(default_factory=list)

    model_config = {"from_attributes": True}


class RerunEstimateItem(BaseModel):
    manuscript_id: int
    # None when this manuscript has no prior DONE run to estimate from —
    # never a fabricated number (charter rule 9).
    estimated_calls: int | None
    # V-099. "measured": priced from this manuscript's last finished check
    # under the first rubric's format, whose calls include the integrity
    # checks. "modelled": no such check, so priced from the rubrics' criteria
    # plus allowances for the integrity checks (settings, not measurements):
    # `integrity_calls_allowance` in the typical figure and
    # `integrity_calls_allowance_worst_case` in the worst case. With both set
    # to zero the integrity checks' calls are not in a modelled item's numbers.
    estimate_basis: Literal["measured", "modelled"] = "modelled"
    integrity_checks_included: bool = False
    integrity_calls_allowance: int = 0
    integrity_calls_allowance_worst_case: int = 0
    # Calls for reading this manuscript's images at upload, in the numbers
    # only while it is still being prepared (zero once preparation finished,
    # since they are spent by then).
    upload_image_calls_allowance: int = 0
    upload_image_calls_allowance_worst_case: int = 0
    predicted_calls_typical: int = 0
    predicted_calls_worst_case: int = 0


class RubricCallEstimate(BaseModel):
    """What grading one rubric on one manuscript is expected to cost."""

    rubric_id: int
    title: str
    # Criteria the model would grade, after routing; rule-checked criteria
    # and presentation criteria cost no calls.
    ai_graded_criteria: int
    presentation_criteria: int
    # The role this rubric would have in the check being priced (the override
    # sent, or the default for its kind). Send it back when starting the check.
    counts_toward_readiness: bool = True
    predicted_grading_calls: int
    predicted_grading_calls_worst_case: int = 0
    # The separate call that explains each automatic level after grading
    # (V-102): one per batch of levelled AI-graded criteria, two at worst
    # (one retry). Included in the check's typical and worst-case totals.
    predicted_explanation_calls: int = 0
    predicted_explanation_calls_worst_case: int = 0


class RerunEstimateOut(BaseModel):
    """V-041: shown BEFORE confirming a bulk re-run (D-001 quota
    discipline). Each manuscript's own most recent DONE run's REAL
    measured call count (llm_call + llm_cache_hit audit rows) is the
    estimate for a re-run's cost -- a better predictor than any
    first-principles model of the pipeline's batching/self-consistency/
    integrity-check call structure, since it's the same document with
    the same section structure."""

    items: list[RerunEstimateItem]
    total_estimated_calls: int
    # Disclosed, not hidden: how many of the requested manuscripts had no
    # prior run to estimate from (excluded from the total above).
    manuscripts_with_no_estimate: int
    # V-099: the selection priced against what is left today, so a picker can
    # refuse a selection that does not fit before anything is spent.
    # `predicted_calls` covers every listed manuscript (one, when none is
    # listed). A manuscript checked before under the first rubric's format
    # uses that run's measured calls, which include the integrity checks, and
    # adds the predicted grading calls of each further rubric. A manuscript
    # with no such run is priced on predicted grading calls plus a
    # once-per-check allowance for its integrity checks;
    # `manuscripts_with_no_estimate` says how many those are.
    rubrics: list[RubricCallEstimate] = Field(default_factory=list)
    # Typical: what a check usually costs (measured history where there is
    # one, otherwise the grading passes and support call of each batch, the
    # measured share of re-asks and tie-breaks, and the typical integrity
    # allowance).
    # `predicted_calls` is the same number under its first name.
    predicted_calls_typical: int = 0
    predicted_calls: int = 0
    # Worst case: every grading batch uses every pass, validation retry,
    # criterion repair, tie-break and support call the grading code allows,
    # plus the worst-case integrity allowance for a manuscript with no
    # measured check.
    # It counts requests the pipeline asks for; a request the provider fails
    # and the queue retries is not multiplied in.
    predicted_calls_worst_case: int = 0
    # Whether the integrity checks' calls are in the numbers above, measured
    # or as an allowance. False only when a "modelled" manuscript (or the one
    # priced when none is named) gets no allowance because both are zero.
    integrity_checks_included: bool = False
    # The allowances summed over the modelled manuscripts priced: the part of
    # the typical and worst-case numbers that stands in for integrity calls
    # rather than measuring them.
    integrity_calls_allowance: int = 0
    integrity_calls_allowance_worst_case: int = 0
    manuscripts_without_integrity_calls: int = 0
    # The part of the typical and worst-case numbers set aside for reading
    # images at upload: the one manuscript priced when none is named, plus
    # any named manuscript still being prepared. Zero when every named
    # manuscript has finished preparing.
    upload_image_calls_allowance: int = 0
    upload_image_calls_allowance_worst_case: int = 0
    # None when today's remaining calls could not be read. The fit is then
    # unknown, never assumed.
    calls_remaining: int | None = None
    daily_limit: int | None = None
    # Whether the WORST case fits what is left today; `fits_typical` is the
    # same question for the typical number.
    fits_remaining_quota: bool | None = None
    fits_typical: bool | None = None
