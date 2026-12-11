"""Read-only, tokenized report sharing (F8.7, V-040)."""

import hashlib
import secrets
from datetime import UTC, datetime

from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit.service import write_audit_event
from app.errors import GoneError, NotFoundError
from app.models.audit import AuditLog
from app.models.enums import CheckRunStatus
from app.models.manuscript import Manuscript
from app.models.run import CheckResult, CheckRun, Flag
from app.models.share import ShareLink
from app.pipeline.service import get_check_run
from app.report.assessment import lock_assessment
from app.report.module_scope import module_states, public_coverage, public_modules
from app.report.rubric_sections import rubric_section_copy
from app.report.schemas import (
    CriterionResultOut,
    PublicCriterionResultOut,
    PublicReportOut,
    PublicRubricSectionOut,
    PublicSoRollupRowOut,
    ReportOut,
)
from app.report.service import flags_for_check_run, report_out_for_check_run
from app.share.schemas import (
    PublicFindingDetailOut,
    PublicShareSnapshot,
    SharedReportOut,
    ShareLinkOut,
)

# backend review finding (P1, live-reproduced with 15 concurrent POSTs):
# "only one active link at a time" was previously check-then-act in the
# service layer only -- a real race a double-click or two open tabs can
# trigger. `share_link` carries a DB-level partial unique index
# (migration 0020) as the actual guarantee, but a first attempt at
# handling it with an optimistic retry loop alone still lost under real
# 15-way contention (this test's own run exhausted a 3-attempt budget
# and raised): a `SELECT ... FOR UPDATE` lock on the check_run row below
# serializes concurrent create/revoke calls for the same report instead,
# so the unique-index collision this retry loop guards against becomes
# the rare defensive fallback it was always meant to be, not the normal
# path under contention.
_MAX_CREATE_ATTEMPTS = 3


async def _lock_check_run(session: AsyncSession, check_run_id: int, instructor_id: int) -> None:
    locked = await session.scalar(
        select(CheckRun.id)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .where(CheckRun.id == check_run_id, Manuscript.instructor_id == instructor_id)
        .with_for_update()
    )
    if locked is None:
        raise NotFoundError(f"No check run with id {check_run_id}.")


def _to_out(link: ShareLink) -> ShareLinkOut:
    return ShareLinkOut(
        token=link.token,
        check_run_id=link.check_run_id,
        created_at=link.created_at,
        expires_at=link.expires_at,
    )


async def _active_link(session: AsyncSession, check_run_id: int) -> ShareLink | None:
    return await session.scalar(
        select(ShareLink).where(
            ShareLink.check_run_id == check_run_id, ShareLink.revoked_at.is_(None)
        )
    )


async def _revoke_all_active(session: AsyncSession, check_run_id: int) -> int:
    """A bulk UPDATE, not fetch-one-and-set -- self-healing against any
    duplicate-active rows a concurrent create race left behind (either
    from before migration 0020, or from the narrow window it still
    allows between the check and the commit). Returns the row count."""
    result = await session.execute(
        update(ShareLink)
        .where(ShareLink.check_run_id == check_run_id, ShareLink.revoked_at.is_(None))
        .values(revoked_at=datetime.now(UTC))
    )
    return result.rowcount


async def get_active_share_link(
    session: AsyncSession, check_run_id: int, instructor_id: int
) -> ShareLinkOut | None:
    await get_check_run(session, check_run_id, instructor_id)
    link = await _active_link(session, check_run_id)
    return _to_out(link) if link is not None else None


