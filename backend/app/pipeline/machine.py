"""The check-run state machine (ENGINEERING.md §4).

`run_check_run` is the single entry point: given a `CheckRun` row in ANY
non-terminal status, it walks every remaining stage in one call (queued
-> ingesting -> structural -> semantic -> integrity -> aggregating ->
done), stopping only on a terminal failure or a `PipelineBlockedError`
(explicit quota wait or unfinished ingestion; legacy stored blocks remain
resumable). Terminal semantic service outages instead retain an honest partial
assessment for instructor review (D-015). Every stage's own work is idempotent: it queries already-
persisted `check_result` rows and skips criteria that already have one,
so calling this again after a crash (or a block clears) resumes exactly
where it left off — no duplicate LLM calls for completed work (ticket
AC).
"""

import asyncio
import copy
import importlib
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app import messages
from app.archive.service import withdraw_manuscript_if_orphaned
from app.audit.service import write_audit_event
from app.checks.agreement.service import (
    existing_internal_agreement_result,
    run_internal_agreement_check,
)
from app.checks.citations.verify import (
    existing_citation_integrity_result,
    run_citation_integrity_check,
)
from app.checks.consistency import SemanticPartialUnavailable, run_semantic_checks_with_consistency
from app.checks.explanation import explain_check_run
from app.checks.reuse.service import (
    existing_originality_reuse_result,
    run_originality_reuse_check,
)
from app.checks.router import RouteDecision, apply_routing, decode_routing_plan, route_criteria
from app.checks.rules.context import build_rule_context
from app.checks.semantic import record_ungraded
from app.checks.source_quality import (
    SOURCE_READING_ORDER_UNRESOLVED,
    readable_pages_copy,
    unread_pages_detail,
)
from app.checks.structural import run_structural_check
from app.config import Settings, get_settings
from app.errors import ApiDownError, FileMalformedError, QuotaExhaustedError
from app.external.http import build_http_client
from app.ingest.analytical_source import bind_analytical_source
from app.ingest.patterns import load_patterns
from app.ingest.service import load_raw_store_async
from app.llm import get_llm_client_for
from app.llm.base import LLMClient
from app.llm.queue import next_reset_for
from app.llm.resolution import AIUnavailableError, RunLLMClient
from app.models.audit import AuditLog
from app.models.citation import Citation
from app.models.enums import CheckKind, CheckRunStatus, IngestStatus, ResultOutcome
from app.models.manuscript import Manuscript
from app.models.run import CheckResult, CheckRun, ReadinessReport
from app.pipeline.applied_rubrics import applied_rubrics, paper_criteria
from app.pipeline.guards import try_guard
from app.report.ai_suggestion import skipped_message
from app.report.service import aggregate_and_score

_logger = logging.getLogger(__name__)

_STAGE_AFTER: dict[CheckRunStatus, CheckRunStatus] = {
    CheckRunStatus.queued: CheckRunStatus.ingesting,
    CheckRunStatus.ingesting: CheckRunStatus.structural,
    CheckRunStatus.structural: CheckRunStatus.semantic,
    CheckRunStatus.semantic: CheckRunStatus.integrity,
    CheckRunStatus.integrity: CheckRunStatus.aggregating,
    CheckRunStatus.aggregating: CheckRunStatus.done,
}

_INTEGRITY_STAGE_NOTE = (
    "Internal agreement, citation integrity, statistical forensics, and originality/reuse "
    "processing finished. Open the report for each check's findings "
    "and assessment limits; a finished stage does not mean every check was assessed."
)


ClaimToken = Callable[[], Awaitable[datetime]]


async def _assert_claim_owner(
    session: AsyncSession, run_id: int, settings: Settings, claim_token: ClaimToken | None
) -> None:
    if claim_token is None:
        return
    # Scalar columns retain dirty stage metadata until ownership is established.
    try:
        with session.no_autoflush:
            row = (
                await session.execute(
                    select(CheckRun.claimed_at, func.clock_timestamp())
                    .where(CheckRun.id == run_id)
                    .with_for_update(nowait=True, key_share=True)
                )
            ).one_or_none()
            token = await claim_token()
            if (
                row is None
                or row.claimed_at != token
                or token < row[1] - timedelta(seconds=settings.pipeline_claim_stale_seconds)
            ):
                raise ClaimLost
    except DBAPIError as exc:
        raise ClaimYield from exc


async def _commit_owned(
    session: AsyncSession, run_id: int, settings: Settings, claim_token: ClaimToken | None
) -> None:
    if claim_token is None:
        await session.commit()
        return
    try:
        async with asyncio.timeout(settings.pipeline_coordination_timeout_seconds):
            with session.no_autoflush:
                if not await try_guard(session, settings):
                    raise ClaimYield
                await _assert_claim_owner(session, run_id, settings, claim_token)
            # No module, corpus lock or external work after this final check.
            await session.commit()
    except (DBAPIError, TimeoutError) as exc:
        raise ClaimYield from exc


