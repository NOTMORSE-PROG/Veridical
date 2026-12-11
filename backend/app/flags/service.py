"""Flag evidence/annotation/override (F8.2/F8.4, screen 4i).

Mirrors `app.checks.escalation`'s resolution SHAPE by design (reason
mandatory, audit-logged, triggers a live rescore) — not shared code,
because they operate on different tables for a reason documented in
STATE.md's 2026-07-25 design-call entry: an escalation is uncertainty in
OUR grading process; a flag is "a possible inconsistency" in the
manuscript itself (charter rule 3) — conflating the two data models
would blur that wording precision. Overriding a flag never touches its
parent `check_result.outcome/score` — only the flag's own
`overridden`/`override_reason`, which `app.report.scoring._flag_deduction`
already excludes from the severity deduction once set (V-019, unchanged
by this ticket).
"""

import asyncio
import importlib
from dataclasses import asdict
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.checks.citations.extract import current_linkage_wording
from app.checks.citations.history_review import citation_metadata_review_warning
from app.checks.citations.source_locator import citation_source_locator
from app.checks.forensics.correction_inputs import (
    SET_ASIDE_REASON,
    STATE_CONSISTENT,
    correctable_fields,
    load_correction_policy,
    original_restored,
    validate_correction,
    values_as_read,
)
from app.checks.reuse.embed import split_context
from app.config import get_settings
from app.errors import ConflictError, NotFoundError, StatCorrectionUnavailableError
from app.external import cache
from app.findings.policy import exclusion_reason, problem_kind_of, reuse_excerpt, reuse_reasoning
from app.flags.finding_copy import finding_title
from app.flags.schemas import (
    AgreementPairOut,
    BulkResolveFlagsOut,
    CitationMetadataComparisonOut,
    CitationSourceKeyOut,
    ConfirmCitationSourceOut,
    ConfirmFindingOut,
    CorrectStatValuesOut,
    FlagNoteOut,
    FlagOut,
    OverrideFlagOut,
    PassagePairOut,
    PValueComparisonOut,
    StatCorrectionOut,
    StatValueFieldOut,
    StatValuesOut,
)
from app.models.audit import AuditLog
from app.models.manuscript import Manuscript
from app.models.rubric import Criterion
from app.models.run import CheckResult, CheckRun, Flag, FlagStatCorrection
from app.panel.freeze import lock_open_result
from app.panel.wording import panel_wording
from app.report.assessment import assessment_write, lock_assessment
from app.report.cited_work import cited_work
from app.report.scoring import flag_ai_verdict_summary
from app.report.service import (
    aggregate_and_score,
    finding_ordinals,
    flags_for_check_run,
    get_report,
    matched_refs,
)


def _passage_pair_from_detail(evidence_excerpt: str, detail: dict) -> PassagePairOut | None:
    kind = detail.get("kind") or ""
    if not isinstance(kind, str):
        return None
    if kind.endswith("_passage"):
        return _stored_passage_pair(
            own_excerpt=evidence_excerpt,
            own_context=detail.get("own_context_text", ""),
            matched_excerpt=detail.get("matched_text", ""),
            matched_context=detail.get("matched_context_text", ""),
            matched_ref=detail.get("matched_manuscript_id"),
            similarity=detail.get("similarity", 0.0),
            level="literal_overlap"
            if kind == "reuse_literal_overlap_passage"
            else "exact_duplicate"
            if "exact_duplicate" in kind
            else "high_similarity",
            literal_overlap=detail.get("literal_overlap"),
        )
    # BUG-153: a whole-document/chapter-level match (`kind` has no
    # "_passage" suffix) carries its own SUPPORTING passage under a
    # distinct detail key, set by `checks.reuse.service`'s flag-drafting
    # loop -- `evidence_excerpt` here is the templated accusation sentence
    # (see that module's wording templates' own docstring), never real
    # manuscript text, so it can't double as `own_excerpt` the way it does
    # for a genuine passage-level flag above.
    supporting = detail.get("supporting_passage")
    if not isinstance(supporting, dict):
        return None
    return _stored_passage_pair(
        own_excerpt=supporting.get("own_text", ""),
        own_context=supporting.get("own_context_text", ""),
        matched_excerpt=supporting.get("matched_text", ""),
        matched_context=supporting.get("matched_context_text", ""),
        matched_ref=supporting.get("matched_manuscript_id"),
        similarity=supporting.get("similarity", 0.0),
        level=supporting.get("level"),
    )


def _stored_passage_pair(
    *,
    own_excerpt,
    own_context,
    matched_excerpt,
    matched_context,
    matched_ref,
    similarity,
    level,
    literal_overlap=None,
) -> PassagePairOut | None:
    """A malformed historical pair is unavailable, never an export-wide failure."""
    if type(matched_ref) is not int or matched_ref <= 0:
        return None
    if not all(
        isinstance(value, str) and value.strip() for value in (own_excerpt, matched_excerpt)
    ):
        return None
    own_before, own_after = split_context(
        own_context if isinstance(own_context, str) else "", own_excerpt
    )
    matched_before, matched_after = split_context(
        matched_context if isinstance(matched_context, str) else "", matched_excerpt
    )
    try:
        return PassagePairOut(
            own_excerpt=own_excerpt,
            own_context_before=own_before,
            own_context_after=own_after,
            matched_ref=matched_ref,
            matched_excerpt=matched_excerpt,
            matched_context_before=matched_before,
            matched_context_after=matched_after,
            context_words_each_side=get_settings().reuse_passage_context_words,
            similarity=similarity,
            level=level,
            literal_overlap=literal_overlap,
        )
    except ValidationError:
        return None


