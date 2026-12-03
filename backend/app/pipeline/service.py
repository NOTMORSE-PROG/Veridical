"""Check-run creation and lookup (screens 4f/4g): validates the
manuscript/rubric pair, creates the `queued` row, and answers queue-
position/progress queries. Kicking the worker to advance a freshly
created run promptly (rather than waiting for its next poll tick) is the
router's job (`BackgroundTasks`), not this module's — this stays pure
DB logic (CODING.md §2: services never import FastAPI).
"""

import logging
import math
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.archive.service import withdraw_manuscript_if_orphaned
from app.audit.service import write_audit_event
from app.checks.explanation import PROMPT_TYPE as EXPLANATION_PROMPT_TYPE
from app.checks.levels import is_levelled
from app.checks.router import route_criteria
from app.config import Settings, get_settings
from app.errors import ConflictError, NotFoundError, RubricSelectionError
from app.ingest.figures import FIGURE_PROMPT_TYPES
from app.llm import get_quota_status_for
from app.models.audit import AuditLog
from app.models.enums import CheckKind, CheckRunStatus, IngestStatus, LLMMode, ManuscriptOrigin
from app.models.group import Group, Program
from app.models.manuscript import Manuscript
from app.models.rubric import Rubric
from app.models.run import CheckRun, CheckRunRubric, ReadinessReport
from app.pipeline.applied_rubrics import (
    applied_rubric_ids,
    applied_rubrics_by_run,
    effective_pass_mark,
    is_presentation,
    paper_criteria,
)
from app.pipeline.schemas import RerunEstimateItem, RerunEstimateOut, RubricCallEstimate
from app.report.subject_identity import record_check_subject
from app.so.snapshot import snapshot_outcome_tags

_logger = logging.getLogger(__name__)

_LLM_CALL_EVENT_TYPES = ("llm_call", "llm_cache_hit")

_ACTIVE_STATUSES = (
    CheckRunStatus.queued,
    CheckRunStatus.ingesting,
    CheckRunStatus.structural,
    CheckRunStatus.semantic,
    CheckRunStatus.integrity,
    CheckRunStatus.aggregating,
)


def _validated_selection(rubric_ids: Sequence[int], settings: Settings) -> list[int]:
    """The rubrics of one check, in the order sent. Refused before any row is
    read: a repeated rubric would be graded and counted twice, and the limit
    bounds what one check can spend."""
    selected = list(rubric_ids)
    if not selected:
        raise RubricSelectionError(
            "Choose at least one rubric to check against.", reason="no_rubric", rubric_ids=[]
        )
    repeated = sorted({rubric_id for rubric_id in selected if selected.count(rubric_id) > 1})
    if repeated:
        raise RubricSelectionError(
            "The same rubric is listed more than once. Choose each rubric once.",
            reason="duplicate_rubric",
            rubric_ids=repeated,
        )
    if len(selected) > settings.check_run_max_rubrics:
        raise RubricSelectionError(
            f"One check can apply at most {settings.check_run_max_rubrics} rubrics. "
            "Choose fewer, or run a second check for the rest.",
            reason="too_many_rubrics",
            rubric_ids=selected,
        )
    return selected


def resolve_rubric_roles(
    selected: Sequence[int],
    rubrics_by_id: Mapping[int, Rubric],
    overrides: Mapping[int, str] | None,
    settings: Settings,
) -> dict[int, bool]:
    """Rubric id to whether it counts toward the readiness band in this
    check. An override wins; otherwise the rubric's kind decides, from
    configuration. A check on a single rubric with no override always counts
    it: a check has to have something its band is based on."""
    overrides = dict(overrides or {})
    unknown = sorted(set(overrides) - set(selected))
    if unknown:
        raise RubricSelectionError(
            "A role was given for a rubric that is not part of this check.",
            reason="role_for_unselected_rubric",
            rubric_ids=unknown,
        )
    reported_only_kinds = set(settings.check_run_reported_only_rubric_kinds)
    alone = len(selected) == 1
    roles = {
        rubric_id: (
            overrides[rubric_id] == "counts"
            if rubric_id in overrides
            else alone or rubrics_by_id[rubric_id].kind.value not in reported_only_kinds
        )
        for rubric_id in selected
    }
    if not any(roles.values()):
        raise RubricSelectionError(
            "At least one rubric must count toward the readiness band. "
            "Set one of the chosen rubrics to count.",
            reason="no_counting_rubric",
            rubric_ids=list(selected),
        )
    return roles