async def create_share_link(
    session: AsyncSession, check_run_id: int, instructor_id: int, expires_at: datetime | None
) -> ShareLinkOut:
    """Generate (or regenerate) the one active link for this report.
    Rows are never mutated in place (matches this app's own history-
    never-mutates precedent, `Rubric`/`CheckRun` versioning) -- every
    active link is revoked, then a fresh token is inserted, so a link
    that was ever live can always be audited as having existed."""
    # Ownership check + row lock, not a plain read: the plain
    # `check_run_id` parameter (an int) is used below, never an attribute
    # off the returned/locked row. A rollback after a caught
    # IntegrityError expires every ORM object on this session (SQLAlchemy's
    # default), and re-accessing an expired attribute mid-retry triggers
    # an implicit lazy-load that isn't awaited here -- a real bug this
    # test's own concurrency run caught live (`MissingGreenlet`), not a
    # hypothetical.
    await _lock_check_run(session, check_run_id, instructor_id)

    for attempt in range(_MAX_CREATE_ATTEMPTS):
        await _revoke_all_active(session, check_run_id)
        link = ShareLink(
            token=secrets.token_urlsafe(32),
            check_run_id=check_run_id,
            expires_at=expires_at,
        )
        session.add(link)
        try:
            await _record_public_details(session, link)
            await session.commit()
        except IntegrityError:
            await session.rollback()
            if attempt == _MAX_CREATE_ATTEMPTS - 1:
                raise
            continue
        await session.refresh(link)
        return _to_out(link)
    raise AssertionError("unreachable")  # loop always returns or raises


_SHARE_SNAPSHOT_EVENT = "public_report_details_recorded"


def public_detail_of(private) -> PublicFindingDetailOut:
    return PublicFindingDetailOut(
        id=private.id,
        ai_verdict_summary=private.ai_verdict_summary,
        ai_reasoning=private.ai_reasoning,
        agreement_pair=private.agreement_pair,
        passage_pair=private.passage_pair,
        p_value_comparison=private.p_value_comparison,
        citation_metadata_comparison=private.citation_metadata_comparison,
        citation_source_locator=private.citation_source_locator,
        citation_metadata_review_warning=private.citation_metadata_review_warning,
    )


async def public_finding_details(
    session: AsyncSession, run: CheckRun, assessment_revision: int
) -> list[PublicFindingDetailOut]:
    """Each finding's detail at the share-link level: the saved system
    evidence a link may show, never the instructor's own review actions.
    A share link stores these when it is made; the panel reads them live."""
    return [
        public_detail_of(private)
        for private in await finding_flag_outs(session, run, assessment_revision)
    ]


async def finding_flag_outs(session: AsyncSession, run: CheckRun, assessment_revision: int) -> list:
    """The instructor's own finding records for a check, in finding order.
    Readers that must show less (the share link, the panel) project from
    these, so every role reads the same evidence."""
    # Local import preserves the report/flag assembly dependency order.
    from app.flags.service import _to_flag_out

    manuscript = await session.get(Manuscript, run.manuscript_id)
    outs = []
    rows = (
        await session.execute(
            select(Flag, CheckResult)
            .join(
                CheckResult,
                CheckResult.id == Flag.check_result_id,
            )
            .where(CheckResult.check_run_id == run.id)
            .order_by(Flag.id)
        )
    ).all()
    for flag, result in rows:
        outs.append(
            await _to_flag_out(
                session, flag, result, manuscript, run, assessment_revision=assessment_revision
            )
        )
    return outs


async def _record_public_details(session: AsyncSession, link: ShareLink) -> None:
    run = await session.get(CheckRun, link.check_run_id)
    if run is None or run.status != CheckRunStatus.done:
        return
    saved = await lock_assessment(session, run.id)
    if saved is None:
        return
    report = await report_out_for_check_run(session, run)
    details = await public_finding_details(session, run, saved.assessment_revision)
    snapshot = PublicShareSnapshot(
        version=1,
        check_run_id=run.id,
        assessment_revision=saved.assessment_revision,
        token_sha256=hashlib.sha256(link.token.encode()).hexdigest(),
        subject=report.subject,
        integrity_modules=public_modules(report.integrity_modules),
        finding_details=details,
    )
    await write_audit_event(
        session,
        event_type=_SHARE_SNAPSHOT_EVENT,
        check_run_id=run.id,
        payload=snapshot.model_dump(mode="json"),
    )