def _who(owner_id: int, actor_id: int | None, actor_role: str) -> dict[str, Any]:
    """Who made a change, for an audit entry. `owner_id` is the instructor whose
    check it is; `actor_id` the account that acted, which is the same
    account unless a panelist acted on the owner's check."""
    actor = owner_id if actor_id is None else actor_id
    who: dict[str, Any] = {"instructor_id": actor, "actor_id": actor, "actor_role": actor_role}
    if actor != owner_id:
        who["owner_instructor_id"] = owner_id
    return who


async def _scoped_flag(
    session: AsyncSession, flag_id: int, instructor_id: int, check_run_id: int | None = None
) -> tuple[Flag, CheckResult, Manuscript, CheckRun]:
    """The flag, when it belongs to a check of this instructor. A caller that
    reached one particular check (a panelist) also names it, so being let into
    one check never opens another check of the same instructor."""
    scope = [Flag.id == flag_id, Manuscript.instructor_id == instructor_id]
    if check_run_id is not None:
        scope.append(CheckResult.check_run_id == check_run_id)
    row = (
        await session.execute(
            select(Flag, CheckResult, Manuscript, CheckRun)
            .join(CheckResult, CheckResult.id == Flag.check_result_id)
            .join(CheckRun, CheckRun.id == CheckResult.check_run_id)
            .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
            .where(*scope)
            .execution_options(populate_existing=True)
        )
    ).first()
    if row is None:
        raise NotFoundError(f"No flag {flag_id}.")
    return row


async def owned_flag_run_id(session: AsyncSession, flag_id: int, instructor_id: int) -> int:
    """The check run of a flag on this instructor's account, for read routes."""
    _flag, result, _manuscript, _run = await _scoped_flag(session, flag_id, instructor_id)
    return result.check_run_id


def _citation_source_key(detail: dict) -> CitationSourceKeyOut | None:
    """BUG-078: `verify.py` sets `key_kind`/`key_value` on a
    `unverifiable_not_found` flag's detail only when a real DOI/ISBN/title
    existed to key the lookup on (never for the "no identifier at all"
    case) -- presence here is exactly what gates the "Confirm this source"
    button on screen 4i (design review spec, 2026-08-24)."""
    if detail.get("kind") != "unverifiable_not_found":
        return None
    key_kind = detail.get("key_kind")
    key_value = detail.get("key_value")
    if not key_kind or not key_value:
        return None
    return CitationSourceKeyOut(kind=key_kind, value=key_value)


def _distinct_reasoning(detail: dict, evidence_excerpt: str) -> str | None:
    """`ai_reasoning`'s fallback source (`detail["reason"]`) is, for some
    checks, the same sentence already set as `evidence_excerpt` -- BUG-112.
    Suppress it in that case so the frontend never renders one sentence
    twice in a row; `detail["reasoning"]` (a genuinely distinct field, set
    by semantic grading) is never suppressed."""
    reasoning = detail.get("reasoning") or detail.get("reason")
    if reasoning is not None and reasoning == evidence_excerpt:
        return None
    return reasoning


def _shown_reasoning(check_kind: str, detail: dict, evidence_excerpt: str) -> str | None:
    """The explanation shown for a saved finding. Citation findings saved
    before a wording change are shown in today's wording (BUG-651)."""
    reasoning = _distinct_reasoning(detail, evidence_excerpt)
    if check_kind == "citation_integrity" and reasoning:
        return current_linkage_wording(reasoning)
    return reasoning


def _p_value_comparison(check_kind: str, detail: dict) -> PValueComparisonOut | None:
    if check_kind != "statistical_forensics" or detail.get("kind") not in (
        "p_value_mismatch",
        "p_value_decision_error",
    ):
        return None
    reported, computed = detail.get("reported_p_display"), detail.get("computed_p_display")
    if not all(isinstance(value, str) and value.strip() for value in (reported, computed)):
        return None
    return PValueComparisonOut(reported=reported, recalculated=computed)


def _agreement_pair(check_kind: str, detail: dict) -> AgreementPairOut | None:
    if check_kind != "internal_agreement" or detail.get("kind") not in (
        "agreement_contradictory",
        "agreement_factual_conflict",
        "agreement_unmet",
        "agreement_partial",
        "agreement_cannot_determine",
        "agreement_injection_suspected",
    ):
        return None
    intent, outcome = detail.get("intent_text"), detail.get("outcome_text")
    if not all(isinstance(value, str) and value.strip() for value in (intent, outcome)):
        return None
    return AgreementPairOut(
        intent_text=intent,
        intent_anchor=detail.get("intent_anchor")
        if isinstance(detail.get("intent_anchor"), str)
        else None,
        outcome_text=outcome,
        outcome_anchor=detail.get("outcome_anchor")
        if isinstance(detail.get("outcome_anchor"), str)
        else None,
    )


