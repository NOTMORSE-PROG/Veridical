"""Which checks a panelist may work on (V-103, D-039).

The whole rule is `reachable_runs`: a panelist reaches a check run when
their account is switched on, they are assigned to the panel of the group
the run's manuscript belongs to, that group and that manuscript belong to
the same instructor, and the check has finished. Every panelist
route goes through `resolve_assigned_run` (or the comments seam's
`can_panelist_reach_run`), so there is one place to read or change it.
"""

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import NotFoundError
from app.models.enums import AccountRole, CheckRunStatus
from app.models.group import Group
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.panel import PanelAssignment
from app.models.run import CheckRun
from app.panel.wording import panel_wording


def reachable_runs(panelist_id: int) -> Select:
    """(check run id, owning instructor id, group id) of every finished
    check this panelist may work on. Filtered further by callers."""
    return (
        select(CheckRun.id, Manuscript.instructor_id, Manuscript.group_id)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        # Groups are always the manuscript owner's own, but the rule does not
        # lean on that: a manuscript filed under another instructor's group
        # must never open it to that group's panel.
        .join(
            Group,
            (Group.id == Manuscript.group_id) & (Group.instructor_id == Manuscript.instructor_id),
        )
        .join(PanelAssignment, PanelAssignment.group_id == Group.id)
        .join(Instructor, Instructor.id == PanelAssignment.panelist_id)
        .where(
            PanelAssignment.panelist_id == panelist_id,
            Instructor.role == AccountRole.panelist,
            Instructor.deactivated_at.is_(None),
            CheckRun.status == CheckRunStatus.done,
        )
    )


async def resolve_assigned_run(session: AsyncSession, panelist_id: int, check_run_id: int) -> int:
    """The id of the instructor who owns the check, so the instructor's own
    report and document builders can be reused for it. A check the panelist
    may not reach is "not found", the same answer as an id that does not
    exist, so its existence is never confirmed."""
    owner_id = await session.scalar(
        reachable_runs(panelist_id)
        .where(CheckRun.id == check_run_id)
        .with_only_columns(Manuscript.instructor_id)
    )
    if owner_id is None:
        raise NotFoundError(panel_wording()["check_not_found"])
    return owner_id


async def can_panelist_reach_run(
    session: AsyncSession, panelist: Instructor, check_run_id: int
) -> bool:
    """The comments seam's question (`app.comments.access.PanelistReach`)."""
    found = await session.scalar(
        reachable_runs(panelist.id)
        .where(CheckRun.id == check_run_id)
        .with_only_columns(CheckRun.id)
    )
    return found is not None
