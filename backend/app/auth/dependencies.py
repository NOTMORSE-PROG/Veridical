"""FastAPI dependencies: who is signed in, and what their role may reach
(F9.1, CODING.md §2).

``get_current_instructor`` is the guard on every instructor route. It is
built on ``get_current_account``, so a panelist's session is recognised and
then refused, which closes each of those routes to panelists without any
change to the routes themselves.
"""

from typing import Annotated

from fastapi import Depends, Header, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app import messages
from app.auth.service import get_account_by_token
from app.config import get_settings
from app.db import DbInt, get_session
from app.errors import ActorContextChangedError, ForbiddenError, UnauthenticatedError
from app.models.enums import AccountRole
from app.models.instructor import Instructor


async def get_optional_account(
    request: Request, session: Annotated[AsyncSession, Depends(get_session)]
) -> Instructor | None:
    """Resolve the browser session without treating signed-out as an error.

    This is deliberately separate from ``get_current_account``: only the
    read-only session-status route uses it. Authorization guards remain strict.
    """

    settings = get_settings()
    token = request.cookies.get(settings.session_cookie_name)
    if token is None:
        return None
    return await get_account_by_token(session, token)


async def get_current_account(
    request: Request, session: Annotated[AsyncSession, Depends(get_session)]
) -> Instructor:
    """The signed-in account, whichever role it has. Only for routes that
    every account may use, such as reading its own name or signing out."""
    settings = get_settings()
    token = request.cookies.get(settings.session_cookie_name)
    if token is None:
        raise UnauthenticatedError("Not signed in.")
    account = await get_account_by_token(session, token)
    if account is None:
        raise UnauthenticatedError("Session expired or invalid. Please sign in again.")
    return account


async def get_current_instructor(
    account: Annotated[Instructor, Depends(get_current_account)],
) -> Instructor:
    if account.role != AccountRole.instructor:
        raise ForbiddenError(messages.ROLE_FORBIDDEN)
    return account


async def get_current_panelist(
    account: Annotated[Instructor, Depends(get_current_account)],
) -> Instructor:
    if account.role != AccountRole.panelist:
        raise ForbiddenError(messages.ROLE_FORBIDDEN)
    return account


async def get_upload_instructor(
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    expected_instructor: Annotated[
        DbInt | None, Header(alias="X-Veridical-Expected-Instructor", ge=1)
    ] = None,
) -> Instructor:
    """F1/F2/F9: optional intent assertion; authentication remains authoritative.

    Updated upload forms bind their captured actor before application upload
    bookkeeping. This is neither an actor selector nor request idempotency.
    Omitted assertions preserve the existing authenticated API contract.
    """
    if expected_instructor is not None and expected_instructor != instructor.id:
        raise ActorContextChangedError(messages.UPLOAD_ACTOR_CONTEXT_CHANGED)
    return instructor