def _citation_metadata_comparison(
    check_kind: str, detail: dict
) -> CitationMetadataComparisonOut | None:
    if check_kind != "citation_integrity" or detail.get("kind") != "possible_metadata_mismatch":
        return None
    try:
        return CitationMetadataComparisonOut.model_validate(detail.get("metadata_comparison"))
    except ValidationError:
        return None


async def _stat_corrections(session: AsyncSession, flag_id: int) -> list[FlagStatCorrection]:
    """Every correction of this finding's values, oldest first."""
    return list(
        await session.scalars(
            select(FlagStatCorrection)
            .where(FlagStatCorrection.flag_id == flag_id)
            .order_by(FlagStatCorrection.id)
        )
    )


async def _stat_values(
    session: AsyncSession, flag: Flag, result: CheckResult
) -> StatValuesOut | None:
    """The values a statistics finding was checked with, and its latest
    correction. None when the finding has nothing that can be rechecked."""
    if result.kind.value != "statistical_forensics":
        return None
    fields = correctable_fields(flag.detail, flag.evidence_excerpt)
    if fields is None:
        return None
    history = await _stat_corrections(session, flag.id)
    latest = history[-1] if history else None
    return StatValuesOut(
        kind=flag.detail["kind"],
        fields=[StatValueFieldOut(**asdict(field)) for field in fields],
        correction_count=len(history),
        latest_correction=(
            StatCorrectionOut(
                id=latest.id,
                values=latest.values,
                result=latest.result,
                note=latest.note,
                created_at=latest.created_at,
            )
            if latest is not None
            else None
        ),
    )


async def _panelist_notes(
    session: AsyncSession, check_run_id: int, flag_id: int
) -> list[FlagNoteOut]:
    # Read from the audit entries each note writes, the same record the panel
    # reads, so both show the same notes.
    from app.panel.findings_read import finding_states

    state = (await finding_states(session, check_run_id, flag_id)).get(flag_id) or {}
    return [
        FlagNoteOut(
            author_name=note["name"], action=note["action"], at=note["at"], text=note["text"]
        )
        for note in state.get("notes", [])
    ]