async def _public_details(session: AsyncSession, link: ShareLink, report: ReportOut):
    digest = hashlib.sha256(link.token.encode()).hexdigest()
    rows = list(
        (
            await session.scalars(
                select(AuditLog)
                .where(
                    AuditLog.check_run_id == link.check_run_id,
                    AuditLog.event_type == _SHARE_SNAPSHOT_EVENT,
                    AuditLog.payload["token_sha256"].astext == digest,
                )
                .limit(2)
            )
        ).all()
    )
    if len(rows) != 1 or rows[0].created_at != link.created_at:
        return None, "not_recorded"
    try:
        snapshot = PublicShareSnapshot.model_validate(rows[0].payload)
    except ValidationError:
        return None, "not_recorded"
    if snapshot.check_run_id != link.check_run_id or snapshot.token_sha256 != digest:
        return None, "not_recorded"
    if snapshot.assessment_revision != report.assessment_revision:
        return None, "stale"
    return snapshot, "current"


async def revoke_share_link(session: AsyncSession, check_run_id: int, instructor_id: int) -> None:
    await get_check_run(session, check_run_id, instructor_id)
    revoked_count = await _revoke_all_active(session, check_run_id)
    if revoked_count == 0:
        await session.rollback()
        raise NotFoundError("This report has no active share link to revoke.")
    await session.commit()


def _automatic_grade_fields(row: CriterionResultOut) -> dict:
    """How an automatic grade was chosen, for the adviser. The report already
    leaves these empty once the instructor has set the grade; this checks
    again so a grade the instructor set is never shown as automatic here."""
    if row.resolution is not None:
        return {}
    return {
        "decision_basis": row.decision_basis,
        "support_caution": row.support_caution,
        "support_caution_scope": row.support_caution_scope,
        "support_check_incomplete": row.support_check_incomplete,
        "later_note": row.later_note,
        "agreeing_passes": row.agreeing_passes,
        "grading_passes": row.grading_passes,
    }


def _level_label(row: CriterionResultOut) -> str | None:
    if row.level is None:
        return None
    copy = rubric_section_copy()
    return copy[
        "level_label_recorded_before_panels" if row.resolution else "level_label_suggestion"
    ]


def _to_public_section_points(section) -> dict:
    """Points a person recorded stay `achieved_points`; the system's own
    reading is `suggested_points` with a label, so a suggestion is never
    published under the name of a recorded grade."""
    if section.rating_basis == "recorded":
        return {
            "achieved_points": section.achieved_points,
            "rating_percent": section.rating_percent,
        }
    return {
        "suggested_points": section.achieved_points,
        "suggestion_label": rubric_section_copy()["suggestion_label"]
        if section.achieved_points is not None
        else None,
    }


def _to_public_row(r: CriterionResultOut) -> PublicCriterionResultOut:
    """One criterion row as the public link shows it. The report's flat list
    and its per-rubric sections both use this, so a field kept private in
    one can never be published through the other."""
    return PublicCriterionResultOut(
        criterion_id=r.criterion_id,
        text=r.text,
        type=r.type,
        weight=r.weight,
        weight_importance=r.weight_importance,
        kind=r.kind,
        outcome=r.outcome,
        score=r.score,
        basis=r.basis,
        anchor=r.anchor,
        reasoning=r.reasoning,
        reason=r.reason,
        evidence=r.evidence,
        rule_facts=r.rule_facts,
        rule_scope_unconfirmed=r.rule_scope_unconfirmed,
        # V-069 AC5: the level IS the judgment for this row
        # (owner-approved treatment) -- deliberately published,
        # same reasoning BUG-052 already applied to
        # rubric_needs_review below.
        level=r.level,
        # V-069 (UX review finding, live-reproduced): the bare
        # FACT of being resolved is safe to publish even though
        # the private reasoning (`r.resolution`) isn't -- without
        # this, the public row had no way to tell "AI-graded" from
        # "instructor resolved this by hand," and fell back to
        # showing the AI's own superseded evidence as if it were
        # final.
        resolved=r.resolution is not None,
        level_label=_level_label(r),
        **_automatic_grade_fields(r),
    )