async def _checkable_rubric(
    session: AsyncSession, instructor_id: int, rubric_id: int, manuscript: Manuscript
) -> Rubric:
    # Hold compatible reader locks until creation commits; criterion writers
    # acquire the family's rows before checking whether any run pins this version.
    rubric = await session.scalar(
        select(Rubric)
        .where(Rubric.id == rubric_id, Rubric.instructor_id == instructor_id)
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if rubric is None or rubric.instructor_id != instructor_id:
        raise NotFoundError(f"No rubric with id {rubric_id}.")
    if not rubric.is_active:
        raise ConflictError(
            "Only a confirmed, active rubric version can be used to start a check. "
            "Confirm it on the rubric review screen first."
        )

    # V-064 (AC5): the server-side half of program eligibility -- the
    # ONLY guard bulk re-run can't route around, per V-041's own lesson
    # that a client-side-only filter (the frontend picker) missed a real
    # cross-family submission path. Permissive by default (AC3): a block
    # fires only when BOTH sides have a program set AND they disagree --
    # either side unset stays fully eligible, matching the same
    # never-lock-out-on-missing-data convention program-unset manuscripts
    # already get everywhere else in this feature.
    if rubric.program_id is not None:
        manuscript_program_id = None
        if manuscript.group_id is not None:
            manuscript_program_id = await session.scalar(
                select(Group.program_id).where(Group.id == manuscript.group_id)
            )
        if manuscript_program_id is not None and manuscript_program_id != rubric.program_id:
            manuscript_program_name = await session.scalar(
                select(Program.name).where(Program.id == manuscript_program_id)
            )
            rubric_program_name = await session.scalar(
                select(Program.name).where(Program.id == rubric.program_id)
            )
            raise ConflictError(
                f"This manuscript's program ({manuscript_program_name}) doesn't match "
                f"this rubric's program ({rubric_program_name}). Choose a rubric for "
                "the right program, or one with no program set."
            )
    return rubric


async def create_check_run(
    session: AsyncSession,
    instructor_id: int,
    manuscript_id: int,
    rubric_id: int | None = None,
    settings: Settings | None = None,
    *,
    rubric_ids: Sequence[int] | None = None,
    rubric_roles: Mapping[int, str] | None = None,
) -> CheckRun:
    """Starts one check of a manuscript against one or more rubrics (V-099).
    `rubric_ids` gives them in section order, the first being the primary
    rubric; the single `rubric_id` is the older one-rubric call.
    `rubric_roles` overrides, per rubric, whether it counts toward the
    readiness band; the role is written down with the check and never read
    from the rubric again."""
    settings = settings or get_settings()
    if rubric_ids is None:
        rubric_ids = [rubric_id] if rubric_id is not None else []
    selected = _validated_selection(rubric_ids, settings)
    manuscript = await session.scalar(
        select(Manuscript)
        .where(
            Manuscript.id == manuscript_id,
            Manuscript.instructor_id == instructor_id,
            Manuscript.origin == ManuscriptOrigin.check_upload,
        )
        .with_for_update()
    )
    # V-077 (D-028): a Library submission is stored for comparison only and
    # can never be checked; it is indistinguishable here from "not found".
    if (
        manuscript is None
        or manuscript.instructor_id != instructor_id
        or manuscript.origin != ManuscriptOrigin.check_upload
    ):
        raise NotFoundError(f"No manuscript with id {manuscript_id}.")
    if manuscript.ingest_status != IngestStatus.done:
        raise ConflictError(
            "This manuscript hasn't finished ingestion yet. Try again once it's ready."
        )
    # backend review finding (V-042, P1): a purged manuscript's stored
    # files are gone (archive/service.py::purge_manuscript), but nothing
    # here checked for that -- a re-check attempt (the natural next move
    # after a purge, or a V-041 re-run) would run, fail deep in the
    # pipeline with a raw FileNotFoundError, and the frontend's generic
    # failure copy ("Something went wrong... Try running it again")
    # would tell the instructor to retry an action that can never
    # succeed. Caught here instead, with an honest, specific reason.
    if manuscript.purged_at is not None:
        raise ConflictError(
            "This manuscript's stored content was purged and can no longer be checked. "
            "Upload it again to check it."
        )

    # Locked in id order, whatever order they were chosen in, so two checks
    # naming the same rubrics the other way round cannot wait on each other.
    rubrics_by_id = {
        selected_id: await _checkable_rubric(session, instructor_id, selected_id, manuscript)
        for selected_id in sorted(selected)
    }
    roles = resolve_rubric_roles(selected, rubrics_by_id, rubric_roles, settings)

    # BUG-049: persisted at creation, not inferred later -- without this,
    # a fake-LLM-mode run's report/PDF/public link could never be told
    # apart from a real one after the fact.
    llm_mode = LLMMode.fake if settings.veridical_fake_llm else LLMMode.real
    # Asking again for a check that is still running returns that check. Two
    # requests are the same check when they apply the same set of rubrics.
    active = (
        await session.scalars(
            select(CheckRun)
            .where(
                CheckRun.manuscript_id == manuscript_id,
                CheckRun.llm_mode == llm_mode,
                CheckRun.status.in_(_ACTIVE_STATUSES),
            )
            .order_by(CheckRun.id)
        )
    ).all()
    for candidate in active:
        if set(await applied_rubric_ids(session, candidate)) == set(selected):
            await session.commit()
            return candidate
    check_run = CheckRun(manuscript_id=manuscript_id, rubric_id=selected[0], llm_mode=llm_mode)
    session.add(check_run)
    await session.flush()
    session.add_all(
        [
            CheckRunRubric(
                check_run_id=check_run.id,
                rubric_id=selected_id,
                position=position,
                pass_mark=effective_pass_mark(rubrics_by_id[selected_id], settings),
                counts_toward_readiness=roles[selected_id],
            )
            for position, selected_id in enumerate(selected)
        ]
    )
    await session.flush()
    # V-101: the check keeps its own copy of the Student Outcome tags, taken
    # now with the pass marks, so later edits never change its report.
    await snapshot_outcome_tags(session, check_run.id, selected)
    await record_check_subject(session, check_run, manuscript)
    await session.commit()
    await session.refresh(check_run)
    return check_run


async def get_check_run(session: AsyncSession, check_run_id: int, instructor_id: int) -> CheckRun:
    check_run = await session.scalar(
        select(CheckRun)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .where(CheckRun.id == check_run_id, Manuscript.instructor_id == instructor_id)
    )
    if check_run is None:
        raise NotFoundError(f"No check run with id {check_run_id}.")
    return check_run


async def cancel_check_run(
    session: AsyncSession, check_run_id: int, instructor_id: int
) -> CheckRun:
    """Persist an instructor's cancellation request without erasing history.

    Active work stops cooperatively inside `pipeline.machine`; a queued run
    has no in-flight stage and can become terminal immediately. Repeating a
    request for an already-cancelled run is intentionally idempotent.
    """
    now = datetime.now(UTC)
    # One conditional database transition decides the completion/cancellation
    # race. PostgreSQL re-checks the WHERE clause after waiting on a concurrent
    # terminal update: if DONE won first this updates zero rows and the request
    # returns Conflict; if cancellation won, the worker's own conditional stage
    # transition can no longer move to DONE (V-071 AC12).
    row = (
        await session.execute(
            update(CheckRun)
            .where(
                CheckRun.id == check_run_id,
                CheckRun.manuscript_id.in_(
                    select(Manuscript.id).where(Manuscript.instructor_id == instructor_id)
                ),
                CheckRun.status.in_(_ACTIVE_STATUSES),
                CheckRun.cancel_requested_at.is_(None),
            )
            .values(cancel_requested_at=now)
            .returning(CheckRun.status, CheckRun.stage_status)
        )
    ).first()
    if row is None:
        check_run = await get_check_run(session, check_run_id, instructor_id)
        if (
            check_run.status == CheckRunStatus.cancelled
            or check_run.cancel_requested_at is not None
        ):
            return check_run
        if check_run.status in (CheckRunStatus.done, CheckRunStatus.failed):
            raise ConflictError("This check has already finished and cannot be cancelled.")
        # A closed state was added without being included in the transition
        # contract. Fail honestly instead of accepting a request we did not
        # persist.
        raise ConflictError("This check cannot be cancelled in its current state.")

    status_when_requested = row.status
    stage_status_when_requested = row.stage_status or {}
    await write_audit_event(
        session,
        event_type="check_run_cancel_requested",
        check_run_id=check_run_id,
        payload={"status_when_requested": status_when_requested.value},
    )

    stops_without_worker = (
        status_when_requested == CheckRunStatus.queued or "blocked" in stage_status_when_requested
    )
    if stops_without_worker:
        check_run = await session.get(CheckRun, check_run_id)
        status = dict(check_run.stage_status or {})
        stopped_before = (
            CheckRunStatus.ingesting.value
            if status_when_requested == CheckRunStatus.queued
            else status_when_requested.value
        )
        status["cancellation"] = {
            "status": "cancelled",
            "requested_at": now.isoformat(),
            "stopped_before": stopped_before,
        }
        await session.execute(
            delete(ReadinessReport).where(ReadinessReport.check_run_id == check_run_id)
        )
        await session.execute(
            update(CheckRun)
            .where(
                CheckRun.id == check_run_id,
                CheckRun.status == status_when_requested,
                CheckRun.cancel_requested_at == now,
            )
            .values(
                status=CheckRunStatus.cancelled,
                finished_at=now,
                stage_status=status,
            )
        )
        await write_audit_event(
            session,
            event_type="check_run_cancelled",
            check_run_id=check_run_id,
            payload={"stopped_before": stopped_before},
        )
        # BUG-178 (backend review finding): this path finalizes a
        # cancellation independently of `pipeline.machine._finish_cancel_
        # if_requested` -- a queued or BLOCKED (quota_exhausted/api_down)
        # run never re-enters the worker's own stage loop, so that
        # function's own withdrawal logic never runs for it. Not reachable
        # in a contaminated state TODAY only by two undocumented, brittle
        # invariants (reuse is the LAST integrity sub-check and makes no
        # LLM call itself, and aggregation never blocks either) -- a
        # future reordering of the integrity sub-checks, or an LLM step
        # added to aggregation, would silently reopen BUG-178 through
        # exactly this path with no test catching it. Same shared helper,
        # not a second divergent copy.
        if await withdraw_manuscript_if_orphaned(
            session,
            manuscript_id=check_run.manuscript_id,
            check_run_id=check_run.id,
            reached_integrity=status_when_requested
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
                check_run_id=check_run_id,
                manuscript_id=check_run.manuscript_id,
                payload={"reason": "cancelled_after_reuse_write_back"},
            )

    await session.commit()
    check_run = await get_check_run(session, check_run_id, instructor_id)
    await session.refresh(check_run)
    return check_run


async def list_check_runs(session: AsyncSession, instructor_id: int) -> list[CheckRun]:
    return list(
        (
            await session.scalars(
                select(CheckRun)
                .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
                .where(Manuscript.instructor_id == instructor_id)
                .order_by(CheckRun.created_at.desc(), CheckRun.id.desc())
            )
        ).all()
    )


async def queue_position(session: AsyncSession, check_run: CheckRun) -> int | None:
    """Deprecated response field, retained as null for API compatibility.

    Creation order does not predict execution order: instructor rotation,
    claims and retry eligibility affect selection (BUG-352). No ordinal is
    available from this contract, including while a run is queued.
    """
    return None


def _predicted_grading(rubric: Rubric, settings: Settings) -> RubricCallEstimate:
    """Prices one rubric on one manuscript from its criteria alone. The same
    routing the pipeline uses decides which criteria the model grades;
    presentation criteria are left out because they never reach the model.
    The graded criteria go in batches. The typical figure is the grading
    passes and the evidence support call of each batch, plus the measured
    share of re-asks and tie-breaks per criterion; the worst case lets every
    batch use every call the grading code allows, the evidence review's
    re-asks included. The typical figure leaves those re-asks out: they are
    rarely needed (see `semantic_support_reask_max_calls`)."""
    gradable = paper_criteria(rubric)
    semantic_ids = {
        decision.criterion_id
        for decision in route_criteria(gradable)
        if decision.kind == CheckKind.semantic and not decision.unroutable
    }
    ai_graded = len(semantic_ids)
    explained, explained_worst = _predicted_explanation(
        sum(1 for c in gradable if c.id in semantic_ids and is_levelled(c)), settings
    )
    size = settings.semantic_batch_max_criteria
    batch_sizes = [min(size, ai_graded - start) for start in range(0, ai_graded, size)]
    # Decimal from the setting's text, so a share that multiplies out to a
    # whole number (0.07 x 100) is not pushed one call higher by binary float
    # error before rounding up.
    extra_share = Decimal(str(settings.check_run_estimate_extra_calls_per_criterion))
    typical = sum(
        settings.check_run_estimate_grading_passes
        + settings.check_run_estimate_support_calls_per_batch
        + math.ceil(extra_share * criteria)
        for criteria in batch_sizes
    )
    worst = sum(
        settings.check_run_estimate_grading_passes
        * (
            settings.semantic_batch_validation_attempts
            + min(criteria, settings.semantic_item_recovery_max_criteria)
        )
        # One tie-break call for each criterion the passes disagree on.
        + criteria
        + settings.check_run_estimate_support_calls_per_batch
        # Asking the evidence review again about criteria it left unanswered.
        + settings.semantic_support_reask_max_calls
        for criteria in batch_sizes
    )
    return RubricCallEstimate(
        rubric_id=rubric.id,
        title=rubric.title,
        ai_graded_criteria=ai_graded,
        presentation_criteria=sum(1 for c in rubric.criteria if is_presentation(c)),
        predicted_grading_calls=typical,
        predicted_grading_calls_worst_case=worst,
        predicted_explanation_calls=explained,
        predicted_explanation_calls_worst_case=explained_worst,
    )


def _upload_image_allowance(settings: Settings) -> tuple[int, int]:
    """(typical, worst case) calls spent reading a manuscript's images while
    it is prepared, before any check can start. The worst case follows from
    the preparation caps; the typical figure is a measured setting that never
    exceeds it."""
    figure_calls = (
        settings.ingest_figure_max_images * len(FIGURE_PROMPT_TYPES)
        if settings.ingest_figure_reading_enabled
        else 0
    )
    worst = settings.ingest_vision_max_images + figure_calls
    return min(settings.check_run_estimate_upload_image_calls, worst), worst


def _predicted_explanation(levelled: int, settings: Settings) -> tuple[int, int]:
    """(typical, worst case) calls for explaining the automatic levels of
    `levelled` AI-graded levelled criteria (V-102): one call per batch, plus
    one retry per batch at worst. Typical assumes every level is decided."""
    if not settings.level_explanation_enabled or levelled == 0:
        return 0, 0
    batches = -(-levelled // settings.level_explanation_batch_max_criteria)
    return batches, batches * settings.level_explanation_validation_attempts


async def remaining_calls_today(
    session: AsyncSession, settings: Settings, instructor_id: int
) -> tuple[int | None, int | None]:
    """(calls left today, daily limit) for the key this instructor's checks
    use, or (None, None) when the budget cannot be read. An estimate is
    advice shown before a check; failing to read the budget must leave the
    fit unknown, not break the screen that asks."""
    try:
        status, _key_source = await get_quota_status_for(session, settings, instructor_id)
    except Exception:
        _logger.warning("Today's remaining model calls could not be read.", exc_info=True)
        return None, None
    remaining, limit = status.get("calls_remaining"), status.get("daily_limit")
    return (
        remaining if type(remaining) is int else None,
        limit if type(limit) is int else None,
    )


async def estimate_rerun_calls(
    session: AsyncSession,
    instructor_id: int,
    manuscript_ids: list[int],
    rubric_id: int | None = None,
    *,
    rubric_ids: Sequence[int] | None = None,
    rubric_roles: Mapping[int, str] | None = None,
    calls_remaining: int | None = None,
    daily_limit: int | None = None,
    settings: Settings | None = None,
) -> RerunEstimateOut:
    """V-041 (D-001 quota discipline): shown BEFORE confirming a bulk
    re-run against `rubric_id`. See `RerunEstimateOut`'s own docstring
    for why each manuscript's own most recent DONE run's real measured
    call count is the estimate, rather than a first-principles model of
    the pipeline's call structure.

    Scoped to `rubric_id`'s OWN rubric family, same fix and same reason
    as `report.service.get_report`'s version-comparison query
    (backend review finding, V-041): a manuscript's most recent run
    could be under a completely unrelated format with a very different
    criteria count and call cost. A rough cross-family number would be a
    quota estimate, not a fabricated comparison claim, but this endpoint
    feeds a quota DECISION (D-001) -- honestly `None` ("no prior run
    under this format") is safer than a number that could be off by much
    more than the ticket's own 20% bar with no way for the instructor to
    know why.

    V-099: `rubric_ids` prices a selection of several rubrics. The measured
    history above stays tied to the first (primary) rubric's format. A
    selected rubric whose format that measured run already applied is
    covered by its count; each other rubric adds its predicted grading calls,
    since the integrity checks run once per check. A manuscript with no such
    run is priced from the rubrics' criteria, plus a once-per-check allowance
    for the integrity checks' calls. With no manuscript named, or for a
    named one still being prepared, an allowance for reading its images at
    upload is added as well. `calls_remaining` is what
    is left of today's budget (`remaining_calls_today`); without it the fit
    is reported as unknown.
    """
    settings = settings or get_settings()
    if rubric_ids is None:
        rubric_ids = [rubric_id] if rubric_id is not None else []
    selected = _validated_selection(rubric_ids, settings)
    rubrics_by_id = {
        rubric.id: rubric
        for rubric in await session.scalars(
            select(Rubric)
            .where(Rubric.id.in_(selected), Rubric.instructor_id == instructor_id)
            .options(selectinload(Rubric.criteria))
        )
    }
    for selected_id in selected:
        if selected_id not in rubrics_by_id:
            raise NotFoundError(f"No rubric with id {selected_id}.")
    target_rubric = rubrics_by_id[selected[0]]
    # The same roles the check would get, so the picker can show them and
    # send them back; a selection no check would accept is refused here too.
    roles = resolve_rubric_roles(selected, rubrics_by_id, rubric_roles, settings)
    rubric_estimates = [
        _predicted_grading(rubrics_by_id[i], settings).model_copy(
            update={"counts_toward_readiness": roles[i]}
        )
        for i in selected
    ]

    ingest_status_by_manuscript = {
        manuscript_id: status
        for manuscript_id, status in (
            await session.execute(
                select(Manuscript.id, Manuscript.ingest_status).where(
                    Manuscript.id.in_(manuscript_ids),
                    Manuscript.instructor_id == instructor_id,
                    Manuscript.origin == ManuscriptOrigin.check_upload,
                    Manuscript.purged_at.is_(None),
                )
            )
        ).all()
    }
    owned_manuscript_ids = set(ingest_status_by_manuscript)

    latest_done_by_manuscript: dict[int, int] = {}
    # Families the measured run already graded: its calls cover them, so a
    # selected rubric of one of those families is not priced a second time.
    covered_families_by_run: dict[int, frozenset] = {}
    if owned_manuscript_ids:
        family_rubric_ids = select(Rubric.id).where(
            Rubric.rubric_family_id == target_rubric.rubric_family_id
        )
        runs = (
            await session.scalars(
                select(CheckRun)
                .where(
                    CheckRun.manuscript_id.in_(owned_manuscript_ids),
                    CheckRun.status == CheckRunStatus.done,
                    CheckRun.rubric_id.in_(family_rubric_ids),
                )
                .order_by(CheckRun.manuscript_id, CheckRun.id.desc())
            )
        ).all()
        latest_runs = []
        for run in runs:
            if run.manuscript_id not in latest_done_by_manuscript:
                latest_done_by_manuscript[run.manuscript_id] = run.id
                latest_runs.append(run)
        covered_families_by_run = {
            run_id: frozenset(rubric.rubric_family_id for rubric in rubrics)
            for run_id, rubrics in (await applied_rubrics_by_run(session, latest_runs)).items()
        }

    call_counts_by_run: dict[int, int] = {}
    run_ids = list(latest_done_by_manuscript.values())
    if run_ids:
        rows = (
            await session.execute(
                select(AuditLog.check_run_id, func.count())
                .where(
                    AuditLog.check_run_id.in_(run_ids),
                    AuditLog.event_type.in_(_LLM_CALL_EVENT_TYPES),
                    # Explanation calls are priced on their own below, for
                    # every rubric, so a measured run never counts them twice.
                    func.coalesce(AuditLog.payload["prompt_type"].astext, "")
                    != EXPLANATION_PROMPT_TYPE,
                )
                .group_by(AuditLog.check_run_id)
            )
        ).all()
        call_counts_by_run = {run_id: count for run_id, count in rows}

    # Manuscript ids the caller doesn't own are silently excluded, never
    # echoed back with a null estimate -- same ownership-scoping contract
    # every other read endpoint in this codebase already follows (a
    # stranger's id existing at all is not this endpoint's to confirm).
    items: list[RerunEstimateItem] = []
    total = 0
    no_estimate = 0
    families = [rubrics_by_id[selected_id].rubric_family_id for selected_id in selected]
    modelled_typical = sum(e.predicted_grading_calls for e in rubric_estimates)
    modelled_worst = sum(e.predicted_grading_calls_worst_case for e in rubric_estimates)
    explain_typical = sum(e.predicted_explanation_calls for e in rubric_estimates)
    explain_worst = sum(e.predicted_explanation_calls_worst_case for e in rubric_estimates)
    # A manuscript with no measured check to go on still runs the integrity
    # checks once; the allowances stand in for their calls. The worst case
    # takes the higher one so the start gate does not under-count.
    integrity_allowance = settings.check_run_estimate_integrity_calls
    integrity_allowance_worst = settings.check_run_estimate_integrity_calls_worst_case
    # A manuscript still being prepared (or not yet uploaded) has its image
    # reading ahead of it, paid from the same daily budget.
    upload_allowance, upload_allowance_worst = _upload_image_allowance(settings)
    upload_typical_total = 0
    upload_worst_total = 0
    typical = 0
    worst = 0
    for manuscript_id in manuscript_ids:
        if manuscript_id not in owned_manuscript_ids:
            continue
        preparing = ingest_status_by_manuscript[manuscript_id] in (
            IngestStatus.pending,
            IngestStatus.processing,
        )
        item_upload = upload_allowance if preparing else 0
        item_upload_worst = upload_allowance_worst if preparing else 0
        run_id = latest_done_by_manuscript.get(manuscript_id)
        calls = call_counts_by_run.get(run_id) if run_id is not None else None
        if calls is None:
            no_estimate += 1
            item_allowance = integrity_allowance
            item_allowance_worst = integrity_allowance_worst
            item_typical = modelled_typical + item_allowance
            item_worst = modelled_worst + item_allowance_worst
        else:
            # The measured calls already include that check's integrity calls.
            item_allowance = item_allowance_worst = 0
            total += calls
            covered = covered_families_by_run.get(run_id, frozenset())
            new = [
                e
                for e, family in zip(rubric_estimates, families, strict=True)
                if family not in covered
            ]
            seen = [
                e for e, family in zip(rubric_estimates, families, strict=True) if family in covered
            ]
            item_typical = calls + sum(e.predicted_grading_calls for e in new)
            # The measured run may have been cheap (cache hits, early
            # agreement); the worst case of the rubrics it covered still holds.
            item_worst = max(calls, sum(e.predicted_grading_calls_worst_case for e in seen)) + sum(
                e.predicted_grading_calls_worst_case for e in new
            )
        # Every check explains its automatic levels after grading, whether
        # the grading itself was measured or modelled.
        item_typical += explain_typical + item_upload
        item_worst += explain_worst + item_upload_worst
        upload_typical_total += item_upload
        upload_worst_total += item_upload_worst
        typical += item_typical
        worst += item_worst
        items.append(
            RerunEstimateItem(
                manuscript_id=manuscript_id,
                estimated_calls=calls,
                estimate_basis="measured" if calls is not None else "modelled",
                integrity_checks_included=calls is not None or item_allowance_worst > 0,
                integrity_calls_allowance=item_allowance,
                integrity_calls_allowance_worst_case=item_allowance_worst,
                upload_image_calls_allowance=item_upload,
                upload_image_calls_allowance_worst_case=item_upload_worst,
                predicted_calls_typical=item_typical,
                predicted_calls_worst_case=item_worst,
            )
        )
    unnamed = not items
    if unnamed:
        # No manuscript priced (the picker before an upload): price one, which
        # has no earlier check either and whose images are still to be read.
        upload_typical_total, upload_worst_total = upload_allowance, upload_allowance_worst
        typical = modelled_typical + explain_typical + integrity_allowance + upload_allowance
        worst = modelled_worst + explain_worst + integrity_allowance_worst + upload_allowance_worst
    modelled_count = 1 if unnamed else no_estimate
    # Either allowance being set means the integrity calls are priced; the
    # worst-case one is never below the typical one.
    without_integrity = 0 if integrity_allowance_worst > 0 else modelled_count

    return RerunEstimateOut(
        items=items,
        total_estimated_calls=total,
        manuscripts_with_no_estimate=no_estimate,
        rubrics=rubric_estimates,
        predicted_calls_typical=typical,
        predicted_calls=typical,
        predicted_calls_worst_case=worst,
        integrity_checks_included=without_integrity == 0,
        integrity_calls_allowance=modelled_count * integrity_allowance,
        integrity_calls_allowance_worst_case=modelled_count * integrity_allowance_worst,
        manuscripts_without_integrity_calls=without_integrity,
        upload_image_calls_allowance=upload_typical_total,
        upload_image_calls_allowance_worst_case=upload_worst_total,
        calls_remaining=calls_remaining,
        daily_limit=daily_limit,
        fits_remaining_quota=(worst <= calls_remaining if calls_remaining is not None else None),
        fits_typical=(typical <= calls_remaining if calls_remaining is not None else None),
    )
