import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, field_validator

from app import messages
from app.auth.schemas import NewPassword
from app.db import DbText

# The address is only a sign-in name here (no mail is ever sent), so this
# checks the shape a person would recognise as an address and nothing more.
_EMAIL_SHAPE = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")
# The widths of instructor.email and instructor.display_name.
_EMAIL_MAX_CHARS = 320
_DISPLAY_NAME_MAX_CHARS = 200

InviteState = Literal["pending", "accepted", "expired", "revoked"]


class PanelistCreateIn(BaseModel):
    display_name: DbText
    email: DbText

    @field_validator("display_name")
    @classmethod
    def _name_is_present(cls, value: str) -> str:
        name = " ".join(value.split())
        if not name or len(name) > _DISPLAY_NAME_MAX_CHARS:
            raise ValueError(
                messages.PANELIST_NAME_INVALID.format(max_chars=_DISPLAY_NAME_MAX_CHARS)
            )
        return name

    @field_validator("email")
    @classmethod
    def _email_is_an_address(cls, value: str) -> str:
        # Sign-in looks addresses up in lower case, so they are stored that way.
        email = value.strip().lower()
        if len(email) > _EMAIL_MAX_CHARS or _EMAIL_SHAPE.fullmatch(email) is None:
            raise ValueError(messages.PANELIST_EMAIL_INVALID)
        return email


class PanelistOut(BaseModel):
    id: int
    email: str
    display_name: str
    created_at: datetime
    deactivated_at: datetime | None
    # False until the panelist has opened a link and chosen a password.
    has_password: bool
    # The state of the newest link only; the link itself is never returned.
    invite_state: InviteState
    invite_expires_at: datetime | None


class PanelistInviteOut(BaseModel):
    """The one response that carries the link. It cannot be read again:
    only the token's hash is kept, so a lost link is replaced, not shown."""

    panelist: PanelistOut
    invite_url: str
    invite_expires_at: datetime


class PaginatedPanelists(BaseModel):
    items: list[PanelistOut]
    total: int
    page: int
    page_size: int


class InvitePreviewOut(BaseModel):
    display_name: str
    email: str
    expires_at: datetime


class InviteAcceptIn(BaseModel):
    password: NewPassword