def _public_so_rollup(report: ReportOut) -> list[PublicSoRollupRowOut]:
    """The Student Outcome roll-up without set, outcome or rubric ids. A set
    is named by its place in the roll-up, an outcome by its code."""
    set_positions: dict[int, int] = {}
    for row in report.so_rollup:
        set_positions.setdefault(row.so_set_id, len(set_positions))
    return [
        # Named field by field, like the rubric sections below.
        PublicSoRollupRowOut(
            set_position=set_positions[row.so_set_id],
            so_set_title=row.so_set_title,
            code=row.code,
            title=row.title,
            achieved_points=row.achieved_points,
            max_points=row.max_points,
            rating_percent=row.rating_percent,
            rating_percent_label=row.rating_percent_label,
            rating_basis=row.rating_basis,
            rating_basis_label=row.rating_basis_label,
            n_criteria=row.n_criteria,
            n_shared_criteria=row.n_shared_criteria,
            n_decided=row.n_decided,
            n_confirmed=row.n_confirmed,
            n_levelled=row.n_levelled,
            contributing_rubrics=row.contributing_rubrics,
            reported_only_note=row.reported_only_note,
            pending_presentation_points=row.pending_presentation_points,
        )
        for row in report.so_rollup
    ]


def public_report(report: ReportOut) -> PublicReportOut:
    """The share link's projection of a report, for other read-only
    audiences that must see no more than a share link does."""
    return _to_public_report(report)


def _to_public_report(report: ReportOut) -> PublicReportOut:
    """BUG-044 fix: an explicit field-by-field projection, not a reuse of
    `ReportOut` or a blind `.model_dump()` reconstruction — every field
    below is a deliberate choice, so a future field added to `ReportOut`
    is invisible here until someone decides it belongs. `resolution`
    (per-criterion) and `previous_status`/`previous_composite_score`/
    `pending_review_count` (report-level) are the fields this function
    is the reason don't appear -- see `PublicReportOut`'s own docstring
    for why each was excluded. `integrity_check_status` (BUG-125) is the
    newest such exclusion. The public view carries only the boolean fact
    that assessment is incomplete, not the private per-check details."""
    return PublicReportOut(
        check_run_id=report.check_run_id,
        assessment_revision=report.assessment_revision,
        manuscript_group_label=report.manuscript_group_label,
        manuscript_original_filename=report.manuscript_original_filename,
        rubric_title=report.rubric_title,
        status=report.status,
        composite_score=report.composite_score,
        thresholds=report.thresholds,
        reason=report.reason,
        flag_deduction=report.flag_deduction,
        unresolved_high_flag_count=report.unresolved_high_flag_count,
        llm_mode=report.llm_mode,
        results=[_to_public_row(r) for r in report.results],
        rubric_sections=[
            # Named field by field, like the report itself: a field added to
            # the instructor's section later is not published until chosen.
            PublicRubricSectionOut(
                title=section.title,
                kind=section.kind,
                position=section.position,
                counts_toward_readiness=section.counts_toward_readiness,
                max_points=section.max_points,
                **_to_public_section_points(section),
                rating_basis=section.rating_basis,
                rating_basis_label=section.rating_basis_label,
                # Aggregates only: the mean, how many sheets it comes from
                # and the pass-mark result. Never an individual sheet.
                panel_points=section.panel_points,
                panel_max_points=section.panel_max_points,
                panel_sheets=section.panel_sheets,
                panel_assigned=section.panel_assigned,
                panel_state=section.panel_state,
                pass_mark=section.pass_mark,
                meets_pass_mark=section.meets_pass_mark,
                n_decided=section.n_decided,
                n_levelled=section.n_levelled,
                pending_presentation_points=section.pending_presentation_points,
                n_presentation_criteria=section.n_presentation_criteria,
                is_current=section.is_current,
                needs_review=section.needs_review,
                criteria=[_to_public_row(r) for r in section.criteria],
            )
            for section in report.rubric_sections
        ],
        readiness_basis=report.readiness_basis,
        so_rollup=_public_so_rollup(report),
        so_untagged_criteria=report.so_untagged_criteria,
        so_rollup_note=report.so_rollup_note,
        so_tags_refreshed_note=report.so_tags_refreshed_note,
        decision=report.decision,
        decided_at=report.decided_at,
        decision_note=report.decision_note,
        result_record=report.result_record,
        panel_assigned=report.panel_assigned,
        panel_submitted=report.panel_submitted,
        system_reading_note=report.system_reading_note,
        rubric_is_current=report.rubric_is_current,
        # BUG-052: deliberately published -- the adviser needs to know the
        # measuring instrument was flagged too, not just the instructor.
        rubric_needs_review=report.rubric_needs_review,
        rubric_parse_issues=report.rubric_parse_issues,
        # V-069 AC2/AC5: the rubric's own RATING, same transcription-only
        # treatment as the instructor's own report view.
        levelled_rating=report.levelled_rating,
        originality_scope=report.originality_scope,
        statistical_check_scope=report.statistical_check_scope,
        assessment_incomplete=bool(report.integrity_check_status),
        integrity_coverage=public_coverage(report.integrity_check_status or []),
        historical_citation_title_unverified=report.historical_citation_title_unverified,
        historical_native_math_unverified=report.historical_native_math_unverified,
        semantic_support_unverified=report.historical_semantic_support_unverified,
    )


