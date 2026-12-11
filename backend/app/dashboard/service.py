"""Dashboard KPI aggregation (screen 4e). Read-only, pure aggregation
queries over what V-018/V-019 already persist — no new state.
"""

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, and_, func, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.checks.escalation import NEEDS_REVIEW_OUTCOMES
from app.config import Settings, get_settings
from app.dashboard.schemas import DashboardStats, PanelProgress, WeeklyFinishedChecks
from app.groups.service import UNSET_PROGRAM_FILTER
from app.models.enums import (
    AccountRole,
    CheckRunStatus,
    IngestStatus,
    ManuscriptOrigin,
    ReadinessStatus,
    ResultOutcome,
)
from app.models.group import Group, Program
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.panel import PanelAssignment
from app.models.run import CheckResult, CheckRun, ReadinessReport


def program_condition(program: str | None) -> ColumnElement[bool]:
    """Manuscripts whose group has this program; `UNSET_PROGRAM_FILTER` for
    those with no group or no program set, the same values the Review Desk's
    program filter takes. Every Overview block narrows with this one
    condition, so the blocks always describe the same manuscripts."""
    if program is None:
        return true()
    with_program = (
        select(Group.id)
        .join(Program, Program.id == Group.program_id)
        .where(Group.id == Manuscript.group_id)
        .correlate(Manuscript)
    )
    if program == UNSET_PROGRAM_FILTER:
        return ~with_program.exists()
    return with_program.where(Program.name == program).exists()


async def panel_progress(session: AsyncSession, latest_run_ids) -> PanelProgress:
    """Where each manuscript's latest finished check stands with its panel
    (D-043): the chair has recorded the result, the group has a panel and a
    chair to do it, or the group lacks a panel or a chair (so nobody can).
    Every check is in exactly one of the three. A panelist whose account is
    switched off does not count as being on the panel."""
    active_seat = (
        select(PanelAssignment.id)
        .join(Instructor, Instructor.id == PanelAssignment.panelist_id)
        .join(Group, Group.id == PanelAssignment.group_id)
        .where(
            PanelAssignment.group_id == Manuscript.group_id,
            # A manuscript filed under another instructor's group does not
            # count that group's panel (the same rule as the report's points).
            Group.instructor_id == Manuscript.instructor_id,
            Instructor.role == AccountRole.panelist,
            Instructor.deactivated_at.is_(None),
        )
        .correlate(Manuscript)
    )
    has_panel = active_seat.exists()
    has_chair = active_seat.where(PanelAssignment.is_chair.is_(True)).exists()
    row = (
        await session.execute(
            select(
                func.count().filter(ReadinessReport.decision.is_not(None)).label("result_recorded"),
                func.count()
                .filter(
                    ReadinessReport.decision.is_(None),
                    has_panel,
                    has_chair,
                )
                .label("with_panel"),
                func.count()
                .filter(ReadinessReport.decision.is_(None), ~(has_panel & has_chair))
                .label("no_panel_or_chair"),
                func.count()
                .filter(ReadinessReport.decision.is_(None), has_panel, ~has_chair)
                .label("panel_without_chair"),
                func.count()
                .filter(ReadinessReport.decision.is_(None), ~has_panel)
                .label("no_panel"),
            )
            .select_from(CheckRun)
            .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
            .outerjoin(ReadinessReport, ReadinessReport.check_run_id == CheckRun.id)
            .where(CheckRun.id.in_(latest_run_ids))
        )
    ).one()
    return PanelProgress(
        with_panel=row.with_panel,
        result_recorded=row.result_recorded,
        no_panel_or_chair=row.no_panel_or_chair,
        panel_without_chair=row.panel_without_chair,
        no_panel=row.no_panel,
    )


