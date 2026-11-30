"""Who sits on a capstone group's panel, as the instructor sets it (V-103).

Panelists are assigned to a group, so every finished check of that group's
manuscripts reaches them. An instructor reaches only their own groups and
only panelists they invited; anything else is "not found".

Removing a panelist from a group ends their access to every check of that
group at once (the reach rule needs a live assignment). Their sheets are
not deleted: submitted ones stay as history and drafts stay as they were,
so putting the panelist back lets them carry on. Neither counts in the
panel's means while the panelist is off the panel.
"""

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import messages
from app.audit.service import write_audit_event
from app.config import Settings
from app.errors import NotFoundError, PanelAssignmentInvalidError
from app.groups.service import UNSET_PROGRAM_FILTER
from app.models.enums import AccountRole, CheckRunStatus
from app.models.group import Group, Program
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.panel import PanelAssignment, PanelSheet
from app.models.run import CheckRun
from app.panel.sheet_schemas import (
    GroupPanelOut,
    OverviewCheckOut,
    OverviewGroupOut,
    OverviewPanelistOut,
    OverviewSheetOut,
    PaginatedPanelOverview,
    PanelMemberOut,
)
from app.panel.wording import panel_wording


async def _owned_group(
    session: AsyncSession, instructor_id: int, group_id: int, *, lock: bool = False
) -> Group:
    query = select(Group).where(Group.id == group_id, Group.instructor_id == instructor_id)
    if lock:
        # Two saves of one panel take turns, so neither reads a list the
        # other is halfway through replacing.
        query = query.with_for_update()
    group = await session.scalar(query)
    if group is None:
        raise NotFoundError(panel_wording()["group_not_found"])
    return group


async def _members(session: AsyncSession, group_id: int) -> list[PanelMemberOut]:
    rows = await session.execute(
        select(PanelAssignment, Instructor)
        .join(Instructor, Instructor.id == PanelAssignment.panelist_id)
        .where(PanelAssignment.group_id == group_id)
        .order_by(Instructor.display_name, Instructor.id)
    )
    return [
        PanelMemberOut(
            panelist_id=account.id,
            display_name=account.display_name,
            email=account.email,
            deactivated_at=account.deactivated_at,
            assigned_at=assignment.created_at,
        )
        for assignment, account in rows
    ]


async def get_group_panel(
    session: AsyncSession, instructor_id: int, group_id: int
) -> GroupPanelOut:
    group = await _owned_group(session, instructor_id, group_id)
    return GroupPanelOut(
        group_id=group.id, group_name=group.name, panelists=await _members(session, group.id)
    )


async def set_group_panel(
    session: AsyncSession,
    instructor_id: int,
    group_id: int,
    panelist_ids: list[int],
    settings: Settings,
) -> GroupPanelOut:
    group = await _owned_group(session, instructor_id, group_id, lock=True)
    wanted = list(dict.fromkeys(panelist_ids))
    if len(wanted) > settings.panel_max_panelists_per_group:
        raise PanelAssignmentInvalidError(
            panel_wording()["too_many_panelists"].format(
                max_panelists=settings.panel_max_panelists_per_group
            ),
            reason="too_many_panelists",
            panelist_ids=wanted,
        )
    accounts = {
        account.id: account
        for account in await session.scalars(
            select(Instructor).where(
                Instructor.id.in_(wanted),
                Instructor.role == AccountRole.panelist,
                Instructor.created_by_instructor_id == instructor_id,
            )
        )
    }
    if len(accounts) != len(wanted):
        raise NotFoundError(messages.PANELIST_NOT_FOUND)
    current = set(
        await session.scalars(
            select(PanelAssignment.panelist_id).where(PanelAssignment.group_id == group.id)
        )
    )
    added = [panelist_id for panelist_id in wanted if panelist_id not in current]
    removed = sorted(current - set(wanted))
    # A switched-off account already on the panel may stay listed; it reaches
    # nothing until reactivated. Adding one is refused, so a panel is never
    # built around someone who cannot sign in.
    inactive = [pid for pid in added if accounts[pid].deactivated_at is not None]
    if inactive:
        raise PanelAssignmentInvalidError(
            panel_wording()["panelist_inactive"], reason="panelist_inactive", panelist_ids=inactive
        )
    if removed:
        await session.execute(
            delete(PanelAssignment).where(
                PanelAssignment.group_id == group.id, PanelAssignment.panelist_id.in_(removed)
            )
        )
    for panelist_id in added:
        session.add(
            PanelAssignment(group_id=group.id, panelist_id=panelist_id, assigned_by=instructor_id)
        )
    if added or removed:
        await write_audit_event(
            session,
            event_type="panel_assignment_changed",
            check_run_id=None,
            instructor_id=instructor_id,
            payload={
                "group_id": group.id,
                "instructor_id": instructor_id,
                "added": added,
                "removed": removed,
            },
        )
    await session.commit()
    return GroupPanelOut(
        group_id=group.id, group_name=group.name, panelists=await _members(session, group.id)
    )


