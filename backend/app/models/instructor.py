from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import BigInteger, DateTime, Enum, ForeignKey, LargeBinary, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, PkCreatedMixin
from app.models.enums import AccountRole

if TYPE_CHECKING:
    from app.models.manuscript import Manuscript
    from app.models.rubric import Rubric


class Instructor(Base, PkCreatedMixin):
    """An account. The table keeps its first name, from when instructors
    were the only kind; `role` now tells instructors and panelists apart."""

    __tablename__ = "instructor"

    # 320 = RFC 5321 max address length.
    email: Mapped[str] = mapped_column(String(320), unique=True)
    display_name: Mapped[str] = mapped_column(String(200))
    # NULL = cannot sign in yet: a panelist has no password until they open
    # their invite link and choose one.
    password_hash: Mapped[str | None] = mapped_column(String(255))
    role: Mapped[AccountRole] = mapped_column(
        Enum(AccountRole, native_enum=False, length=20), server_default=AccountRole.instructor
    )
    # The instructor who invited this panelist and is the only one who can
    # manage the account, so the panelist goes if that instructor is ever
    # removed. NULL for instructors.
    created_by_instructor_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("instructor.id", ondelete="CASCADE"), index=True
    )
    # Set = the account is switched off: no sign-in, and its sessions stop
    # working. The row stays so everything it wrote keeps its author.
    deactivated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # NULL = hasn't dismissed the first-run welcome banner yet (V-055,
    # Flow A). Persisted server-side, not session-only, so it survives
    # logout and a different browser.
    onboarding_dismissed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # V-052 (BYOK): Fernet-encrypted, never plaintext at rest. NULL = uses
    # the shared pool key. Never serialized in any API response schema --
    # settings.py's SettingsOut exposes only `has_own_api_key: bool`.
    gemini_api_key_encrypted: Mapped[bytes | None] = mapped_column(LargeBinary)

    rubrics: Mapped[list["Rubric"]] = relationship(back_populates="instructor")
    manuscripts: Mapped[list["Manuscript"]] = relationship(back_populates="instructor")
