from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, Field

from app.db import DbText
from app.models.enums import AccountRole

# The one password rule, shared by changing a password and by choosing the
# first one from an invite link. 8 = OWASP's own minimum baseline (same
# security-engineering-constant class as security.py's hasher params, not
# a business threshold an instructor would ever configure -- see that
# module's own docstring).
NewPassword = Annotated[str, Field(min_length=8)]


class LoginRequest(BaseModel):
    email: DbText
    password: str


class ChangePasswordIn(BaseModel):
    current_password: str
    new_password: NewPassword


class InstructorOut(BaseModel):
    id: int
    email: str
    display_name: str
    # Which screens the account may use; the client routes on this.
    role: AccountRole
    onboarding_dismissed_at: datetime | None = None

    model_config = {"from_attributes": True}


class SessionStatusOut(BaseModel):
    """Public, read-only browser-session projection.

    A missing or expired session is an expected state on public routes, so this
    projection returns ``instructor=None`` with HTTP 200. It grants no access;
    protected routes continue to use ``get_current_instructor`` and return 401.
    The field keeps its name for existing clients; it holds whichever account
    is signed in, and ``role`` says whether that is an instructor or a panelist.
    """

    instructor: InstructorOut | None