def latest_done_runs(group_ids: list[int]):
    """(group id, check run id, finished_at) of each group's newest finished
    check, one row per group."""
    return (
        select(Manuscript.group_id, CheckRun.id, CheckRun.finished_at)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .where(Manuscript.group_id.in_(group_ids), CheckRun.status == CheckRunStatus.done)
        .distinct(Manuscript.group_id)
        .order_by(Manuscript.group_id, CheckRun.finished_at.desc().nulls_last(), CheckRun.id.desc())
    )


async def panel_overview(
    session: AsyncSession,
    instructor_id: int,
    *,
    page: int,
    page_size: int,
    program: str | None = None,
) -> PaginatedPanelOverview:
    """`program` keeps groups of that program, or groups with no program for
    the unset value, so the Overview's program filter narrows this block
    the same way as the others."""
    scope = [Group.instructor_id == instructor_id]
    if program == UNSET_PROGRAM_FILTER:
        scope.append(Group.program_id.is_(None))
    elif program is not None:
        scope.append(Group.program_id.in_(select(Program.id).where(Program.name == program)))
    total = await session.scalar(select(func.count()).select_from(Group).where(*scope))
    groups = list(
        await session.scalars(
            select(Group)
            .where(*scope)
            .order_by(Group.name, Group.id)
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    )
    group_ids = [group.id for group in groups]
    panelists: dict[int, list[OverviewPanelistOut]] = {}
    if group_ids:
        rows = await session.execute(
            select(PanelAssignment.group_id, Instructor)
            .join(Instructor, Instructor.id == PanelAssignment.panelist_id)
            .where(PanelAssignment.group_id.in_(group_ids))
            .order_by(Instructor.display_name, Instructor.id)
        )
        for group_id, account in rows:
            panelists.setdefault(group_id, []).append(
                OverviewPanelistOut(
                    panelist_id=account.id,
                    display_name=account.display_name,
                    deactivated_at=account.deactivated_at,
                )
            )
    latest = (
        {row[0]: row for row in await session.execute(latest_done_runs(group_ids))}
        if group_ids
        else {}
    )
    run_ids = [row[1] for row in latest.values()]
    states: dict[int, dict[int, str]] = {}
    if run_ids:
        for run_id, panelist_id, status in await session.execute(
            select(PanelSheet.check_run_id, PanelSheet.panelist_id, PanelSheet.status).where(
                PanelSheet.check_run_id.in_(run_ids)
            )
        ):
            states.setdefault(run_id, {})[panelist_id] = status.value
    items = []
    for group in groups:
        members = panelists.get(group.id, [])
        latest_check = None
        if group.id in latest:
            _, run_id, finished_at = latest[group.id]
            sheet_states = states.get(run_id, {})
            latest_check = OverviewCheckOut(
                check_run_id=run_id,
                finished_at=finished_at,
                sheets=[
                    OverviewSheetOut(
                        panelist_id=member.panelist_id,
                        state=sheet_states.get(member.panelist_id, "not_started"),
                    )
                    for member in members
                ],
            )
        items.append(
            OverviewGroupOut(
                group_id=group.id,
                group_name=group.name,
                panelists=members,
                latest_check=latest_check,
            )
        )
    return PaginatedPanelOverview(items=items, total=total or 0, page=page, page_size=page_size)
