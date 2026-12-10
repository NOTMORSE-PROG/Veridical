"""The freeze that follows a recorded result (D-043).

Once the chair records a group's result for a check, the score sheets and the
panel's actions on findings stay as they were until the chair reopens it, so
the record always describes what it was made from."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import PanelResultRecordedError
from app.models.run import ReadinessReport
from app.panel.wording import panel_wording
from app.report.assessment import lock_assessment


async def result_is_recorded(session: AsyncSession, check_run_id: int) -> bool:
    decision = await session.scalar(
        select(ReadinessReport.decision).where(ReadinessReport.check_run_id == check_run_id)
    )
    return decision is not None


async def ensure_result_open(session: AsyncSession, check_run_id: int) -> None:
    if await result_is_recorded(session, check_run_id):
        raise PanelResultRecordedError(panel_wording()["result_recorded"])


async def lock_open_result(session: AsyncSession, check_run_id: int) -> None:
    """Take the report's row lock and refuse if a result is recorded by now.

    Recording a result takes this same lock, so a sheet or finding change that
    started before the chair recorded cannot commit after it: whichever gets
    the lock first wins, and the other sees the outcome. Every write that the
    freeze covers takes the lock before it touches its own rows, which keeps
    the lock order the same everywhere (report first, then sheets).
    """
    report = await lock_assessment(session, check_run_id, write=True)
    if report is not None and report.decision is not None:
        raise PanelResultRecordedError(panel_wording()["result_recorded"])
