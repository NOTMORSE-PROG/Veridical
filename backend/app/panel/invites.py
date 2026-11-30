"""One-time invite links: issue, withdraw, look up and accept (F9, V-100).

The link's token is shown once, when it is issued. Only its SHA-256 is
stored and every lookup goes through that hash, so neither the database
nor the audit trail holds anything that could be used to accept an invite.
A link that is unknown, spent, withdrawn or expired gets one and the same
answer, so a guess learns nothing about which links ever existed.
"""

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import messages
from app.audit.service import write_audit_event
from app.auth.rate_limit import LoginRateLimiter
from app.auth.security import hash_password
from app.auth.service import create_session
from app.config import Settings
from app.errors import InviteInvalidError, RateLimitedError
from app.models.account_invite import AccountInvite
from app.models.enums import AccountRole
from app.models.instructor import Instructor
from app.models.session import Session
from app.panel.schemas import InvitePreviewOut

# Statements that change many invite rows at once are written against the
# table, with the returned columns named, and run inside the caller's
# transaction.
_INVITES = AccountInvite.__table__

_invite_limiter: LoginRateLimiter | None = None


def get_invite_limiter(settings: Settings) -> LoginRateLimiter:
    """One limiter for the whole process, so attempts are remembered
    between requests (the same arrangement as the sign-in limiter)."""
    global _invite_limiter
    if _invite_limiter is None:
        _invite_limiter = LoginRateLimiter(
            max_attempts=settings.invite_rate_limit_max_attempts,
            window_seconds=settings.invite_rate_limit_window_seconds,
            max_keys=settings.rate_limit_max_tracked_keys,
        )
    return _invite_limiter


def hash_token(token: str) -> str:
    # surrogatepass: a malformed token from a URL must hash to something
    # that matches no row, not fail while being encoded.
    return hashlib.sha256(token.encode("utf-8", "surrogatepass")).hexdigest()


def invite_url(token: str, settings: Settings) -> str:
    return f"{settings.invite_base_url.rstrip('/')}/invite/{token}"


def _usable(now: datetime) -> tuple[ColumnElement[bool], ...]:
    return (
        _INVITES.c.used_at.is_(None),
        _INVITES.c.revoked_at.is_(None),
        _INVITES.c.expires_at > now,
    )


async def revoke_open_invites(session: AsyncSession, account_id: int) -> list[int]:
    """Withdraw every link for the account that has not been used. Expired
    ones are included, so an account never has two open rows."""
    rows = await session.execute(
        update(_INVITES)
        .where(
            _INVITES.c.account_id == account_id,
            _INVITES.c.used_at.is_(None),
            _INVITES.c.revoked_at.is_(None),
        )
        .values(revoked_at=datetime.now(UTC))
        .returning(_INVITES.c.id)
    )
    return [row.id for row in rows]


async def issue_invite(
    session: AsyncSession, account: Instructor, created_by_instructor_id: int, settings: Settings
) -> tuple[AccountInvite, str]:
    """Create the account's one open link and return it with its token.

    The caller holds a lock on the account row and commits. Any earlier
    link is withdrawn first, so the newest link is the only one that works.
    """
    await revoke_open_invites(session, account.id)
    token = secrets.token_urlsafe(settings.account_invite_token_bytes)
    invite = AccountInvite(
        token_hash=hash_token(token),
        account_id=account.id,
        created_by_instructor_id=created_by_instructor_id,
        expires_at=datetime.now(UTC) + timedelta(hours=settings.account_invite_ttl_hours),
    )
    session.add(invite)
    await session.flush()
    return invite, token


def _refuse(limiter: LoginRateLimiter, client_key: str) -> InviteInvalidError | RateLimitedError:
    """The answer for a link that does not work, counted against the client.

    The limit is looked at only here, never before a link is tried. Clients
    behind one proxy share an address, and a limit checked up front would
    let anyone's bad guesses shut every invited panelist out.
    """
    if limiter.is_blocked(client_key):
        return RateLimitedError(messages.INVITE_RATE_LIMITED)
    limiter.record_failure(client_key)
    return InviteInvalidError(messages.INVITE_INVALID)


def _for_live_panelist(token: str, now: datetime) -> tuple[ColumnElement[bool], ...]:
    """A usable link that belongs to a panelist account that is switched on."""
    return (
        _INVITES.c.token_hash == hash_token(token),
        *_usable(now),
        Instructor.role == AccountRole.panelist,
        Instructor.deactivated_at.is_(None),
    )


async def describe_invite(
    session: AsyncSession, token: str, settings: Settings, client_key: str
) -> InvitePreviewOut:
    """Who a usable link is for, so the page can greet them by name."""
    row = (
        await session.execute(
            select(Instructor.display_name, Instructor.email, _INVITES.c.expires_at)
            .join(_INVITES, _INVITES.c.account_id == Instructor.id)
            .where(*_for_live_panelist(token, datetime.now(UTC)))
        )
    ).first()
    if row is None:
        raise _refuse(get_invite_limiter(settings), client_key)
    return InvitePreviewOut(
        display_name=row.display_name, email=row.email, expires_at=row.expires_at
    )


async def accept_invite(
    session: AsyncSession, token: str, password: str, settings: Settings, client_key: str
) -> tuple[Instructor, Session]:
    """Spend the link, set the password and sign the account in.

    Accepting is also how a password is reset, so every session the account
    already had is ended: whoever held the old password is signed out.
    """
    now = datetime.now(UTC)
    # The account row is locked first and the invite changed second, the
    # same order the instructor's actions use (deactivate, new link, revoke).
    # Taking them the other way round let the two wait on each other forever.
    account = await session.scalar(
        select(Instructor)
        .join(_INVITES, _INVITES.c.account_id == Instructor.id)
        .where(*_for_live_panelist(token, now))
        .with_for_update(of=Instructor)
    )
    invite_id = None
    if account is not None:
        # One statement checks the link again and spends it. A second request
        # with the same link waited for the lock above and finds it used. The
        # statement also names the locked account, so a password can only be
        # set on the account the link was made for.
        invite_id = await session.scalar(
            update(_INVITES)
            .where(
                _INVITES.c.token_hash == hash_token(token),
                _INVITES.c.account_id == account.id,
                *_usable(now),
            )
            .values(used_at=now)
            .returning(_INVITES.c.id)
        )
    if account is None or invite_id is None:
        await session.rollback()
        raise _refuse(get_invite_limiter(settings), client_key)

    # Hashing is slow on purpose, so it is spent only on a link that worked.
    account.password_hash = hash_password(password)
    await session.execute(delete(Session).where(Session.instructor_id == account.id))
    await write_audit_event(
        session,
        event_type="panelist_invite_accepted",
        check_run_id=None,
        # The instructor who invited this panel member sees it in History.
        instructor_id=account.created_by_instructor_id,
        payload={"panelist_id": account.id, "invite_id": invite_id},
    )
    # create_session commits, which makes the spent link, the new password
    # and the new session take effect together or not at all.
    row = await create_session(session, account, settings)
    return account, row