async def _to_flag_out(
    session: AsyncSession,
    flag: Flag,
    result: CheckResult,
    manuscript: Manuscript,
    check_run: CheckRun,
    *,
    assessment_revision: int | None = None,
    with_stat_values: bool = False,
    with_ordinal: bool = False,
    with_notes: bool = False,
) -> FlagOut:
    criterion_text = None
    if result.criterion_id is not None:
        criterion = await session.get(Criterion, result.criterion_id)
        criterion_text = criterion.text if criterion else None
    # Per-flag detail (V-033) takes priority — F5/F6 checks put many flags
    # under one check_result, each needing its own reason; falls back to
    # check_result.detail for the older one-flag-per-check_result shape
    # (semantic grading, V-020) where the reason still lives there.
    detail = flag.detail or result.detail or {}
    passage_pair = _passage_pair_from_detail(flag.evidence_excerpt, detail)
    kind = detail.get("kind")
    has_stored_pair = (
        isinstance(kind, str) and kind.endswith("_passage")
    ) or "supporting_passage" in detail
    return FlagOut(
        id=flag.id,
        ordinal=(
            (await finding_ordinals(session, result.check_run_id)).get(flag.id, 0)
            if with_ordinal
            else 0
        ),
        title=finding_title(result.kind.value, problem_kind_of(detail), criterion_text),
        assessment_revision=assessment_revision,
        check_result_id=result.id,
        check_run_id=result.check_run_id,
        manuscript_group_label=manuscript.group_label,
        check_kind=result.kind.value,
        criterion_text=criterion_text,
        severity=flag.severity.value,
        confidence=float(flag.confidence) if flag.confidence is not None else None,
        evidence_excerpt=(
            reuse_excerpt(detail, flag.evidence_excerpt)
            if result.kind.value == "originality_reuse"
            else flag.evidence_excerpt
        ),
        page_anchor=flag.page_anchor,
        annotation=flag.annotation,
        notes=await _panelist_notes(session, result.check_run_id, flag.id) if with_notes else [],
        overridden=flag.overridden,
        affects_readiness=exclusion_reason(result.kind.value, detail) is None,
        readiness_exclusion_reason=exclusion_reason(result.kind.value, detail),
        override_reason=flag.override_reason,
        # BUG-053: was `detail.get("verdict") or detail.get("basis")` only
        # -- those two keys are semantic grading's own vocabulary (V-020),
        # and F4/F5/F6/F7 flags never set them (they use "kind"/"reason"
        # instead), so every non-semantic flag rendered "AI verdict:
        # unavailable" regardless of whether a real finding existed.
        # `flag_ai_verdict_summary` is the single source both this label
        # and the scoring engine's own "does this flag count" gate share.
        ai_verdict_summary=flag_ai_verdict_summary(detail),
        # BUG-112: some checks (F7 reuse) set detail["reason"] to the exact
        # same sentence already shown as evidence_excerpt -- falling back to
        # it here would render that sentence twice on screen 4i. A general
        # guard, not a check-specific patch, so any future check that makes
        # the same convenience choice doesn't reintroduce the duplication.
        ai_reasoning=(
            reuse_reasoning(detail, flag.evidence_excerpt)
            if result.kind.value == "originality_reuse"
            else _shown_reasoning(result.kind.value, detail, flag.evidence_excerpt)
        ),
        p_value_comparison=_p_value_comparison(result.kind.value, detail),
        agreement_pair=_agreement_pair(result.kind.value, detail),
        citation_metadata_comparison=_citation_metadata_comparison(result.kind.value, detail),
        citation_source_locator=citation_source_locator(
            result.kind.value, flag.evidence_excerpt, flag.detail
        ),
        citation_metadata_review_warning=citation_metadata_review_warning(
            result.kind.value, flag.evidence_excerpt, detail
        ),
        llm_mode=check_run.llm_mode.value,
        # BUG-170: same expression as `report/service.py`'s `FlagSummaryOut`
        # field of the same name -- `flag.detail` directly (not the
        # `detail` merge above), since F7 reuse checks always populate
        # `flag.detail["kind"]` themselves (V-033 per-flag detail).
        is_passage_level=bool((flag.detail or {}).get("kind", "").endswith("_passage")),
        passage_pair=passage_pair,
        matched_ref=detail.get("matched_manuscript_id"),
        matched_refs=matched_refs(detail),
        first_upload_context=bool(detail.get("first_upload_context")),
        evidence_unavailable=bool(detail.get("evidence_unavailable"))
        or (result.kind.value == "originality_reuse" and has_stored_pair and passage_pair is None),
        citation_source_key=_citation_source_key(detail),
        confirmed_citation_source=flag.confirmed_citation_source,
        finding_confirmed=bool(getattr(flag, "finding_confirmed", False)),
        finding_confirm_note=getattr(flag, "finding_confirm_note", None),
        finding_confirmed_at=getattr(flag, "finding_confirmed_at", None),
        # Only the single-finding views ask for this: the report export and the
        # shared packet build every finding of a run and never show it.
        stat_values=await _stat_values(session, flag, result) if with_stat_values else None,
        **cited_work(flag.detail or {}, flag.evidence_excerpt),
    )


async def get_flag(
    session: AsyncSession, flag_id: int, instructor_id: int, *, check_run_id: int | None = None
) -> FlagOut:
    flag, result, manuscript, check_run = await _scoped_flag(
        session, flag_id, instructor_id, check_run_id
    )
    report = await lock_assessment(session, result.check_run_id)
    flag, result, manuscript, check_run = await _scoped_flag(
        session, flag_id, instructor_id, check_run_id
    )
    return await _to_flag_out(
        session,
        flag,
        result,
        manuscript,
        check_run,
        assessment_revision=report.assessment_revision if report is not None else None,
        with_stat_values=True,
        with_ordinal=True,
        with_notes=True,
    )


async def annotate_flag(
    session: AsyncSession,
    flag_id: int,
    instructor_id: int,
    annotation: str,
    *,
    actor_id: int | None = None,
    actor_role: str = "instructor",
    check_run_id: int | None = None,
    require_open_result: bool = False,
) -> FlagOut:
    """A note on a finding. With `require_open_result` (the panel's route) the
    note is refused once a result is recorded, checked under the report's own
    lock so a note begun before the chair recorded cannot land after."""
    flag, result, manuscript, check_run = await _scoped_flag(
        session, flag_id, instructor_id, check_run_id
    )
    if require_open_result:
        await lock_open_result(session, result.check_run_id)
    flag.annotation = annotation.strip()
    session.add(
        AuditLog(
            event_type="flag_annotated",
            check_run_id=result.check_run_id,
            payload={
                "flag_id": flag_id,
                "check_result_id": result.id,
                **_who(instructor_id, actor_id, actor_role),
                "annotation": annotation.strip(),
            },
        )
    )
    await session.commit()
    return await get_flag(session, flag_id, instructor_id, check_run_id=check_run_id)


def _dismiss_finding(
    flag: Flag,
    result: CheckResult,
    instructor_id: int,
    reason: str,
    *,
    revision_before: int,
    revision: int,
    batch: dict | None = None,
    who: dict | None = None,
) -> AuditLog:
    """Dismiss one finding and return its audit entry (single or bulk)."""
    flag.overridden = True
    flag.override_reason = reason.strip()
    # Dismissing replaces an earlier confirmation; the audit keeps both.
    flag.finding_confirmed = False
    flag.finding_confirm_note = None
    flag.finding_confirmed_at = None
    payload = {
        "flag_id": flag.id,
        "check_result_id": result.id,
        "instructor_id": instructor_id,
        "reason": reason.strip(),
        "severity": flag.severity.value,
        "assessment_revision_before": revision_before,
        "assessment_revision": revision,
    }
    payload.update(who or {})
    payload.update(batch or {})
    return AuditLog(
        event_type="flag_overridden",
        check_run_id=result.check_run_id,
        agreement_score=flag.confidence,
        payload=payload,
    )


