"""A panelist's actions on findings (D-043).

The panel acts on findings together: there is one state per finding, and
every panelist, the chair and the instructor see the same thing, with who
acted recorded in the audit. These are the instructor's own finding services
(`app.flags.service`), reached through `resolve_assigned_run` so a panelist
touches only checks of groups they sit on, and only findings of that very
check. The services keep authorising by the owning instructor's id; the
panelist is passed as the acting account so the audit names them.

What comes back is cut for a panelist the way the rest of their review is:
no instructor report is returned, only the changed findings and the
panelist's own view of the report.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import NotFoundError
from app.flags.schemas import (
    AnnotateFlagIn,
    BulkResolveFlagsIn,
    ConfirmCitationSourceIn,
    ConfirmFindingIn,
    CorrectStatValuesIn,
    OverrideFlagIn,
)
from app.flags.service import (
    annotate_flag,
    bulk_resolve_flags,
    confirm_citation_source,
    confirm_finding,
    correct_flag_values,
    override_flag,
    restore_flag,
)
from app.models.run import CheckResult, Flag
from app.panel.findings_read import finding_history
from app.panel.freeze import ensure_result_open
from app.panel.reach import resolve_assigned_run
from app.panel.review import panelist_report
from app.panel.sheet_schemas import (
    FindingHistoryOut,
    PanelistFindingActionOut,
    PanelistReportOut,
)
from app.panel.wording import panel_wording

ROLE = "panelist"


async def _reach(
    session: AsyncSession,
    panelist_id: int,
    check_run_id: int,
    flag_id: int | None = None,
    *,
    writing: bool = True,
) -> int:
    """The owning instructor's id, once the panelist reaches the check, the
    finding is one of that check's, and (for a change) no result is recorded."""
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    if flag_id is not None:
        found = await session.scalar(
            select(Flag.id)
            .join(CheckResult, CheckResult.id == Flag.check_result_id)
            .where(Flag.id == flag_id, CheckResult.check_run_id == check_run_id)
        )
        if found is None:
            raise NotFoundError(panel_wording()["finding_not_found"])
    if writing:
        await ensure_result_open(session, check_run_id)
    return owner_id


async def _answer(
    session: AsyncSession,
    panelist_id: int,
    check_run_id: int,
    flag_ids: list[int],
    *,
    unchanged_ids: list[int] | None = None,
    batch_id: str | None = None,
) -> PanelistFindingActionOut:
    report: PanelistReportOut = await panelist_report(session, panelist_id, check_run_id)
    # Ends the read transaction, which holds the assessment's share lock.
    await session.commit()
    wanted = set(flag_ids)
    return PanelistFindingActionOut(
        flags=[flag for flag in report.flags if flag.id in wanted],
        unchanged_ids=unchanged_ids or [],
        batch_id=batch_id,
        report=report,
    )


async def annotate(
    session: AsyncSession, panelist_id: int, check_run_id: int, flag_id: int, body: AnnotateFlagIn
) -> PanelistFindingActionOut:
    owner_id = await _reach(session, panelist_id, check_run_id, flag_id)
    await annotate_flag(
        session,
        flag_id,
        owner_id,
        body.annotation,
        actor_id=panelist_id,
        actor_role=ROLE,
        check_run_id=check_run_id,
        require_open_result=True,
    )
    return await _answer(session, panelist_id, check_run_id, [flag_id])


async def dismiss(
    session: AsyncSession, panelist_id: int, check_run_id: int, flag_id: int, body: OverrideFlagIn
) -> PanelistFindingActionOut:
    owner_id = await _reach(session, panelist_id, check_run_id, flag_id)
    await override_flag(
        session,
        flag_id,
        owner_id,
        body.reason,
        expected_revision=body.expected_revision,
        actor_id=panelist_id,
        actor_role=ROLE,
        check_run_id=check_run_id,
    )
    return await _answer(session, panelist_id, check_run_id, [flag_id])


async def restore(
    session: AsyncSession, panelist_id: int, check_run_id: int, flag_id: int, body: OverrideFlagIn
) -> PanelistFindingActionOut:
    """Put a dismissed finding back to open, with a reason. Only while no
    result is recorded; the history keeps the dismissal and this entry."""
    owner_id = await _reach(session, panelist_id, check_run_id, flag_id)
    await restore_flag(
        session,
        flag_id,
        owner_id,
        body.reason,
        expected_revision=body.expected_revision,
        actor_id=panelist_id,
        actor_role=ROLE,
        check_run_id=check_run_id,
    )
    return await _answer(session, panelist_id, check_run_id, [flag_id])


async def confirm(
    session: AsyncSession,
    panelist_id: int,
    check_run_id: int,
    flag_id: int,
    body: ConfirmFindingIn,
) -> PanelistFindingActionOut:
    owner_id = await _reach(session, panelist_id, check_run_id, flag_id)
    await confirm_finding(
        session,
        flag_id,
        owner_id,
        body.note,
        expected_revision=body.expected_revision,
        actor_id=panelist_id,
        actor_role=ROLE,
        check_run_id=check_run_id,
    )
    return await _answer(session, panelist_id, check_run_id, [flag_id])


async def confirm_source(
    session: AsyncSession,
    panelist_id: int,
    check_run_id: int,
    flag_id: int,
    body: ConfirmCitationSourceIn,
) -> PanelistFindingActionOut:
    owner_id = await _reach(session, panelist_id, check_run_id, flag_id)
    await confirm_citation_source(
        session,
        flag_id,
        owner_id,
        body.reason,
        expected_revision=body.expected_revision,
        actor_id=panelist_id,
        actor_role=ROLE,
        check_run_id=check_run_id,
    )
    return await _answer(session, panelist_id, check_run_id, [flag_id])


async def correct_values(
    session: AsyncSession,
    panelist_id: int,
    check_run_id: int,
    flag_id: int,
    body: CorrectStatValuesIn,
) -> PanelistFindingActionOut:
    owner_id = await _reach(session, panelist_id, check_run_id, flag_id)
    await correct_flag_values(
        session,
        flag_id,
        owner_id,
        body.values,
        body.note,
        expected_revision=body.expected_revision,
        actor_id=panelist_id,
        actor_role=ROLE,
        check_run_id=check_run_id,
    )
    return await _answer(session, panelist_id, check_run_id, [flag_id])


async def bulk_resolve(
    session: AsyncSession, panelist_id: int, check_run_id: int, body: BulkResolveFlagsIn
) -> PanelistFindingActionOut:
    owner_id = await _reach(session, panelist_id, check_run_id)
    out = await bulk_resolve_flags(
        session,
        check_run_id,
        owner_id,
        action=body.action,
        flag_ids=body.flag_ids,
        expected_revision=body.expected_revision,
        note=body.note,
        reason=body.reason,
        unopened_count=body.unopened_count,
        actor_id=panelist_id,
        actor_role=ROLE,
    )
    return await _answer(
        session,
        panelist_id,
        check_run_id,
        [flag.id for flag in out.flags],
        unchanged_ids=out.unchanged_ids,
        batch_id=out.batch_id,
    )


async def history(
    session: AsyncSession, panelist_id: int, check_run_id: int, flag_id: int
) -> FindingHistoryOut:
    await _reach(session, panelist_id, check_run_id, flag_id, writing=False)
    return await finding_history(session, check_run_id, flag_id, for_panelist=True)
