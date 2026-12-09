"""The freeze that follows a recorded result (D-043).

Once the chair records a group's result for a check, the score sheets and the
panel's actions on findings stay as they were until the chair reopens it, so
the record always describes what it was made from."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import PanelResultRecordedError
from app.models.run import ReadinessReport
from app.panel.wording import panel_wording


async def result_is_recorded(session: AsyncSession, check_run_id: int) -> bool:
    decision = await session.scalar(
        select(ReadinessReport.decision).where(ReadinessReport.check_run_id == check_run_id)
    )
    return decision is not None


async def ensure_result_open(session: AsyncSession, check_run_id: int) -> None:
    if await result_is_recorded(session, check_run_id):
        raise PanelResultRecordedError(panel_wording()["result_recorded"])