async def _finish_cancel_if_requested(
    session: AsyncSession,
    check_run: CheckRun,
    *,
    settings: Settings | None = None,
    claim_token: ClaimToken | None = None,
) -> bool:
    """Stop at a persistence boundary without presenting partial work as done.

    The cancellation API writes only `cancel_requested_at` for an active run.
    Refreshing that separate column prevents a concurrent request from being
    lost when this worker commits its own stage transition.
    """
    settings = settings or get_settings()
    await _assert_claim_owner(session, check_run.id, settings, claim_token)
    locked = await session.scalar(
        select(CheckRun)
        .where(CheckRun.id == check_run.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if locked is None:
        return True
    check_run = locked
    if check_run.status == CheckRunStatus.cancelled:
        return True
    if check_run.cancel_requested_at is None:
        await _commit_owned(session, check_run.id, settings, claim_token)
        return False

    current_stage = check_run.status
    stages = (check_run.stage_status or {}).get("stages", {})
    stage_detail = stages.get(current_stage.value, {}) if isinstance(stages, dict) else {}
    current_stage_finished = isinstance(stage_detail, dict) and stage_detail.get("status") == "done"
    if current_stage == CheckRunStatus.queued:
        stopped_before = CheckRunStatus.ingesting.value
    elif current_stage_finished and current_stage in _STAGE_AFTER:
        stopped_before = _STAGE_AFTER[current_stage].value
    else:
        stopped_before = current_stage.value
    # Aggregation may have created a report in the same interval in which the
    # instructor requested cancellation. Keep intermediate results and every
    # audit row, but never leave a terminal report reachable for a cancelled
    # run (V-071 AC12: a half-run must not look complete).
    await session.execute(
        delete(ReadinessReport).where(ReadinessReport.check_run_id == check_run.id)
    )
    check_run.status = CheckRunStatus.cancelled
    check_run.finished_at = datetime.now(UTC)
    status = dict(check_run.stage_status or {})
    status["cancellation"] = {
        "status": "cancelled",
        "requested_at": check_run.cancel_requested_at.isoformat(),
        "stopped_before": stopped_before,
    }
    check_run.stage_status = status
    await write_audit_event(
        session,
        event_type="check_run_cancelled",
        check_run_id=check_run.id,
        payload={"stopped_before": stopped_before},
    )
    # BUG-178 (ticket routed this to the owner; decided here per the
    # standing "work autonomously, document reasoning" instruction, not
    # improvised silently -- ground rule 4 still applies, so the reasoning
    # is recorded here, in the ticket's own Fix-implemented section, and
    # in STATE.md, not just this comment). The reuse write-back happens
    # INSIDE the integrity stage, before that stage's own cancellation
    # boundary (this function's own docstring doesn't cover it) -- a
    # cancel landing at or past `integrity` may already have added this
    # manuscript to the shared cross-instructor originality corpus
    # (BUG-050 Branch B), with nothing until now withdrawing it. Chose
    # "cancel withdraws the write-back" over the ticket's other named
    # option ("cancel is documented as not withdrawing it, purge offered
    # at that moment") because the proven failure mode is a false
    # accusation against a LATER, unrelated instructor's genuine
    # submission -- charter judgment 1's precision-over-recall bias
    # applies directly, and putting the burden of remembering a purge on
    # the instructor who already cancelled and moved on is the weaker of
    # the two designs. The actual withdrawal logic (safety guard against
    # destroying a DIFFERENT run's legitimate data, and the advisory lock
    # closing a real concurrent-write race backend review found in this
    # fix's first draft) is shared with `pipeline.service.cancel_check_
    # run`'s own cancellation-finalization path -- see `archive.service.
    # withdraw_manuscript_if_orphaned`'s own docstring for the full
    # reasoning, not duplicated here.
    if await withdraw_manuscript_if_orphaned(
        session,
        manuscript_id=check_run.manuscript_id,
        check_run_id=check_run.id,
        reached_integrity=current_stage
        not in (
            CheckRunStatus.queued,
            CheckRunStatus.ingesting,
            CheckRunStatus.structural,
            CheckRunStatus.semantic,
        ),
    ):
        await write_audit_event(
            session,
            event_type="manuscript_withdrawn_from_corpus",
            check_run_id=check_run.id,
            manuscript_id=check_run.manuscript_id,
            payload={"reason": "cancelled_after_reuse_write_back"},
        )
    await _commit_owned(session, check_run.id, settings, claim_token)
    return True


class CancellationAccepted(Exception):
    """Internal control flow after a persisted terminal cancellation."""


class ClaimLost(Exception):
    """Internal control flow (BUG-144, backend review follow-up finding):
    raised when `heartbeat()` reports the claim was reassigned to another
    driver -- this one made no progress for `pipeline_claim_stale_seconds`
    and someone else now legitimately owns the run. Same "another driver
    already has this, stop silently" shape as `CancellationAccepted`, NOT
    a real failure: without this, the original finding was that a lost
    heartbeat was silently swallowed (its `None` return discarded) and the
    stale holder kept right on working, which the fencing-token release
    logic alone does not prevent -- it only stops the stale holder's
    eventual cleanup from stealing the claim BACK, not the wasted/
    colliding work it does in between."""


class ClaimYield(ClaimLost):
    """Coordination contention: roll back and yield without claiming theft."""


CancellationBoundary = Callable[[], Awaitable[None]]
# BUG-144: same shape as `CancellationBoundary`, distinct name -- a
# zero-arg async callback, but for claim-refresh rather than cancellation.
# Raises `ClaimLost` if the claim was reassigned (see `ClaimLost` above).
Heartbeat = Callable[[], Awaitable[None]]


async def _transition_after_boundary(
    session: AsyncSession,
    check_run: CheckRun,
    completed_stage: CheckRunStatus,
    settings: Settings,
    *,
    claim_token: ClaimToken | None = None,
) -> bool:
    """Persist one safe unit, then atomically advance only if not cancelled.

    The conditional UPDATE is the database winner for the completion/cancel
    race. A request timestamp written first prevents the next stage (including
    terminal DONE) from being entered. A terminal transition written first
    makes the cancellation endpoint return Conflict without persisting a
    misleading request.
    """
    await _assert_claim_owner(session, check_run.id, settings, claim_token)
    await _commit_owned(session, check_run.id, settings, claim_token)
    if await _finish_cancel_if_requested(
        session, check_run, settings=settings, claim_token=claim_token
    ):
        return False
    # BUG-181: checked at the SAME stage-boundary checkpoint cancellation
    # already uses, so no new call site is needed anywhere else. Cancellation
    # is checked first -- an instructor's own request always takes priority
    # over a system-triggered deadline stop. `started_at` is unset only for
    # a run that hasn't left `queued` yet (BUG-032 edge case, `func.
    # coalesce` sets it on the first real transition below); nothing to
    # bound before real work has begun.
    if check_run.started_at is not None:
        elapsed = (datetime.now(UTC) - check_run.started_at).total_seconds()
        if elapsed > settings.pipeline_run_deadline_seconds:
            raise TerminalFailure(
                "run_deadline_exceeded",
                f"This check has been running for over "
                f"{settings.pipeline_run_deadline_seconds / 60:.0f} minutes and was "
                "stopped so it doesn't hold up every other queued check. Start a "
                "new check when you're ready to try again.",
            )

    next_stage = _STAGE_AFTER[completed_stage]
    values: dict[str, Any] = {"status": next_stage}
    now = datetime.now(UTC)
    if completed_stage == CheckRunStatus.queued:
        values["started_at"] = func.coalesce(CheckRun.started_at, now)
    if next_stage == CheckRunStatus.done:
        values["finished_at"] = now

    await _assert_claim_owner(session, check_run.id, settings, claim_token)
    advanced = (
        await session.execute(
            update(CheckRun)
            .where(
                CheckRun.id == check_run.id,
                CheckRun.status == completed_stage,
                CheckRun.cancel_requested_at.is_(None),
            )
            .values(**values)
            .returning(CheckRun.id)
        )
    ).first()
    if advanced is None:
        await session.refresh(check_run)
        if check_run.cancel_requested_at is not None:
            await _finish_cancel_if_requested(
                session, check_run, settings=settings, claim_token=claim_token
            )
        return False

    await _commit_owned(session, check_run.id, settings, claim_token)
    await session.refresh(check_run)
    return True


async def _exception_target_if_not_cancelled(
    session: AsyncSession,
    check_run: CheckRun,
    *,
    settings: Settings | None = None,
    claim_token: ClaimToken | None = None,
) -> CheckRun | None:
    """Lock the run after an exception and honor the terminal-state winner.

    A cancellation request may commit while a stage is unwinding through an
    exception. Roll back that stage's unsafe unit, then hold the row lock until
    cancellation is finalized or the failure/blocked state is persisted. This
    prevents every exception exit from overwriting an accepted instructor stop.
    """
    check_run_id = check_run.id
    await session.rollback()
    settings = settings or get_settings()
    await _assert_claim_owner(session, check_run_id, settings, claim_token)
    locked = await session.scalar(
        select(CheckRun)
        .where(CheckRun.id == check_run_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if locked is None:
        return None
    if locked.status == CheckRunStatus.cancelled:
        await session.rollback()
        return None
    if locked.cancel_requested_at is not None:
        await _finish_cancel_if_requested(
            session, locked, settings=settings, claim_token=claim_token
        )
        return None
    if locked.status not in _STAGE_AFTER:
        await session.rollback()
        return None
    return locked


@dataclass(frozen=True)
class StageBlock:
    """Why a run is PARKED (not failed) and when it's worth retrying —
    D-001's resumability requirement, applied to both quota exhaustion
    (a precise reset time) and a transient api_down (a fixed backoff,
    since there's no equivalent precise "back online at" signal)."""

    code: str
    message: str
    resume_at: datetime | None


class PipelineBlockedError(Exception):
    def __init__(self, block: StageBlock):
        super().__init__(block.message)
        self.block = block


class TerminalFailure(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _stage_status_copy(check_run: CheckRun) -> dict[str, Any]:
    """A DEEP copy of the current stage_status, safe to mutate freely.

    Critical: SQLAlchemy's plain (non-Mutable-tracked) JSONB column skips
    the UPDATE on commit if the newly-assigned value compares `==` equal
    to the value it already holds — a real bug found live (V-018's
    Playwright smoke test): mutating `check_run.stage_status` IN PLACE
    before reassigning made the "old" and "new" values equal by content
    (they were the same object plus a copy of it), so every stage after
    the first silently failed to persist even though `check_run.status`
    kept advancing correctly and every check_result was saved. Copying
    BEFORE mutating keeps the ORM-tracked original genuinely different
    from the new value, so the dirty-flag fires and the UPDATE ships.
    """
    current = check_run.stage_status
    return {"stages": {}} if current is None else copy.deepcopy(current)


def _record_stage(check_run: CheckRun, stage: CheckRunStatus, **fields: Any) -> None:
    status = _stage_status_copy(check_run)
    stages = status.setdefault("stages", {})
    entry = stages.setdefault(stage.value, {})
    entry.update(fields)
    status.pop("blocked", None)
    check_run.stage_status = status


def _record_blocked(check_run: CheckRun, block: StageBlock) -> None:
    status = _stage_status_copy(check_run)
    status["blocked"] = {
        "code": block.code,
        "message": block.message,
        "resume_at": block.resume_at.isoformat() if block.resume_at else None,
    }
    check_run.stage_status = status


def _record_failed(check_run: CheckRun, code: str, message: str) -> None:
    status = _stage_status_copy(check_run)
    status["failed"] = {"code": code, "message": message}
    check_run.stage_status = status


def blocked_info(check_run: CheckRun) -> dict[str, Any] | None:
    return (check_run.stage_status or {}).get("blocked")


def is_blocked(check_run: CheckRun, *, now: datetime | None = None) -> bool:
    block = blocked_info(check_run)
    if block is None:
        return False
    resume_at = block.get("resume_at")
    if resume_at is None:
        return True  # no known resume time (e.g. still ingesting) — never auto-poll-ready
    now = now or datetime.now(UTC)
    return datetime.fromisoformat(resume_at) > now


async def _existing_result_criterion_ids(session: AsyncSession, check_run_id: int) -> set[int]:
    ids = await session.scalars(
        select(CheckResult.criterion_id).where(CheckResult.check_run_id == check_run_id)
    )
    return {i for i in ids if i is not None}


async def _routed_decisions(
    session: AsyncSession, check_run: CheckRun, criteria: list[Any]
) -> list[RouteDecision]:
    """Publish a fresh plan once, then preserve it across worker/code restarts."""
    plans = list(
        await session.scalars(
            select(AuditLog)
            .where(
                AuditLog.check_run_id == check_run.id, AuditLog.event_type == "criterion_routing"
            )
            .order_by(AuditLog.id)
        )
    )
    existing = await _existing_result_criterion_ids(session, check_run.id)
    if plans:
        try:
            decoded = [
                decode_routing_plan(plan.payload, {criterion.id for criterion in criteria})
                for plan in plans
            ]
            decisions = decoded[0]
            terminal_ids = {decision.criterion_id for decision in decisions if decision.unroutable}
            terminal_rows = (
                list(
                    await session.scalars(
                        select(CheckResult)
                        .where(
                            CheckResult.check_run_id == check_run.id,
                            CheckResult.criterion_id.in_(terminal_ids),
                        )
                        .execution_options(populate_existing=True)
                    )
                )
                if terminal_ids
                else []
            )
            valid_terminal_ids = {
                row.criterion_id
                for row in terminal_rows
                if row.kind == CheckKind.semantic
                and row.outcome == ResultOutcome.not_applicable
                and row.score is None
            }
            if any(plan != decisions for plan in decoded[1:]) or valid_terminal_ids != terminal_ids:
                raise ValueError("The saved routing state is inconsistent.")
        except ValueError as exc:
            raise TerminalFailure(
                "evaluation_plan_unavailable", messages.EVALUATION_PLAN_UNAVAILABLE
            ) from exc
        return decisions
    if existing or check_run.status != CheckRunStatus.structural:
        raise TerminalFailure("evaluation_plan_unavailable", messages.EVALUATION_PLAN_UNAVAILABLE)
    decisions = route_criteria(criteria)
    await apply_routing(session, check_run.id, decisions)
    return decisions


async def _run_ingesting_stage(check_run: CheckRun, manuscript: Manuscript) -> None:
    if manuscript.ingest_status == IngestStatus.failed:
        raise TerminalFailure(
            "file_malformed", "The manuscript failed ingestion and cannot be checked."
        )
    if manuscript.ingest_status != IngestStatus.done:
        # Ingestion normally completes synchronously at upload time
        # (V-004/V-008); this guards the (currently theoretical) case of
        # a check requested before it finished.
        raise PipelineBlockedError(
            StageBlock(
                code="ingesting", message="Manuscript is still being ingested.", resume_at=None
            )
        )
    _record_stage(check_run, CheckRunStatus.ingesting, status="done")


async def _run_structural_stage(
    session: AsyncSession,
    check_run: CheckRun,
    criteria_by_id: dict[int, Any],
    decisions: list[RouteDecision],
    settings: Settings,
    manuscript: Manuscript,
) -> None:
    structural_decisions = [
        d for d in decisions if d.kind == CheckKind.structural and not d.unroutable
    ]
    done_ids = await _existing_result_criterion_ids(session, check_run.id)
    pending = [d for d in structural_decisions if d.criterion_id not in done_ids]
    if pending:
        ctx = await build_rule_context(session, manuscript, settings)
        for decision in pending:
            criterion = criteria_by_id[decision.criterion_id]
            await run_structural_check(
                session, check_run.id, criterion, criterion.id, decision, ctx
            )
    _record_stage(
        check_run, CheckRunStatus.structural, status="done", n_criteria=len(structural_decisions)
    )


async def _run_semantic_stage(
    session: AsyncSession,
    check_run: CheckRun,
    criteria_by_id: dict[int, Any],
    decisions: list[RouteDecision],
    settings: Settings,
    manuscript: Manuscript,
    llm: LLMClient,
    cancellation_boundary: CancellationBoundary,
) -> None:
    semantic_criterion_ids = [
        d.criterion_id for d in decisions if d.kind == CheckKind.semantic and not d.unroutable
    ]
    done_ids = await _existing_result_criterion_ids(session, check_run.id)
    pending = [criteria_by_id[cid] for cid in semantic_criterion_ids if cid not in done_ids]
    if pending:
        extraction = await load_raw_store_async(settings, manuscript.id)
        extraction = bind_analytical_source(extraction, manuscript.content_hash)
        try:
            # One rubric at a time, never one mixed list: a rubric's batches,
            # and so its prompts, are then the same whether it is checked
            # alone or beside others, and grading already paid for is read
            # from the response cache instead of being bought again (D-040).
            for rubric_pending in _grouped_by_rubric(pending):
                await run_semantic_checks_with_consistency(
                    session,
                    check_run.id,
                    rubric_pending,
                    extraction,
                    llm,
                    settings,
                    cancellation_boundary,
                )
        except QuotaExhaustedError as exc:
            # AVAILABILITY FLOOR (V-050): the day's AI budget resets at
            # midnight Pacific, which can be AFTER the defense. Parking the
            # run here means the instructor gets nothing at all, so instead
            # the run FINISHES: everything deterministic is already done, and
            # the criteria the AI never reached are handed to the instructor
            # as an honest `quota_exhausted` state (never a pass, never a
            # guess — charter rules 1 and 9). Re-running later fills the AI
            # grades in for free, since completed criteria are skipped and
            # cached responses cost no quota (D-011).
            if not settings.pipeline_degrade_on_quota:
                raise PipelineBlockedError(
                    StageBlock(
                        code="quota_exhausted",
                        message=str(exc),
                        resume_at=next_reset_for(settings.llm_quota_reset_timezone),
                    )
                ) from exc
            ungraded = await _degrade_pending_semantic(
                session,
                check_run,
                criteria_by_id,
                semantic_criterion_ids,
                outcome=ResultOutcome.quota_exhausted,
                reason=settings.pipeline_quota_degraded_reason,
            )
            # Structured, not a freeform note: the frontend renders this
            # instructor-facing (screen 4g), and a raw exception string
            # embedded in a note could say anything — a real charter-9
            # honesty risk (V-055 review). `degraded_count`/`degraded_code`
            # are only set on an actual degradation, never on a clean run.
            stage_fields: dict[str, Any] = {
                "status": "done",
                "n_criteria": len(semantic_criterion_ids),
            }
            if ungraded > 0:
                stage_fields["degraded_count"] = ungraded
                stage_fields["degraded_code"] = "quota_exhausted"
            _record_stage(check_run, CheckRunStatus.semantic, **stage_fields)
            return
        except AIUnavailableError as exc:
            await cancellation_boundary()
            reason = (
                settings.pipeline_ai_key_rejected_degraded_reason
                if exc.cause == "ai_key_rejected"
                else settings.pipeline_ai_not_configured_degraded_reason
            )
            ungraded = await _degrade_pending_semantic(
                session,
                check_run,
                criteria_by_id,
                semantic_criterion_ids,
                outcome=ResultOutcome.unverifiable,
                reason=reason,
                commit=False,
                cause=exc.cause,
            )
            stage_fields = {"status": "done", "n_criteria": len(semantic_criterion_ids)}
            if ungraded > 0:
                stage_fields.update(degraded_count=ungraded, degraded_code=exc.cause)
            _record_stage(check_run, CheckRunStatus.semantic, **stage_fields)
            return
        except ApiDownError as exc:
            # The existing owned stage transition publishes these pending rows
            # and their progress metadata together. No per-row commit may escape
            # the cancellation/claim boundary on this availability-floor path.
            await cancellation_boundary()
            if isinstance(exc, SemanticPartialUnavailable):
                for result in exc.results:
                    session.add(
                        CheckResult(
                            check_run_id=check_run.id,
                            criterion_id=result.criterion.id,
                            kind=CheckKind.semantic,
                            outcome=result.outcome,
                            score=result.detail.get("score"),
                            detail={
                                key: value for key, value in result.detail.items() if key != "score"
                            },
                        )
                    )
                # The pending-ID query must include these same-transaction rows.
                await session.flush()
            await _degrade_pending_semantic(
                session,
                check_run,
                criteria_by_id,
                semantic_criterion_ids,
                outcome=ResultOutcome.api_down,
                reason=settings.pipeline_api_down_degraded_reason,
                commit=False,
            )
            # Includes source-bound partial API records queued by the semantic
            # cohort, as well as untouched criteria filled by the outage floor.
            unavailable = len(
                list(
                    await session.scalars(
                        select(CheckResult.id).where(
                            CheckResult.check_run_id == check_run.id,
                            CheckResult.kind == CheckKind.semantic,
                            CheckResult.criterion_id.in_(semantic_criterion_ids),
                            CheckResult.outcome == ResultOutcome.api_down,
                        )
                    )
                )
            )
            stage_fields = {"status": "done", "n_criteria": len(semantic_criterion_ids)}
            if unavailable > 0:
                stage_fields.update(degraded_count=unavailable, degraded_code="api_down")
            _record_stage(check_run, CheckRunStatus.semantic, **stage_fields)
            return
    _record_stage(
        check_run, CheckRunStatus.semantic, status="done", n_criteria=len(semantic_criterion_ids)
    )


async def _explain_levels(
    session: AsyncSession,
    check_run: CheckRun,
    criteria_by_id: dict[int, Any],
    settings: Settings,
    llm: LLMClient,
    manuscript: Manuscript | None,
    cancellation_boundary: CancellationBoundary,
) -> None:
    """Explains each automatic level once every grade is final (V-102). Runs
    before the scores are aggregated but never changes one: whatever happens
    here, the check goes on to finish with the grades it already has."""
    from app.pipeline.service import remaining_calls_today

    async def remaining_calls() -> int | None:
        # Fixture answers spend no quota, so there is nothing to save.
        if manuscript is None or settings.veridical_fake_llm:
            return None
        remaining, _limit = await remaining_calls_today(session, settings, manuscript.instructor_id)
        return remaining

    summary = await explain_check_run(
        session,
        check_run.id,
        criteria_by_id,
        llm,
        settings,
        remaining_calls=remaining_calls,
        before_call=cancellation_boundary,
    )
    if summary is not None:
        summary["message"] = skipped_message(summary["code"])
        _record_stage(check_run, CheckRunStatus.aggregating, explanations=summary)


def _grouped_by_rubric(criteria: list[Any]) -> list[list[Any]]:
    """Splits criteria into one list per rubric, keeping the order given
    (rubrics in the order applied, each rubric's criteria by position)."""
    groups: dict[Any, list[Any]] = {}
    for criterion in criteria:
        groups.setdefault(getattr(criterion, "rubric_id", None), []).append(criterion)
    return list(groups.values())


async def _degrade_pending_semantic(
    session: AsyncSession,
    check_run: CheckRun,
    criteria_by_id: dict[int, Any],
    semantic_criterion_ids: list[int],
    *,
    outcome: ResultOutcome,
    reason: str,
    commit: bool = True,
    cause: str | None = None,
) -> int:
    """Write an honest non-verdict for every semantic criterion still without
    a result. Re-queried (not reused) because the grading pass may have
    persisted some results before availability failed — those keep their real
    AI grades."""
    done_ids = await _existing_result_criterion_ids(session, check_run.id)
    pending = [criteria_by_id[cid] for cid in semantic_criterion_ids if cid not in done_ids]
    await record_ungraded(
        session,
        check_run.id,
        pending,
        outcome=outcome,
        reason=reason,
        commit=commit,
        **({"cause": cause} if cause is not None else {}),
    )
    return len(pending)


def _may_lack_unread_note(result: CheckResult | None) -> bool:
    detail = (result.detail or {}) if result is not None else {}
    return (
        result is not None
        and isinstance(detail, dict)
        and "unread_pages" not in detail
        and detail.get("coverage_reason") != SOURCE_READING_ORDER_UNRESOLVED
    )


async def _record_unread_pages(
    session: AsyncSession,
    check_run_id: int,
    result: CheckResult,
    pages: list[int],
    max_unread_ratio: float | None = None,
) -> None:
    """Records the pages an integrity check left unread. A check that did not
    read every page never reports the manuscript as passed; its flags stand."""
    if not pages:
        return
    detail = result.detail or {}
    result.detail = {**detail, **unread_pages_detail(pages, detail)}
    if result.outcome == ResultOutcome.passed:
        result.outcome = ResultOutcome.escalated
    await write_audit_event(
        session,
        event_type=f"{result.kind.value}_source_scope_recorded",
        check_run_id=check_run_id,
        # The bar in effect, so a past result stays explainable after either
        # unread-page setting changes (BUG-621).
        payload={
            "unread_pages": pages,
            "outcome": result.outcome.value,
            "unread_pages_max_ratio": max_unread_ratio,
        },
    )
    await session.commit()


async def _run_integrity_stage(
    session: AsyncSession,
    check_run: CheckRun,
    manuscript: Manuscript,
    settings: Settings,
    llm: LLMClient,
    cancellation_boundary: CancellationBoundary,
) -> None:
    """F4 (internal agreement, V-034/V-035), F5 (citation integrity,
    V-027/V-028/V-029/V-030), F6 (statistical forensics, V-031/V-032/
    V-033), and F7 (originality/reuse, V-036/V-037) all run for real."""
    # Imported here, not at module load: F6's statistics libraries (statcheck
    # pulls in pandas and scipy.stats, ~80 MiB) would otherwise sit in every
    # idle server process before any check has run (BUG-532). The first import
    # costs ~0.7 CPU-s, so it runs in a thread and the API keeps answering.
    forensics = await asyncio.to_thread(importlib.import_module, "app.checks.forensics.service")
    existing_statistical_forensics_result = forensics.existing_statistical_forensics_result
    run_statistical_forensics_check = forensics.run_statistical_forensics_check

    agreement_existing = await existing_internal_agreement_result(session, check_run.id)
    citation_existing = await existing_citation_integrity_result(session, check_run.id)
    forensics_existing = await existing_statistical_forensics_result(session, check_run.id)
    reuse_existing = await existing_originality_reuse_result(session, check_run.id)

    # BUG-152: a resumed run that reaches this stage with all four checks
    # already done (a crash between this stage's own `_record_stage` and
    # the transition to `aggregating` that follows it, the same window
    # BUG-151's `verdict_computed` dedup guards) has no real use for the
    # extraction at all -- reading and fully re-validating it (a real,
    # sometimes-durable-storage-backed read) is pure waste on the one path
    # most likely to be under load. Same `if pending:` guard
    # `_run_semantic_stage` already uses above.
    existing = (agreement_existing, citation_existing, forensics_existing, reuse_existing)
    # A check saved just before a crash may still lack its unread-pages note;
    # a stage resumed with checks left to run finishes it below. With every
    # check already saved the extraction is not reread at all (BUG-152).
    unannotated = [result for result in existing if _may_lack_unread_note(result)]
    extraction = None
    reuse_extraction = None
    unread_pages: list[int] = []
    reuse_unread_pages: list[int] = []
    if None in existing:
        source = await load_raw_store_async(settings, manuscript.id)
        source = bind_analytical_source(source, manuscript.content_hash)
        # Check the pages whose reading order is established instead of none
        # at all; each check records the pages it left out.
        extraction, unread_pages = readable_pages_copy(
            source, settings.analysis_unread_pages_max_ratio
        )
        # BUG-621: the originality check compares passage by passage, so
        # leaving more unread pages out only removes its evidence. It gets
        # its own copy, from the same pruning at its own bar; the other
        # checks keep theirs. When both bars leave the same pages out it is
        # the very same copy.
        shared_ratio = settings.analysis_unread_pages_max_ratio
        reuse_ratio = settings.reuse_unread_pages_max_ratio
        if unread_pages and reuse_ratio >= shared_ratio:
            # Pages already confined under the shared bar are the same pages
            # under a higher one; no second copy is built.
            reuse_extraction, reuse_unread_pages = extraction, unread_pages
        else:
            reuse_extraction, reuse_unread_pages = readable_pages_copy(source, reuse_ratio)
            if reuse_unread_pages == unread_pages:
                reuse_extraction = extraction
        for result in unannotated:
            is_reuse = result is reuse_existing
            pages = reuse_unread_pages if is_reuse else unread_pages
            if pages:
                await _record_unread_pages(
                    session,
                    check_run.id,
                    result,
                    pages,
                    reuse_ratio if is_reuse else shared_ratio,
                )

    if agreement_existing is None:
        agreement_result = await run_internal_agreement_check(
            session, llm, check_run.id, extraction, settings
        )
        await _record_unread_pages(
            session,
            check_run.id,
            agreement_result,
            unread_pages,
            settings.analysis_unread_pages_max_ratio,
        )
        agreement_flags = (
            agreement_result.detail.get("n_flags", 0) if agreement_result.detail else 0
        )
    else:
        agreement_flags = (
            agreement_existing.detail.get("n_flags", 0) if agreement_existing.detail else 0
        )
    await cancellation_boundary()

    if citation_existing is None:
        citations = list(
            (
                await session.scalars(
                    select(Citation)
                    .where(Citation.manuscript_id == manuscript.id)
                    .order_by(Citation.order_index)
                )
            ).all()
        )
        patterns = load_patterns(settings.ingest_patterns_file)
        async with build_http_client(settings) as client:
            citation_result = await run_citation_integrity_check(
                session, client, check_run.id, citations, extraction, patterns, settings, llm
            )
        await _record_unread_pages(
            session,
            check_run.id,
            citation_result,
            unread_pages,
            settings.analysis_unread_pages_max_ratio,
        )
        citation_flags = citation_result.detail.get("n_flags", 0) if citation_result.detail else 0
    else:
        citation_flags = (
            citation_existing.detail.get("n_flags", 0) if citation_existing.detail else 0
        )
    await cancellation_boundary()

    if forensics_existing is None:
        forensics_result = await run_statistical_forensics_check(session, check_run.id, extraction)
        await _record_unread_pages(
            session,
            check_run.id,
            forensics_result,
            unread_pages,
            settings.analysis_unread_pages_max_ratio,
        )
        forensics_flags = (
            forensics_result.detail.get("n_flags", 0) if forensics_result.detail else 0
        )
    else:
        forensics_flags = (
            forensics_existing.detail.get("n_flags", 0) if forensics_existing.detail else 0
        )
    await cancellation_boundary()

    if reuse_existing is None:
        reuse_result = await run_originality_reuse_check(
            session,
            manuscript.id,
            check_run.id,
            reuse_extraction,
            settings,
            instructor_id=manuscript.instructor_id,
            content_hash=manuscript.content_hash,
        )
        await _record_unread_pages(
            session,
            check_run.id,
            reuse_result,
            reuse_unread_pages,
            settings.reuse_unread_pages_max_ratio,
        )
        reuse_detail = reuse_result.detail or {}
    else:
        reuse_detail = reuse_existing.detail or {}
    await cancellation_boundary()
    reuse_flags = reuse_detail.get("n_flags", 0)
    # Cold-start disclosure (V-037 ticket AC): how many previously
    # processed manuscripts this run was actually compared against — shown
    # even at 0 (charter rule 9: honest about growing coverage).
    archive_size_n = reuse_detail.get("archive_size_n", 0)

    _record_stage(
        check_run,
        CheckRunStatus.integrity,
        status="done",
        internal_agreement_flags=agreement_flags,
        citation_integrity_flags=citation_flags,
        statistical_forensics_flags=forensics_flags,
        originality_reuse_flags=reuse_flags,
        originality_reuse_archive_size_n=archive_size_n,
        note=_INTEGRITY_STAGE_NOTE,
    )


async def run_check_run(
    session: AsyncSession,
    check_run: CheckRun,
    settings: Settings | None = None,
    llm: LLMClient | None = None,
    heartbeat: Heartbeat | None = None,
    *,
    claim_token: ClaimToken | None = None,
) -> bool | None:
    """Walk stages with independent ownership checks and fenced lifecycle commits.

    No-claim direct calls retain their existing behavior. Worker callers provide
    the renewable lease's synchronized token getter. A lost or contended claim
    rolls back unsafe lifecycle work and yields for a later fair scheduling turn.
    Already-committed analytical work and in-flight external calls remain outside
    this cooperative lifecycle fence.
    """
    try:
        return await _run_check_run(
            session, check_run, settings, llm, heartbeat, claim_token=claim_token
        )
    except ClaimLost:
        await session.rollback()
        return False


async def _run_check_run(
    session: AsyncSession,
    check_run: CheckRun,
    settings: Settings | None = None,
    llm: LLMClient | None = None,
    heartbeat: Heartbeat | None = None,
    *,
    claim_token: ClaimToken | None = None,
) -> None:
    """Internal stage walk; the outer entry handles every ownership-loss exit."""
    settings = settings or get_settings()

    if await _finish_cancel_if_requested(
        session, check_run, settings=settings, claim_token=claim_token
    ):
        return

    manuscript = await session.get(Manuscript, check_run.manuscript_id)
    # V-052 (BYOK): resolved AFTER `manuscript` so the instructor's own
    # Gemini key (falling back to the shared pool on quota exhaustion) is
    # used instead of always spending the shared key -- `llm` stays
    # injectable (tests, and the vision-pass path in ingest/service.py
    # which resolves its own client earlier, before a CheckRun exists).
    supplied_client = llm

    async def resolve_client() -> LLMClient:
        if supplied_client is not None:
            return supplied_client
        return await get_llm_client_for(
            session, settings, manuscript.instructor_id if manuscript is not None else None
        )

    llm = RunLLMClient(resolve_client)
    # Every rubric this check applies, in the order chosen. Presentation
    # criteria are left out here and nowhere else: the system reads only the
    # paper, so they are never routed, never sent to the model and get no
    # result of any kind. The report states their points as still pending.
    rubrics = await applied_rubrics(session, check_run, with_criteria=True)
    criteria = [criterion for rubric in rubrics for criterion in paper_criteria(rubric)]

    async def cancellation_boundary() -> None:
        if heartbeat is not None:
            await heartbeat()
        if await _finish_cancel_if_requested(
            session, check_run, settings=settings, claim_token=claim_token
        ):
            raise CancellationAccepted

    try:
        if check_run.status == CheckRunStatus.queued and not await _transition_after_boundary(
            session, check_run, CheckRunStatus.queued, settings, claim_token=claim_token
        ):
            return

        if check_run.status == CheckRunStatus.ingesting:
            await _run_ingesting_stage(check_run, manuscript)
            if not await _transition_after_boundary(
                session, check_run, CheckRunStatus.ingesting, settings, claim_token=claim_token
            ):
                return

        criteria_by_id = {c.id: c for c in criteria}
        decisions = await _routed_decisions(session, check_run, criteria)

        if check_run.status == CheckRunStatus.structural:
            await _run_structural_stage(
                session, check_run, criteria_by_id, decisions, settings, manuscript
            )
            if not await _transition_after_boundary(
                session, check_run, CheckRunStatus.structural, settings, claim_token=claim_token
            ):
                return

        if check_run.status == CheckRunStatus.semantic:
            await _run_semantic_stage(
                session,
                check_run,
                criteria_by_id,
                decisions,
                settings,
                manuscript,
                llm,
                cancellation_boundary,
            )
            if not await _transition_after_boundary(
                session, check_run, CheckRunStatus.semantic, settings, claim_token=claim_token
            ):
                return

        if check_run.status == CheckRunStatus.integrity:
            await _run_integrity_stage(
                session,
                check_run,
                manuscript,
                settings,
                llm,
                cancellation_boundary,
            )
            if not await _transition_after_boundary(
                session, check_run, CheckRunStatus.integrity, settings, claim_token=claim_token
            ):
                return

        if check_run.status == CheckRunStatus.aggregating:
            await _explain_levels(
                session, check_run, criteria_by_id, settings, llm, manuscript, cancellation_boundary
            )
            await aggregate_and_score(session, check_run.id, settings, commit=True)
            _record_stage(check_run, CheckRunStatus.aggregating, status="done")
            await _transition_after_boundary(
                session, check_run, CheckRunStatus.aggregating, settings, claim_token=claim_token
            )

    except CancellationAccepted:
        return
    except ClaimLost:
        raise
    except PipelineBlockedError as exc:
        # BUG-032 finding: if the exception that landed us here came from a
        # DB-level failure mid-flush (an IntegrityError, a race with the
        # poll loop), the session is left needing a rollback before it can
        # commit again — otherwise THIS commit raises PendingRollbackError,
        # propagating back out uncaught and re-swallowing the original bug.
        # `rollback()` expires check_run's attributes; the async ORM can't
        # lazy-load them on a plain sync attribute read afterward (raises
        # MissingGreenlet), so an explicit refresh is required before
        # `_record_blocked` touches `check_run.stage_status`.
        target = await _exception_target_if_not_cancelled(
            session, check_run, settings=settings, claim_token=claim_token
        )
        if target is None:
            return
        _record_blocked(target, exc.block)
        await _commit_owned(session, check_run.id, settings, claim_token)
    except TerminalFailure as exc:
        target = await _exception_target_if_not_cancelled(
            session, check_run, settings=settings, claim_token=claim_token
        )
        if target is None:
            return
        target.status = CheckRunStatus.failed
        target.finished_at = datetime.now(UTC)
        _record_failed(target, exc.code, exc.message)
        await _commit_owned(session, check_run.id, settings, claim_token)
    except FileMalformedError as exc:
        target = await _exception_target_if_not_cancelled(
            session, check_run, settings=settings, claim_token=claim_token
        )
        if target is None:
            return
        target.status = CheckRunStatus.failed
        target.finished_at = datetime.now(UTC)
        _record_failed(target, "file_malformed", str(exc))
        await _commit_owned(session, check_run.id, settings, claim_token)
    except Exception:
        # BUG-032: this runs inside a Starlette BackgroundTask (worker.py),
        # which does not propagate exceptions anywhere — no client-visible
        # error, no DB write. Without this catch-all, any stage-level bug
        # (a missing data_dir cache file, an unhandled library error) leaves
        # the row frozen at its last successful stage forever, reading as
        # "in progress" with no way for the instructor to tell it apart from
        # a run that's merely slow (charter rule 9: a stalled run must say
        # so, not stay silent). Same generic-but-honest catch-all pattern as
        # IngestFailureReason (models/enums.py) — one bucket, not one per
        # exception type.
        _logger.exception("Unexpected pipeline failure for check run %s.", check_run.id)
        target = await _exception_target_if_not_cancelled(
            session, check_run, settings=settings, claim_token=claim_token
        )
        if target is None:
            return
        target.status = CheckRunStatus.failed
        target.finished_at = datetime.now(UTC)
        _record_failed(target, "unexpected_error", messages.UNEXPECTED_PIPELINE_ERROR)
        await _commit_owned(session, check_run.id, settings, claim_token)