async def weekly_finished_checks(
    session: AsyncSession,
    instructor_id: int,
    settings: Settings,
    program: str | None = None,
    *,
    today: date | None = None,
) -> list[WeeklyFinishedChecks]:
    """Finished checks per week, oldest first, for the last
    `overview_activity_weeks` weeks including this one. Every week is listed,
    a quiet week as 0, so the line never skips a gap. Re-runs count: each one
    is a check the instructor finished."""
    zone_name = settings.overview_activity_timezone
    zone = ZoneInfo(zone_name)
    today = today or datetime.now(zone).date()
    this_week = today - timedelta(days=today.weekday())
    first_week = this_week - timedelta(weeks=settings.overview_activity_weeks - 1)
    starts_at = datetime.combine(first_week, datetime.min.time(), tzinfo=zone)
    week = func.date_trunc("week", func.timezone(zone_name, CheckRun.finished_at))
    rows = await session.execute(
        select(week.label("week"), func.count().label("finished"))
        .select_from(CheckRun)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .where(
            Manuscript.instructor_id == instructor_id,
            Manuscript.origin == ManuscriptOrigin.check_upload,
            CheckRun.status == CheckRunStatus.done,
            CheckRun.finished_at >= starts_at,
            program_condition(program),
        )
        .group_by(week)
    )
    counts = {row.week.date(): row.finished for row in rows}
    weeks = [first_week + timedelta(weeks=n) for n in range(settings.overview_activity_weeks)]
    return [
        WeeklyFinishedChecks(week_start=start, finished_checks=counts.get(start, 0))
        for start in weeks
    ]


