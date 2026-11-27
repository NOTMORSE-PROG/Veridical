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

# Bulk changes are written against the table itself. Written against the
# mapped class, the statement that spends a link returned its two columns
# in each other's place when several requests ran it at once, which set the
# password on the wrong account.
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


def _refuse_if_blocked(limiter: LoginRateLimiter, client_key: str) -> None:
    if limiter.is_blocked(client_key):
        raise RateLimitedError(messages.INVITE_RATE_LIMITED)


async def describe_invite(
    session: AsyncSession, token: str, settings: Settings, client_key: str
) -> InvitePreviewOut:
    """Who a usable link is for, so the page can greet them by name."""
    limiter = get_invite_limiter(settings)
    _refuse_if_blocked(limiter, client_key)
    row = (
        await session.execute(
            select(Instructor.display_name, Instructor.email, AccountInvite.expires_at)
            .join(Instructor, Instructor.id == AccountInvite.account_id)
            .where(
                AccountInvite.token_hash == hash_token(token),
                *_usable(datetime.now(UTC)),
                Instructor.deactivated_at.is_(None),
            )
        )
    ).first()
    if row is None:
        limiter.record_failure(client_key)
        raise InviteInvalidError(messages.INVITE_INVALID)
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
    limiter = get_invite_limiter(settings)
    _refuse_if_blocked(limiter, client_key)
    # Hashed before the link is looked at, so a link that does not work
    # costs the same time as one that does.
    password_hash = hash_password(password)
    now = datetime.now(UTC)
    # One statement both checks the link and spends it. Two requests with
    # the same link queue on the row, and the second finds it already used.
    claimed = (
        await session.execute(
            update(_INVITES)
            .where(
                _INVITES.c.token_hash == hash_token(token),
                *_usable(now),
                _INVITES.c.account_id.in_(
                    select(Instructor.id).where(Instructor.deactivated_at.is_(None))
                ),
            )
            .values(used_at=now)
            .returning(_INVITES.c.id.label("invite_id"), _INVITES.c.account_id.label("account_id"))
        )
    ).first()
    if claimed is None:
        await session.rollback()
        limiter.record_failure(client_key)
        raise InviteInvalidError(messages.INVITE_INVALID)

    account = await session.get(Instructor, claimed.account_id)
    # The link names its account, so a mismatch here means the statement
    # above was misread; refuse rather than set a password on anyone else.
    owner = await session.scalar(
        select(AccountInvite.account_id).where(AccountInvite.id == claimed.invite_id)
    )
    if account is None or owner != account.id or account.role != AccountRole.panelist:
        await session.rollback()
        raise InviteInvalidError(messages.INVITE_INVALID)
    account.password_hash = password_hash
    await session.execute(delete(Session).where(Session.instructor_id == account.id))
    await write_audit_event(
        session,
        event_type="panelist_invite_accepted",
        check_run_id=None,
        payload={"panelist_id": account.id, "invite_id": claimed.invite_id},
    )
    # create_session commits, which makes the spent link, the new password
    # and the new session take effect together or not at all.
    row = await create_session(session, account, settings)
    return account, row
