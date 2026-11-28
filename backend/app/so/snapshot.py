"""Each check's own copy of its criteria's Student Outcome tags (V-101).

The copy is made when the check starts, in the same transaction that writes
down its rubrics and pass marks, and reports read only the copy. Editing an
outcome set or retagging a format afterwards therefore changes the next
check, never a finished one. When the program's official outcome list
arrives after checks ran, the instructor replaces one check's copy on
purpose with `refresh_outcome_tags`; after a final decision that needs an
explicit confirmation, and the report then says so.
"""

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import messages
from app.audit.service import write_audit_event
from app.errors import NotFoundError, OutcomeTagsAfterDecisionError
from app.models.manuscript import Manuscript
from app.models.rubric import Criterion
from app.models.run import CheckRun, ReadinessReport
from app.models.student_outcome import (
    CheckRunOutcomeTag,
    SoSet,
    StudentOutcome,
    criterion_student_outcome,
)
from app.pipeline.applied_rubrics import applied_rubric_ids
from app.so.schemas import OutcomeTagsRefreshOut

_tags = criterion_student_outcome


async def snapshot_outcome_tags(
    session: AsyncSession, check_run_id: int, rubric_ids: Sequence[int]
) -> int:
    """Replaces the check's copy with the current tags of every criterion of
    `rubric_ids`. Does not commit. Returns the number of rows written."""
    await session.execute(
        delete(CheckRunOutcomeTag).where(CheckRunOutcomeTag.check_run_id == check_run_id)
    )
    if not rubric_ids:
        return 0
    rows = (
        await session.execute(
            select(_tags.c.criterion_id, StudentOutcome, SoSet.title)
            .join(StudentOutcome, StudentOutcome.id == _tags.c.student_outcome_id)
            .join(SoSet, SoSet.id == StudentOutcome.so_set_id)
            .join(Criterion, Criterion.id == _tags.c.criterion_id)
            .where(Criterion.rubric_id.in_(list(rubric_ids)))
        )
    ).all()
    set_order = {
        set_id: rank
        for rank, set_id in enumerate(sorted({outcome.so_set_id for _, outcome, _ in rows}), 1)
    }
    session.add_all(
        CheckRunOutcomeTag(
            check_run_id=check_run_id,
            criterion_id=criterion_id,
            so_set_id=outcome.so_set_id,
            code=outcome.code,
            outcome_id=outcome.id,
            so_set_title=set_title,
            title=outcome.title,
            set_order=set_order[outcome.so_set_id],
            outcome_position=outcome.position,
        )
        for criterion_id, outcome, set_title in rows
    )
    await session.flush()
    return len(rows)


async def _count(session: AsyncSession, check_run_id: int) -> int:
    return (
        await session.scalar(
            select(func.count())
            .select_from(CheckRunOutcomeTag)
            .where(CheckRunOutcomeTag.check_run_id == check_run_id)
        )
        or 0
    )


async def refresh_outcome_tags(
    session: AsyncSession,
    check_run_id: int,
    instructor_id: int,
    *,
    confirm_after_decision: bool,
) -> OutcomeTagsRefreshOut:
    """Rewrites one check's copy from the tags as they are now. Only the
    instructor who owns the check may; another instructor's check reads as
    not found. A check with a recorded final decision needs
    `confirm_after_decision`, because the report then shows labels the
    decision was not made on; the report says when that happened."""
    check_run = await session.scalar(
        select(CheckRun)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .where(CheckRun.id == check_run_id, Manuscript.instructor_id == instructor_id)
        .with_for_update(of=CheckRun)
    )
    if check_run is None:
        raise NotFoundError(f"No check run with id {check_run_id}.")
    decided_at: datetime | None = await session.scalar(
        select(ReadinessReport.decided_at).where(
            ReadinessReport.check_run_id == check_run_id,
            ReadinessReport.decision.is_not(None),
        )
    )
    after_decision = decided_at is not None
    if after_decision and not confirm_after_decision:
        raise OutcomeTagsAfterDecisionError(messages.SO_REFRESH_AFTER_DECISION)
    before = await _count(session, check_run_id)
    after = await snapshot_outcome_tags(
        session, check_run_id, await applied_rubric_ids(session, check_run)
    )
    refreshed_at = await session.scalar(select(func.now()))
    check_run.outcome_tags_refreshed_at = refreshed_at
    await write_audit_event(
        session,
        event_type="so_tag_snapshot_refreshed",
        check_run_id=check_run_id,
        payload={
            "instructor_id": instructor_id,
            "rows_before": before,
            "rows_after": after,
            "after_decision": after_decision,
        },
    )
    await session.commit()
    return OutcomeTagsRefreshOut(
        check_run_id=check_run_id,
        rows_before=before,
        rows_after=after,
        refreshed_at=refreshed_at,
        after_decision=after_decision,
    )