async def get_dashboard_stats(
    session: AsyncSession,
    instructor_id: int,
    settings: Settings | None = None,
    program: str | None = None,
) -> DashboardStats:
    """`program` narrows every count to manuscripts whose group has that
    program (see `program_condition`); None counts every manuscript."""
    settings = settings or get_settings()

    # BUG-012: every count on this dashboard is scoped to ONE manuscript-
    # level unit -- each manuscript's LATEST done CheckRun -- so all four
    # status counts always sum to exactly `manuscripts_checked`, and a
    # superseded re-run's stale escalations don't keep counting once a
    # newer run exists for the same manuscript. A manuscript can have
    # multiple CheckRuns (re-runs); only the newest done one represents
    # its latest completed assessment. Actionable queues below additionally
    # require the absolute latest run to be done.
    latest_done_run_ids_select = (
        select(func.max(CheckRun.id).label("run_id"))
        .select_from(CheckRun)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .where(
            Manuscript.instructor_id == instructor_id,
            CheckRun.status == CheckRunStatus.done,
            program_condition(program),
        )
        .group_by(CheckRun.manuscript_id)
    )
    latest_done_run_ids = latest_done_run_ids_select.cte("latest_done_runs")

    # Aggregate each population independently: joining reports to criterion
    # rows before counting would multiply reports with multiple criteria.
    report_counts = (
        select(
            *(
                func.count().filter(ReadinessReport.status == status).label(f"{status.value}_count")
                for status in ReadinessStatus
            ),
            func.count().filter(ReadinessReport.decision.is_not(None)).label("decided_count"),
        )
        .where(ReadinessReport.check_run_id.in_(select(latest_done_run_ids.c.run_id)))
        .subquery("report_counts")
    )

    # Only rubric-criterion results count toward escalation rate/awaiting-
    # review — integrity checks (F4-F7, criterion_id NULL) don't exist in
    # V2 and aren't part of this ratio's meaning either way. Scoped to the
    # same latest-done-run set as everything else above (BUG-012).
    criterion_counts = (
        select(
            func.count().label("total_criterion_results"),
            func.count().filter(CheckResult.outcome == ResultOutcome.escalated).label("escalated"),
            func.count()
            .filter(CheckResult.outcome.in_(NEEDS_REVIEW_OUTCOMES))
            .label("escalations_awaiting_review"),
        )
        .where(
            CheckResult.check_run_id.in_(select(latest_done_run_ids.c.run_id)),
            CheckResult.criterion_id.is_not(None),
        )
        .subquery("criterion_counts")
    )

    # BUG-212: "Needs you" and "In progress" tab badges need real counts
    # too, mirroring `list_manuscripts`'s own `needs_attention`/`checking`
    # predicates exactly (`ingest/service.py`) -- scoped to ALL of the
    # instructor's non-dismissed manuscripts, not just `latest_done_run_
    # ids` above, since both predicates explicitly include manuscripts
    # whose latest run is NOT done (that's the whole point of "checking",
    # and `needs_attention` also covers failed/cancelled runs and failed
    # ingestion with no run at all).
    latest_run_status = (
        select(CheckRun.status)
        .where(CheckRun.manuscript_id == Manuscript.id)
        .order_by(CheckRun.id.desc())
        .limit(1)
        .correlate(Manuscript)
        .scalar_subquery()
    )
    latest_done_run_id = (
        select(CheckRun.id)
        .where(CheckRun.manuscript_id == Manuscript.id, CheckRun.status == CheckRunStatus.done)
        .order_by(CheckRun.id.desc())
        .limit(1)
        .correlate(Manuscript)
        .scalar_subquery()
    )
    per_manuscript_escalation_count = (
        select(func.count(CheckResult.id))
        .where(
            CheckResult.check_run_id == latest_done_run_id,
            CheckResult.criterion_id.is_not(None),
            CheckResult.outcome.in_(NEEDS_REVIEW_OUTCOMES),
        )
        .correlate(Manuscript)
        .scalar_subquery()
    )
    manuscript_scope = (
        Manuscript.instructor_id == instructor_id,
        Manuscript.dismissed_at.is_(None),
        # V-077 (D-028): Library submissions are not check inputs.
        Manuscript.origin == ManuscriptOrigin.check_upload,
        program_condition(program),
    )

    # BUG-211/349: the same current-run predicate as the Review Desk. An older
    # completed report remains readable during a rerun but is not current work.
    has_decision = (
        select(ReadinessReport.id)
        .where(
            ReadinessReport.check_run_id == latest_done_run_id,
            ReadinessReport.decision.is_not(None),
        )
        .correlate(Manuscript)
        .exists()
    )
    queue_counts = (
        select(
            func.count()
            .filter(
                and_(
                    latest_run_status == CheckRunStatus.done,
                    ~has_decision,
                    per_manuscript_escalation_count == 0,
                )
            )
            .label("ready_to_decide_count"),
            func.count()
            .filter(and_(latest_run_status == CheckRunStatus.done, has_decision))
            .label("complete_queue_count"),
            func.count()
            .filter(
                or_(
                    and_(
                        latest_run_status == CheckRunStatus.done,
                        ~has_decision,
                        per_manuscript_escalation_count > 0,
                    ),
                    latest_run_status.in_((CheckRunStatus.failed, CheckRunStatus.cancelled)),
                    and_(
                        latest_run_status.is_(None),
                        Manuscript.ingest_status == IngestStatus.failed,
                    ),
                ),
            )
            .label("needs_attention_count"),
            func.count()
            .filter(
                latest_run_status.in_(
                    (
                        CheckRunStatus.queued,
                        CheckRunStatus.ingesting,
                        CheckRunStatus.structural,
                        CheckRunStatus.semantic,
                        CheckRunStatus.integrity,
                        CheckRunStatus.aggregating,
                    )
                ),
            )
            .label("checking_count"),
            func.count()
            .filter(
                and_(
                    Manuscript.purged_at.is_(None),
                    Manuscript.ingest_status == IngestStatus.done,
                    latest_run_status.is_(None),
                )
            )
            .label("not_checked_count"),
        )
        .select_from(Manuscript)
        .where(*manuscript_scope)
        .subquery("queue_counts")
    )

    # BUG-216 / F8: one statement gives every aggregate the same PostgreSQL
    # snapshot. Authentication may already have read through this session;
    # preserve that transaction rather than changing isolation or committing it.
    counts = (
        (
            await session.execute(
                select(
                    select(func.count())
                    .select_from(latest_done_run_ids)
                    .scalar_subquery()
                    .label("manuscripts_checked"),
                    *report_counts.c,
                    *criterion_counts.c,
                    *queue_counts.c,
                )
                .select_from(report_counts)
                .join(criterion_counts, true())
                .join(queue_counts, true())
            )
        )
        .mappings()
        .one()
    )
    total_criterion_results = counts["total_criterion_results"]
    escalation_rate = (
        counts["escalated"] / total_criterion_results if total_criterion_results else None
    )

    return DashboardStats(
        manuscripts_checked=counts["manuscripts_checked"],
        ready_count=counts["ready_count"],
        conditionally_ready_count=counts["conditionally_ready_count"],
        not_ready_count=counts["not_ready_count"],
        needs_review_count=counts["needs_review_count"],
        escalations_awaiting_review=counts["escalations_awaiting_review"],
        escalation_rate=escalation_rate,
        escalation_budget=settings.escalation_budget,
        system_underperforming=(
            escalation_rate is not None and escalation_rate > settings.escalation_budget
        ),
        decided_count=counts["decided_count"],
        complete_queue_count=counts["complete_queue_count"],
        ready_to_decide_count=counts["ready_to_decide_count"],
        needs_attention_count=counts["needs_attention_count"],
        checking_count=counts["checking_count"],
        not_checked_count=counts["not_checked_count"],
        program=program,
        panel_progress=await panel_progress(session, select(latest_done_run_ids.c.run_id)),
        # A second statement: the weekly line is its own figure, not one of
        # the counts above that must add up together.
        weekly_finished_checks=await weekly_finished_checks(
            session, instructor_id, settings, program
        ),
    )