def _confirm_finding(
    flag: Flag,
    result: CheckResult,
    instructor_id: int,
    note: str | None,
    *,
    confirmed_at: datetime,
    revision_before: int,
    revision: int,
    batch: dict | None = None,
    who: dict | None = None,
) -> AuditLog:
    """Confirm one finding as a real issue and return its audit entry."""
    cleaned = (note or "").strip() or None
    flag.finding_confirmed = True
    flag.finding_confirm_note = cleaned
    flag.finding_confirmed_at = confirmed_at
    flag.overridden = False
    flag.override_reason = None
    payload = {
        "flag_id": flag.id,
        "check_result_id": result.id,
        "instructor_id": instructor_id,
        "note": cleaned,
        "severity": flag.severity.value,
        "assessment_revision_before": revision_before,
        "assessment_revision": revision,
    }
    payload.update(who or {})
    payload.update(batch or {})
    return AuditLog(
        event_type="flag_finding_confirmed",
        check_run_id=result.check_run_id,
        agreement_score=flag.confidence,
        payload=payload,
    )


async def override_flag(
    session: AsyncSession,
    flag_id: int,
    instructor_id: int,
    reason: str,
    *,
    expected_revision: int,
    actor_id: int | None = None,
    actor_role: str = "instructor",
    check_run_id: int | None = None,
) -> OverrideFlagOut:
    """Override the owned flag and bind its rescore acknowledgment atomically."""
    _flag, initial_result, _manuscript, _run = await _scoped_flag(
        session, flag_id, instructor_id, check_run_id
    )
    run_id = initial_result.check_run_id
    async with assessment_write(session, run_id, instructor_id, expected_revision) as report:
        flag, result, manuscript, check_run = await _scoped_flag(
            session, flag_id, instructor_id, check_run_id
        )
        session.add(
            _dismiss_finding(
                flag,
                result,
                instructor_id,
                reason,
                revision_before=expected_revision,
                revision=report.assessment_revision,
                who=_who(instructor_id, actor_id, actor_role),
            )
        )
        await session.flush()
        await aggregate_and_score(session, run_id, commit=False)
        flag_out = await _to_flag_out(
            session,
            flag,
            result,
            manuscript,
            check_run,
            assessment_revision=report.assessment_revision,
            with_stat_values=True,
            with_ordinal=True,
        )
        out = OverrideFlagOut(
            **flag_out.model_dump(), report=await get_report(session, run_id, instructor_id)
        )
    return out


def _restore_finding(
    flag: Flag,
    result: CheckResult,
    instructor_id: int,
    reason: str,
    *,
    revision_before: int,
    revision: int,
    who: dict | None = None,
) -> AuditLog:
    """Put a dismissed finding back to open and return its audit entry. The
    dismissal stays in the history; this is a later entry beside it."""
    previous_reason = flag.override_reason
    flag.overridden = False
    flag.override_reason = None
    payload = {
        "flag_id": flag.id,
        "check_result_id": result.id,
        "instructor_id": instructor_id,
        "reason": reason.strip(),
        "dismissed_reason": previous_reason,
        "severity": flag.severity.value,
        "assessment_revision_before": revision_before,
        "assessment_revision": revision,
    }
    payload.update(who or {})
    return AuditLog(
        event_type="flag_restored",
        check_run_id=result.check_run_id,
        agreement_score=flag.confidence,
        payload=payload,
    )


async def restore_flag(
    session: AsyncSession,
    flag_id: int,
    instructor_id: int,
    reason: str,
    *,
    expected_revision: int,
    actor_id: int | None = None,
    actor_role: str = "instructor",
    check_run_id: int | None = None,
) -> OverrideFlagOut:
    """Bring a dismissed finding back to open, with a reason, in one audit,
    rescore and revision. Refused once a result is recorded (the assessment
    write refuses a decided check) and for a finding that is not dismissed."""
    _flag, initial_result, _manuscript, _run = await _scoped_flag(
        session, flag_id, instructor_id, check_run_id
    )
    run_id = initial_result.check_run_id
    async with assessment_write(session, run_id, instructor_id, expected_revision) as report:
        flag, result, manuscript, check_run = await _scoped_flag(
            session, flag_id, instructor_id, check_run_id
        )
        if not flag.overridden:
            raise ConflictError(panel_wording()["finding_not_dismissed"])
        session.add(
            _restore_finding(
                flag,
                result,
                instructor_id,
                reason,
                revision_before=expected_revision,
                revision=report.assessment_revision,
                who=_who(instructor_id, actor_id, actor_role),
            )
        )
        await session.flush()
        await aggregate_and_score(session, run_id, commit=False)
        flag_out = await _to_flag_out(
            session,
            flag,
            result,
            manuscript,
            check_run,
            assessment_revision=report.assessment_revision,
            with_stat_values=True,
            with_ordinal=True,
        )
        out = OverrideFlagOut(
            **flag_out.model_dump(), report=await get_report(session, run_id, instructor_id)
        )
    return out


