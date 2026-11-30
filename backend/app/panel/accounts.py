"""Panelist accounts as their instructor manages them (F9, V-100).

Every function takes the acting instructor and only ever reaches panelists
that instructor created. Another instructor's panelist is reported as not
found, the same as an id that does not exist.
"""

from datetime import UTC, datetime

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import messages
from app.audit.service import write_audit_event
from app.config import Settings
from app.errors import ConflictError, EmailInUseError, NotFoundError
from app.models.account_invite import AccountInvite
from app.models.enums import AccountRole
from app.models.instructor import Instructor
from app.models.session import Session
from app.panel.invites import invite_url, issue_invite, revoke_open_invites
from app.panel.schemas import (
    InviteState,
    PaginatedPanelists,
    PanelistCreateIn,
    PanelistInviteOut,
    PanelistOut,
)


def _invite_state(invite: AccountInvite | None, now: datetime) -> InviteState:
    # An account with no link at all has nothing the panelist could open,
    # which is what "revoked" tells the instructor.
    if invite is None or invite.revoked_at is not None:
        return "revoked"
    if invite.used_at is not None:
        return "accepted"
    if invite.expires_at <= now:
        return "expired"
    return "pending"


def _panelist_out(account: Instructor, invite: AccountInvite | None, now: datetime) -> PanelistOut:
    return PanelistOut(
        id=account.id,
        email=account.email,
        display_name=account.display_name,
        created_at=account.created_at,
        deactivated_at=account.deactivated_at,
        has_password=account.password_hash is not None,
        invite_state=_invite_state(invite, now),
        invite_expires_at=invite.expires_at if invite is not None else None,
    )


async def _newest_invites(
    session: AsyncSession, account_ids: list[int]
) -> dict[int, AccountInvite]:
    """The latest link of each account, in one query for the whole page."""
    if not account_ids:
        return {}
    rows = await session.scalars(
        select(AccountInvite)
        .where(AccountInvite.account_id.in_(account_ids))
        .distinct(AccountInvite.account_id)
        .order_by(AccountInvite.account_id, AccountInvite.id.desc())
    )
    return {invite.account_id: invite for invite in rows}


async def _owned_panelist(
    session: AsyncSession, instructor_id: int, panelist_id: int
) -> Instructor:
    """The panelist, locked, or not found if this instructor did not create
    them. The lock makes two changes to one account take turns."""
    account = await session.scalar(
        select(Instructor)
        .where(
            Instructor.id == panelist_id,
            Instructor.role == AccountRole.panelist,
            Instructor.created_by_instructor_id == instructor_id,
        )
        .with_for_update()
    )
    if account is None:
        raise NotFoundError(messages.PANELIST_NOT_FOUND)
    return account


async def _current_out(session: AsyncSession, account: Instructor) -> PanelistOut:
    await session.refresh(account)
    invites = await _newest_invites(session, [account.id])
    return _panelist_out(account, invites.get(account.id), datetime.now(UTC))


async def create_panelist(
    session: AsyncSession, instructor: Instructor, body: PanelistCreateIn, settings: Settings
) -> PanelistInviteOut:
    instructor_id = instructor.id
    taken = await session.scalar(select(Instructor.id).where(Instructor.email == body.email))
    if taken is not None:
        raise EmailInUseError(messages.ACCOUNT_EMAIL_IN_USE)
    account = Instructor(
        email=body.email,
        display_name=body.display_name,
        role=AccountRole.panelist,
        created_by_instructor_id=instructor_id,
    )
    session.add(account)
    try:
        await session.flush()
    except IntegrityError as exc:
        # Two requests for the same address can both pass the check above;
        # the unique index decides, and the loser gets the same answer.
        await session.rollback()
        raise EmailInUseError(messages.ACCOUNT_EMAIL_IN_USE) from exc
    invite, token = await issue_invite(session, account, instructor_id, settings)
    await write_audit_event(
        session,
        event_type="panelist_created",
        check_run_id=None,
        instructor_id=instructor_id,
        payload={"panelist_id": account.id, "instructor_id": instructor_id},
    )
    await write_audit_event(
        session,
        event_type="panelist_invite_issued",
        check_run_id=None,
        instructor_id=instructor_id,
        payload={
            "panelist_id": account.id,
            "instructor_id": instructor_id,
            "invite_id": invite.id,
        },
    )
    await session.commit()
    return PanelistInviteOut(
        panelist=await _current_out(session, account),
        invite_url=invite_url(token, settings),
        invite_expires_at=invite.expires_at,
    )


