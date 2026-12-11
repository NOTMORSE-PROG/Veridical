"""The result recorded for a check, as the report, the share link and the
PDF state it (D-043): what was decided, who recorded it, when, and which
panel members had not submitted a sheet at that moment."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import AccountRole
from app.models.instructor import Instructor
from app.models.run import ReadinessReport
from app.report.schemas import ResultRecordOut


async def result_record(
    session: AsyncSession, report: ReadinessReport | None, *, for_panelist: bool = False
) -> ResultRecordOut | None:
    """With `for_panelist`, an instructor's earlier decision shows who, what
    and when but not the note the instructor wrote: that was never written for
    the panel to read."""
    if report is None or report.decision is None:
        return None
    account = (
        await session.get(Instructor, report.decided_by_instructor_id)
        if report.decided_by_instructor_id is not None
        else None
    )
    role = None
    if account is not None:
        role = "panel_chair" if account.role == AccountRole.panelist else "instructor"
    return ResultRecordOut(
        decision=report.decision.value,
        note=None if for_panelist and role == "instructor" else report.decision_note,
        recorded_by_name=account.display_name if account is not None else None,
        recorded_by_role=role,
        recorded_at=report.decided_at,
        missing_sheets=report.decision_missing_sheets,
        missing_sheet_count=(
            len(report.decision_missing_sheets)
            if report.decision_missing_sheets is not None
            else None
        ),
    )
