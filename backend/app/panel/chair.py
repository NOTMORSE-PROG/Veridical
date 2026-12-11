"""The panel chair (D-043): one panelist per group who records the final
result of a check once their own score sheet is in, and can reopen it.

The chair is a mark on the panelist's assignment to the group
(`panel_assignment.is_chair`). Everything a chair does goes through
`resolve_assigned_run` first, so a panelist outside the group never learns
that a check exists, and then through `require_chair`, which refuses another
panelist of the same group with a plain message.
"""

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.errors import ForbiddenError, PanelChairSheetRequiredError, PanelResultRecordedError
from app.models.enums import PanelSheetStatus
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.panel import PanelAssignment, PanelSheet
from app.models.run import CheckRun, ReadinessReport
from app.panel.basis import snapshot_for_run
from app.panel.comparison import load_panel_state
from app.panel.reach import resolve_assigned_run
from app.panel.sheet_schemas import PanelChairOut
from app.panel.sheet_state import has_started
from app.panel.wording import panel_wording
from app.report.schemas import ReportOut
from app.report.service import decide_report, reopen_report


@dataclass(frozen=True)
class GroupChair:
    panelist_id: int
    display_name: str
    deactivated: bool


async def chair_of_group(session: AsyncSession, group_id: int | None) -> GroupChair | None:
    """The group's chair, or None when none is named."""
    if group_id is None:
        return None
    row = (
        await session.execute(
            select(Instructor.id, Instructor.display_name, Instructor.deactivated_at)
            .join(PanelAssignment, PanelAssignment.panelist_id == Instructor.id)
            .where(PanelAssignment.group_id == group_id, PanelAssignment.is_chair.is_(True))
        )
    ).first()
    if row is None:
        return None
    return GroupChair(row.id, row.display_name, row.deactivated_at is not None)


def chair_out(chair: GroupChair | None, viewer_id: int | None) -> PanelChairOut | None:
    if chair is None:
        return None
    return PanelChairOut(
        panelist_id=chair.panelist_id,
        display_name=chair.display_name,
        is_you=viewer_id is not None and chair.panelist_id == viewer_id,
        deactivated=chair.deactivated,
    )


async def run_group_id(session: AsyncSession, check_run_id: int) -> int | None:
    return await session.scalar(
        select(Manuscript.group_id)
        .join(CheckRun, CheckRun.manuscript_id == Manuscript.id)
        .where(CheckRun.id == check_run_id)
    )


async def chair_for_run(session: AsyncSession, check_run_id: int) -> GroupChair | None:
    return await chair_of_group(session, await run_group_id(session, check_run_id))


async def require_chair(session: AsyncSession, panelist_id: int, check_run_id: int) -> int:
    """The owning instructor's id, when this panelist reaches the check and is
    its group's chair. A panelist who does not reach the check gets "not
    found"; one who does but is not the chair is refused."""
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    chair = await chair_for_run(session, check_run_id)
    if chair is None or chair.panelist_id != panelist_id:
        raise ForbiddenError(panel_wording()["chair_only"])
    return owner_id


async def require_chair_to_compare(
    session: AsyncSession, panelist_id: int, check_run_id: int
) -> int:
    """The chair may read the others' submitted sheets only after their own
    is submitted: the same withholding every panelist has."""
    owner_id = await require_chair(session, panelist_id, check_run_id)
    own_submitted = await session.scalar(
        select(PanelSheet.id).where(
            PanelSheet.check_run_id == check_run_id,
            PanelSheet.panelist_id == panelist_id,
            PanelSheet.status == PanelSheetStatus.submitted,
        )
    )
    if own_submitted is None:
        raise PanelChairSheetRequiredError(panel_wording()["chair_comparison_withheld"])
    return owner_id


async def _panel_names(
    session: AsyncSession, check_run_id: int, settings: Settings
) -> tuple[list[str], list[str], int]:
    """Names of the people on the panel now whose sheet is not submitted, and
    of those whose sheet is, and how many of the first have a draft."""
    run = await session.get(CheckRun, check_run_id)
    manuscript = await session.get(Manuscript, run.manuscript_id)
    state = await load_panel_state(session, run, manuscript, settings)
    missing = [seat.display_name for seat in state.seats if seat.on_panel and not seat.counted]
    submitted = [seat.display_name for seat in state.seats if seat.counted]
    drafts = sum(
        1 for seat in state.seats if seat.on_panel and has_started(seat.sheet) and not seat.counted
    )
    return missing, submitted, drafts


async def record_result(
    session: AsyncSession,
    chair_id: int,
    check_run_id: int,
    decision: str,
    note: str | None,
    expected_revision: int,
    settings: Settings,
) -> ReportOut:
    """The chair records the group's result for the check. Their own sheet
    must be submitted first; sheets still missing are named in the record,
    and the panel's points are written down with it. The system's open
    criteria do not hold it back: the panel's sheets do the judging now, and
    the system's reading is only a suggestion.

    The own-sheet check, the missing names and the points all happen once the
    report is locked and the check's sheets are locked, so nothing they read
    can change before the result is written."""
    owner_id = await require_chair(session, chair_id, check_run_id)
    report = await session.scalar(
        select(ReadinessReport).where(ReadinessReport.check_run_id == check_run_id)
    )
    if report is not None and report.decision is not None:
        raise PanelResultRecordedError(panel_wording()["result_recorded"])
    # Reading opened a transaction; the write below starts its own.
    await session.rollback()

    async def inside_lock(locked: AsyncSession) -> tuple[list[str], dict]:
        # Still the chair, now that nothing else can move the panel.
        await require_chair(locked, chair_id, check_run_id)
        sheets = (
            await locked.scalars(
                select(PanelSheet)
                .where(PanelSheet.check_run_id == check_run_id)
                .order_by(PanelSheet.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
        own_submitted = any(
            sheet.panelist_id == chair_id and sheet.status == PanelSheetStatus.submitted
            for sheet in sheets
        )
        if not own_submitted:
            raise PanelChairSheetRequiredError(panel_wording()["chair_sheet_required"])
        missing, submitted_by, drafts = await _panel_names(locked, check_run_id, settings)
        run = await locked.get(CheckRun, check_run_id)
        return missing, await snapshot_for_run(locked, run, submitted_by, drafts)

    return await decide_report(
        session,
        check_run_id,
        owner_id,
        decision,
        note,
        settings,
        expected_revision=expected_revision,
        actor_id=chair_id,
        actor_role="panel_chair",
        panel_chair=True,
        inside_lock=inside_lock,
    )


async def reopen_result(
    session: AsyncSession,
    chair_id: int,
    check_run_id: int,
    reason: str,
    expected_revision: int,
    settings: Settings,
) -> ReportOut:
    owner_id = await require_chair(session, chair_id, check_run_id)
    await session.rollback()

    async def inside_lock(locked: AsyncSession) -> None:
        # Still the chair, now that nothing else can move the panel.
        await require_chair(locked, chair_id, check_run_id)

    return await reopen_report(
        session,
        check_run_id,
        owner_id,
        reason,
        settings,
        expected_revision=expected_revision,
        actor_id=chair_id,
        actor_role="panel_chair",
        inside_lock=inside_lock,
    )