async def confirm_finding(
    session: AsyncSession,
    flag_id: int,
    instructor_id: int,
    note: str | None,
    *,
    expected_revision: int,
    actor_id: int | None = None,
    actor_role: str = "instructor",
    check_run_id: int | None = None,
) -> ConfirmFindingOut:
    """The instructor agrees the finding is a real issue (BUG-518). It keeps
    counting for readiness and replaces an earlier dismissal; one audit,
    rescore and revision, like an override."""
    _flag, initial_result, _manuscript, _run = await _scoped_flag(
        session, flag_id, instructor_id, check_run_id
    )
    run_id = initial_result.check_run_id
    async with assessment_write(session, run_id, instructor_id, expected_revision) as report:
        flag, result, manuscript, check_run = await _scoped_flag(
            session, flag_id, instructor_id, check_run_id
        )
        if flag.confirmed_citation_source:
            raise ConflictError(
                "This finding was cleared by confirming its citation source. "
                "It cannot also be confirmed as an issue."
            )
        session.add(
            _confirm_finding(
                flag,
                result,
                instructor_id,
                note,
                confirmed_at=datetime.now(UTC),
                revision_before=expected_revision,
                revision=report.assessment_revision,
                who=_who(instructor_id, actor_id, actor_role),
            )
        )
        await session.flush()
        await aggregate_and_score(session, run_id, commit=False)
        flag_out = await _to_flag_out(
            session,
            flag,
            result,
            manuscript,
            check_run,
            assessment_revision=report.assessment_revision,
            with_stat_values=True,
            with_ordinal=True,
        )
        out = ConfirmFindingOut(
            **flag_out.model_dump(), report=await get_report(session, run_id, instructor_id)
        )
    return out


async def confirm_citation_source(
    session: AsyncSession,
    flag_id: int,
    instructor_id: int,
    reason: str,
    *,
    expected_revision: int,
    actor_id: int | None = None,
    actor_role: str = "instructor",
    check_run_id: int | None = None,
) -> ConfirmCitationSourceOut:
    """Confirm this account's source judgment with one audit, rescore and revision."""
    _flag, initial_result, _manuscript, _run = await _scoped_flag(
        session, flag_id, instructor_id, check_run_id
    )
    run_id = initial_result.check_run_id
    async with assessment_write(session, run_id, instructor_id, expected_revision) as report:
        flag, result, manuscript, check_run = await _scoped_flag(
            session, flag_id, instructor_id, check_run_id
        )
        detail = flag.detail or result.detail or {}
        key_kind, key_value = detail.get("key_kind"), detail.get("key_value")
        if detail.get("kind") != "unverifiable_not_found" or not key_kind or not key_value:
            raise ConflictError("This flag has no citation source to confirm.")
        if not await cache.citation_source_cached(session, key_kind=key_kind, key_value=key_value):
            raise NotFoundError("No cached lookup exists yet for this citation.")
        stripped_reason = reason.strip()
        flag.overridden = True
        flag.override_reason = stripped_reason
        flag.confirmed_citation_source = True
        session.add(
            AuditLog(
                event_type="citation_source_confirmed",
                check_run_id=run_id,
                payload={
                    "flag_id": flag_id,
                    "check_result_id": result.id,
                    **_who(instructor_id, actor_id, actor_role),
                    "reason": stripped_reason,
                    "key_kind": key_kind,
                    "key_value": key_value,
                    "assessment_revision_before": expected_revision,
                    "assessment_revision": report.assessment_revision,
                },
            )
        )
        await session.flush()
        await aggregate_and_score(session, run_id, commit=False)
        flag_out = await _to_flag_out(
            session,
            flag,
            result,
            manuscript,
            check_run,
            assessment_revision=report.assessment_revision,
            with_stat_values=True,
            with_ordinal=True,
        )
        out = ConfirmCitationSourceOut(
            **flag_out.model_dump(), report=await get_report(session, run_id, instructor_id)
        )
    return out


def _reopen_finding(
    flag: Flag,
    result: CheckResult,
    instructor_id: int,
    *,
    revision_before: int,
    revision: int,
    link: dict[str, Any],
    who: dict | None = None,
) -> AuditLog:
    """Withdraw the dismissal an earlier correction made, so the finding counts
    again, and return the audit entry. Never used on a dismissal the
    instructor wrote themselves."""
    flag.overridden = False
    flag.override_reason = None
    return AuditLog(
        event_type="flag_reopened_by_correction",
        check_run_id=result.check_run_id,
        agreement_score=flag.confidence,
        payload={
            "flag_id": flag.id,
            "check_result_id": result.id,
            "instructor_id": instructor_id,
            "severity": flag.severity.value,
            "assessment_revision_before": revision_before,
            "assessment_revision": revision,
            **(who or {}),
            **link,
        },
    )