async def list_panelists(
    session: AsyncSession, instructor_id: int, *, page: int, page_size: int
) -> PaginatedPanelists:
    owned = (
        Instructor.role == AccountRole.panelist,
        Instructor.created_by_instructor_id == instructor_id,
    )
    total = await session.scalar(select(func.count()).select_from(Instructor).where(*owned))
    accounts = list(
        await session.scalars(
            select(Instructor)
            .where(*owned)
            .order_by(Instructor.display_name, Instructor.id)
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    )
    invites = await _newest_invites(session, [account.id for account in accounts])
    now = datetime.now(UTC)
    return PaginatedPanelists(
        items=[_panelist_out(account, invites.get(account.id), now) for account in accounts],
        total=total or 0,
        page=page,
        page_size=page_size,
    )


async def reissue_invite(
    session: AsyncSession, instructor_id: int, panelist_id: int, settings: Settings
) -> PanelistInviteOut:
    """A fresh link, which is also how a forgotten password is replaced.
    The earlier link stops working the moment this one exists."""
    account = await _owned_panelist(session, instructor_id, panelist_id)
    if account.deactivated_at is not None:
        raise ConflictError(messages.PANELIST_DEACTIVATED_NO_INVITE)
    invite, token = await issue_invite(session, account, instructor_id, settings)
    await write_audit_event(
        session,
        event_type="panelist_invite_issued",
        check_run_id=None,
        instructor_id=instructor_id,
        payload={
            "panelist_id": account.id,
            "instructor_id": instructor_id,
            "invite_id": invite.id,
        },
    )
    await session.commit()
    return PanelistInviteOut(
        panelist=await _current_out(session, account),
        invite_url=invite_url(token, settings),
        invite_expires_at=invite.expires_at,
    )


async def revoke_invite(session: AsyncSession, instructor_id: int, panelist_id: int) -> PanelistOut:
    account = await _owned_panelist(session, instructor_id, panelist_id)
    revoked = await revoke_open_invites(session, account.id)
    if revoked:
        await write_audit_event(
            session,
            event_type="panelist_invite_revoked",
            check_run_id=None,
            instructor_id=instructor_id,
            payload={
                "panelist_id": account.id,
                "instructor_id": instructor_id,
                "invite_ids": revoked,
            },
        )
    await session.commit()
    return await _current_out(session, account)


async def deactivate_panelist(
    session: AsyncSession, instructor_id: int, panelist_id: int
) -> PanelistOut:
    """Switch the account off: it cannot sign in, its sessions end now and
    any open link is withdrawn. Nothing the panelist wrote is removed."""
    account = await _owned_panelist(session, instructor_id, panelist_id)
    if account.deactivated_at is None:
        account.deactivated_at = datetime.now(UTC)
        await session.execute(delete(Session).where(Session.instructor_id == account.id))
        revoked = await revoke_open_invites(session, account.id)
        await write_audit_event(
            session,
            event_type="panelist_deactivated",
            check_run_id=None,
            instructor_id=instructor_id,
            payload={
                "panelist_id": account.id,
                "instructor_id": instructor_id,
                "invite_ids": revoked,
            },
        )
    await session.commit()
    return await _current_out(session, account)


async def reactivate_panelist(
    session: AsyncSession, instructor_id: int, panelist_id: int
) -> PanelistOut:
    """Switch the account back on. A panelist who had a password signs in
    with it again; one who never set a password needs a new link."""
    account = await _owned_panelist(session, instructor_id, panelist_id)
    if account.deactivated_at is not None:
        account.deactivated_at = None
        await write_audit_event(
            session,
            event_type="panelist_reactivated",
            check_run_id=None,
            instructor_id=instructor_id,
            payload={"panelist_id": account.id, "instructor_id": instructor_id},
        )
    await session.commit()
    return await _current_out(session, account)
