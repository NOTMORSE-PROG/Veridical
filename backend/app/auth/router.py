"""Auth HTTP surface (F9.1): login, logout, me, and accepting an invite."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import (
    get_current_account,
    get_current_instructor,
    get_optional_account,
)
from app.auth.schemas import ChangePasswordIn, InstructorOut, LoginRequest, SessionStatusOut
from app.auth.service import (
    RateLimitedError,
    WrongPasswordError,
    authenticate,
    change_password,
    create_session,
    delete_session,
    mark_onboarding_dismissed,
    mark_onboarding_replayed,
)
from app.config import Settings, get_settings
from app.db import get_session
from app.errors import UnauthenticatedError
from app.models.instructor import Instructor
from app.models.session import Session
from app.panel.invites import accept_invite, describe_invite
from app.panel.schemas import InviteAcceptIn, InvitePreviewOut

router = APIRouter(prefix="/auth", tags=["auth"])

PUBLIC_INVITE_PATH_PREFIX = "/auth/invite/"


def _set_session_cookie(response: Response, row: Session, settings: Settings) -> None:
    response.set_cookie(
        settings.session_cookie_name,
        row.token,
        max_age=settings.session_ttl_hours * 3600,
        httponly=True,
        secure=settings.session_cookie_secure,
        samesite="lax",
    )


def _client_key(request: Request) -> str:
    # Nobody is signed in on the invite routes, so attempts are counted
    # against the address the request came from.
    return request.client.host if request.client is not None else "unknown"


@router.post("/login", response_model=InstructorOut)
async def login(
    body: LoginRequest, response: Response, session: Annotated[AsyncSession, Depends(get_session)]
) -> InstructorOut:
    settings = get_settings()
    try:
        instructor = await authenticate(session, body.email, body.password, settings)
    except RateLimitedError as exc:
        raise UnauthenticatedError(
            "Too many failed sign-in attempts. Please try again in a few minutes."
        ) from exc
    if instructor is None:
        raise UnauthenticatedError("Incorrect email or password.")

    row = await create_session(session, instructor, settings)
    _set_session_cookie(response, row, settings)
    return InstructorOut.model_validate(instructor)


@router.post("/logout")
async def logout(
    request: Request, response: Response, session: Annotated[AsyncSession, Depends(get_session)]
) -> dict[str, bool]:
    settings = get_settings()
    token = request.cookies.get(settings.session_cookie_name)
    if token is not None:
        await delete_session(session, token)
    response.delete_cookie(settings.session_cookie_name)
    return {"ok": True}


@router.get("/me", response_model=InstructorOut)
async def me(account: Annotated[Instructor, Depends(get_current_account)]) -> InstructorOut:
    return InstructorOut.model_validate(account)


@router.get("/session", response_model=SessionStatusOut)
async def session_status(
    response: Response,
    instructor: Annotated[Instructor | None, Depends(get_optional_account)],
) -> SessionStatusOut:
    """Return a clean signed-in/signed-out status for public-route probes."""

    response.headers["Cache-Control"] = "no-store"
    return SessionStatusOut(
        instructor=InstructorOut.model_validate(instructor) if instructor is not None else None
    )


@router.post("/password")
async def change_password_route(
    body: ChangePasswordIn,
    request: Request,
    instructor: Annotated[Instructor, Depends(get_current_account)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> dict[str, bool]:
    settings = get_settings()
    # get_current_account already required this cookie to exist and
    # resolve, so it's guaranteed present here too.
    current_token = request.cookies[settings.session_cookie_name]
    try:
        await change_password(
            session, instructor, body.current_password, body.new_password, current_token, settings
        )
    except RateLimitedError as exc:
        raise UnauthenticatedError("Too many attempts. Please try again in a few minutes.") from exc
    except WrongPasswordError as exc:
        raise UnauthenticatedError("Current password is incorrect.") from exc
    return {"ok": True}


@router.post("/onboarding/dismiss", response_model=InstructorOut)
async def dismiss_onboarding(
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> InstructorOut:
    updated = await mark_onboarding_dismissed(session, instructor)
    return InstructorOut.model_validate(updated)


@router.post("/onboarding/replay", response_model=InstructorOut)
async def replay_onboarding(
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> InstructorOut:
    """V-057 (F9.2 follow-up): the coach-mark tour's replay control."""
    updated = await mark_onboarding_replayed(session, instructor)
    return InstructorOut.model_validate(updated)


@router.get("/invite/{token}", response_model=InvitePreviewOut)
async def preview_invite(
    token: str, request: Request, session: Annotated[AsyncSession, Depends(get_session)]
) -> InvitePreviewOut:
    """Who a usable invite link is for. No session: the link is the proof."""
    return await describe_invite(session, token, get_settings(), _client_key(request))


@router.post("/invite/{token}", response_model=InstructorOut)
async def accept_invite_route(
    token: str,
    body: InviteAcceptIn,
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> InstructorOut:
    """Set the password from an invite link and sign the panelist in."""
    settings = get_settings()
    account, row = await accept_invite(
        session, token, body.password, settings, _client_key(request)
    )
    out = InstructorOut.model_validate(account)
    # A browser that was signed in as someone else is signed out of that
    # account, so the earlier session does not stay usable behind the new one.
    earlier = request.cookies.get(settings.session_cookie_name)
    if earlier is not None and earlier != row.token:
        await delete_session(session, earlier)
    _set_session_cookie(response, row, settings)
    return out