def _set_aside_by_correction(flag: Flag, history: list[FlagStatCorrection]) -> bool:
    """True while the finding's dismissal is the one a correction made, not a
    reason the instructor wrote afterwards."""
    if not flag.overridden:
        return False
    for row in reversed(history):
        if row.result.get("set_aside"):
            return flag.override_reason == row.result.get("set_aside_reason")
    return False


async def correct_flag_values(
    session: AsyncSession,
    flag_id: int,
    instructor_id: int,
    values: dict[str, int | float],
    note: str | None,
    *,
    expected_revision: int,
    actor_id: int | None = None,
    actor_role: str = "instructor",
    check_run_id: int | None = None,
) -> CorrectStatValuesOut:
    """Record the values the instructor says the manuscript prints, and run
    the finding's own check on them (V-105).

    The reading the finding was made with is never changed; each correction is
    a new row beside it. Consistent corrected values set the finding aside the
    way a dismissal does, with a reason the system words. Values that are not
    consistent leave it open, and reopen it if an earlier correction had set
    it aside. The instructor's own decision on the finding (a confirmation, or
    a dismissal in their words) is left as it is either way.
    One audit trail, one rescore and one revision, like an override.
    """
    _flag, initial_result, _manuscript, _run = await _scoped_flag(
        session, flag_id, instructor_id, check_run_id
    )
    run_id = initial_result.check_run_id
    who = _who(instructor_id, actor_id, actor_role)
    async with assessment_write(session, run_id, instructor_id, expected_revision) as report:
        flag, result, manuscript, check_run = await _scoped_flag(
            session, flag_id, instructor_id, check_run_id
        )
        detail = flag.detail or {}
        fields = (
            correctable_fields(detail, flag.evidence_excerpt)
            if result.kind.value == "statistical_forensics"
            else None
        )
        if fields is None:
            raise StatCorrectionUnavailableError(
                "This finding has no values that can be corrected and rechecked. "
                "You can still confirm or dismiss it."
            )
        history = await _stat_corrections(session, flag.id)
        original = values_as_read(fields)
        corrected = validate_correction(fields, values, history[-1].values if history else original)
        if corrected == original:
            # Back to the reading the finding was made from: the finding
            # itself is the answer, not a second calculation of it.
            outcome = original_restored(detail)
        else:
            # The statistics libraries are large; they load here, off the
            # event loop, only when a recheck really runs.
            recheck = (
                await asyncio.to_thread(importlib.import_module, "app.checks.forensics.correction")
            ).recheck
            outcome = await asyncio.to_thread(recheck, detail, corrected)
        consistent = outcome["state"] == STATE_CONSISTENT
        # A finding the instructor confirmed as a real issue, or dismissed in
        # their own words, stays as they left it: the correction and its
        # outcome are recorded and the decision remains theirs.
        set_aside = consistent and not flag.overridden and not flag.finding_confirmed
        reopened = not consistent and _set_aside_by_correction(flag, history)
        cleaned_note = (note or "").strip() or None
        row = FlagStatCorrection(
            flag_id=flag.id,
            instructor_id=who["actor_id"],
            values=corrected,
            original_values=original,
            result={
                **outcome,
                "set_aside": set_aside,
                "reopened": reopened,
                **({"set_aside_reason": SET_ASIDE_REASON} if set_aside else {}),
            },
            note=cleaned_note,
        )
        session.add(row)
        await session.flush()
        revisions = {
            "revision_before": expected_revision,
            "revision": report.assessment_revision,
        }
        link = {"stat_correction_id": row.id}
        if set_aside:
            session.add(
                _dismiss_finding(
                    flag,
                    result,
                    instructor_id,
                    SET_ASIDE_REASON,
                    **revisions,
                    batch=link,
                    who=who,
                )
            )
        elif reopened:
            session.add(
                _reopen_finding(flag, result, instructor_id, **revisions, link=link, who=who)
            )
        session.add(
            AuditLog(
                event_type="flag_values_corrected",
                check_run_id=run_id,
                payload={
                    "flag_id": flag.id,
                    "check_result_id": result.id,
                    **who,
                    "finding_kind": detail.get("kind"),
                    # Numbers only. The recheck's sentence and the row labels
                    # stay out: neither is needed to reproduce the result.
                    "original_values": original,
                    "values": corrected,
                    "result": {key: outcome[key] for key in ("state", "kind", "arithmetic")},
                    "set_aside": set_aside,
                    "reopened": reopened,
                    "note": cleaned_note,
                    "policy_version": load_correction_policy().version,
                    "assessment_revision_before": expected_revision,
                    "assessment_revision": report.assessment_revision,
                    **link,
                },
            )
        )
        await session.flush()
        await aggregate_and_score(session, run_id, commit=False)
        flag_out = await _to_flag_out(
            session,
            flag,
            result,
            manuscript,
            check_run,
            assessment_revision=report.assessment_revision,
            with_stat_values=True,
            with_ordinal=True,
        )
        out = CorrectStatValuesOut(
            **flag_out.model_dump(), report=await get_report(session, run_id, instructor_id)
        )
    return out