async def get_shared_report(session: AsyncSession, token: str) -> SharedReportOut:
    """The public, unauthenticated read (screen 4l) -- the token IS the
    authorization; no instructor_id anywhere in this path. Distinguishes
    "never existed" (404) from "existed, but was revoked/expired" (410)
    so a revoked link's own visitor sees an honest message, not an
    ambiguous "wrong URL" one (AC)."""
    link = await session.get(ShareLink, token)
    if link is None:
        raise NotFoundError("This link doesn't exist.")
    if link.revoked_at is not None:
        raise GoneError("This link has been turned off by the instructor.")
    if link.expires_at is not None and link.expires_at <= datetime.now(UTC):
        raise GoneError("This link has expired.")

    check_run = await session.get(CheckRun, link.check_run_id)
    if check_run is None:
        raise NotFoundError("This link doesn't exist.")

    await lock_assessment(session, check_run.id)
    report: ReportOut = await report_out_for_check_run(session, check_run)
    flags = await flags_for_check_run(session, check_run.id)
    snapshot, state = await _public_details(session, link, report)
    public = _to_public_report(report)
    # Anyone holding the link sees the recorder's role, not a person's name,
    # and how many sheets were missing, not whose.
    if public.result_record is not None:
        public.result_record = public.result_record.model_copy(
            update={"recorded_by_name": None, "missing_sheets": None}
        )
    if snapshot is not None:
        public.subject = snapshot.subject
        # Filtered again on read: links saved before a field was withheld
        # still hold it in their snapshot.
        public.integrity_modules = public_modules(snapshot.integrity_modules)
    else:
        # Without saved detail the link still says whether each check ran,
        # from the live report, and nothing more in this report: no counts,
        # pairs or quotes.
        public.integrity_modules = module_states(report.integrity_modules)
    # Recheck after every asynchronous projection; revocation can win in flight.
    from app.report.evidence_service import authorize_evidence_run

    current_run = await authorize_evidence_run(session, token=token)
    if current_run.id != check_run.id:
        raise NotFoundError("This link doesn't exist.")
    return SharedReportOut(
        report=public,
        flags=flags,
        finding_details=snapshot.finding_details if snapshot else [],
        detail_snapshot=state,
    )
