"""Who may read, write and delete comments on a check (V-104, D-039).

Every comment route asks `comment_access` and nothing else, so the whole
rule lives in this file:

- the instructor who owns the check reads every comment on it, writes and
  edits their own, and may delete anyone's;
- a panelist reads and changes only their own comments, and only on a
  check that `can_panelist_reach_run` says they were given.

Panel assignments are not stored yet, so the answer for panelists today is
always "not reachable" and every panelist comment route answers 404. When
assignments land, only `no_panelist_reach` (or the dependency that supplies
it) changes; tests already cover the panelist branch by injecting a reach
that says yes.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import AccountRole
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.run import CheckRun

# (session, panelist account, check run id) -> may this panelist work on it?
PanelistReach = Callable[[AsyncSession, Instructor, int], Awaitable[bool]]


async def no_panelist_reach(session: AsyncSession, panelist: Instructor, check_run_id: int) -> bool:
    """Today's rule: no panelist has been given any check.

    TODO(V-103): answer from the panel assignment of the manuscript's group
    once that table exists.
    """
    return False


def get_panelist_reach() -> PanelistReach:
    """FastAPI dependency, so tests and the later assignment work can swap
    the rule without touching the routes."""
    return no_panelist_reach


@dataclass(frozen=True)
class CommentAccess:
    check_run_id: int
    manuscript_id: int
    account_id: int
    # False = only the account's own comments are visible.
    read_all: bool
    can_write: bool
    can_delete_any: bool


async def comment_access(
    session: AsyncSession,
    account: Instructor,
    check_run_id: int,
    *,
    can_panelist_reach_run: PanelistReach = no_panelist_reach,
) -> CommentAccess | None:
    """None means the account may not know this check exists (answer 404)."""
    row = (
        await session.execute(
            select(CheckRun.id, Manuscript.id, Manuscript.instructor_id)
            .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
            .where(CheckRun.id == check_run_id)
        )
    ).one_or_none()
    if row is None:
        return None
    run_id, manuscript_id, owner_id = row
    if account.role == AccountRole.instructor:
        if owner_id != account.id:
            return None
        return CommentAccess(
            run_id, manuscript_id, account.id, read_all=True, can_write=True, can_delete_any=True
        )
    if account.role == AccountRole.panelist:
        if not await can_panelist_reach_run(session, account, run_id):
            return None
        return CommentAccess(
            run_id, manuscript_id, account.id, read_all=False, can_write=True, can_delete_any=False
        )
    return None