class _NothingToChange(Exception):
    """Every selected finding is already in the requested state."""


def _already_resolved(flag: Flag, action: Literal["confirm", "dismiss"]) -> bool:
    if action == "confirm":
        return flag.finding_confirmed and not flag.overridden
    return flag.overridden and not flag.finding_confirmed


async def bulk_resolve_flags(
    session: AsyncSession,
    check_run_id: int,
    instructor_id: int,
    *,
    action: Literal["confirm", "dismiss"],
    flag_ids: list[int],
    expected_revision: int,
    note: str | None = None,
    reason: str | None = None,
    unopened_count: int | None = None,
    actor_id: int | None = None,
    actor_role: str = "instructor",
) -> BulkResolveFlagsOut:
    """V-089: confirm or dismiss many findings of one run as one action.

    All or nothing: every id must be a finding of this run on this
    instructor's account, or nothing changes. A finding already in the
    requested state is left exactly as it is (its own note or reason is never
    replaced by the shared one) and returned in `unchanged_ids`. Every other
    finding is changed and audited exactly as its single-flag action would
    do it, each audit entry carries the batch id, and the run is rescored
    once. When nothing needs changing, nothing is written at all.
    """
    ids = list(dict.fromkeys(flag_ids))
    if action == "dismiss" and not (reason or "").strip():
        raise ConflictError("A reason is required to dismiss findings.")
    batch_id = uuid4().hex
    who = _who(instructor_id, actor_id, actor_role)
    batch = {"batch_id": batch_id, "batch_selected_count": len(ids)}
    if unopened_count is not None:
        # As counted by the reviewer's screen, not measured here.
        batch["client_reported_unopened_count"] = unopened_count
    try:
        async with assessment_write(
            session, check_run_id, instructor_id, expected_revision
        ) as report:
            rows = (
                await session.execute(
                    select(Flag, CheckResult)
                    .join(CheckResult, CheckResult.id == Flag.check_result_id)
                    .join(CheckRun, CheckRun.id == CheckResult.check_run_id)
                    .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
                    .where(
                        Flag.id.in_(ids),
                        CheckResult.check_run_id == check_run_id,
                        Manuscript.instructor_id == instructor_id,
                    )
                    .execution_options(populate_existing=True)
                )
            ).all()
            found = {flag.id: (flag, result) for flag, result in rows}
            if len(found) != len(ids):
                raise NotFoundError(
                    "Some selected findings are not part of this check. Nothing was changed. "
                    "Reload the findings and select again."
                )
            # Confirming would clear a source confirmation's recorded reason,
            # which is the verification itself. (A dismiss leaves it unchanged:
            # it is already dismissed, so it is skipped below.)
            cleared = sum(1 for flag, _ in found.values() if flag.confirmed_citation_source)
            if action == "confirm" and cleared:
                raise ConflictError(
                    f"{cleared} of the selected findings were cleared by confirming their "
                    "citation source and cannot also be confirmed as issues. Nothing was "
                    "changed. Remove them from the selection and try again."
                )
            unchanged = [i for i in ids if _already_resolved(found[i][0], action)]
            to_change = [i for i in ids if i not in set(unchanged)]
            if not to_change:
                raise _NothingToChange
            confirmed_at = datetime.now(UTC)
            for flag_id in to_change:
                flag, result = found[flag_id]
                if action == "confirm":
                    entry = _confirm_finding(
                        flag,
                        result,
                        instructor_id,
                        note,
                        confirmed_at=confirmed_at,
                        revision_before=expected_revision,
                        revision=report.assessment_revision,
                        batch=batch,
                        who=who,
                    )
                else:
                    entry = _dismiss_finding(
                        flag,
                        result,
                        instructor_id,
                        reason or "",
                        revision_before=expected_revision,
                        revision=report.assessment_revision,
                        batch=batch,
                        who=who,
                    )
                session.add(entry)
            await session.flush()
            await aggregate_and_score(session, check_run_id, commit=False)
            changed = set(to_change)
            out = BulkResolveFlagsOut(
                flags=[
                    row
                    for row in await flags_for_check_run(session, check_run_id)
                    if row.id in changed
                ],
                unchanged_ids=unchanged,
                report=await get_report(session, check_run_id, instructor_id),
                batch_id=batch_id,
            )
    except _NothingToChange:
        # Rolled back: no revision bump, no rescore, no audit entry. The lock is
        # released now, so the report is only shown if nothing changed since
        # the selection was judged; otherwise the instructor must reload.
        report_out = await get_report(session, check_run_id, instructor_id)
        # Release the report's share lock before the caller reads source files.
        await session.rollback()
        if report_out.assessment_revision != expected_revision:
            raise ConflictError(
                "This assessment changed after you reviewed it. Nothing was changed. "
                "Reload the current assessment and review your selection again."
            ) from None
        return BulkResolveFlagsOut(flags=[], unchanged_ids=ids, report=report_out, batch_id=None)
    return out
