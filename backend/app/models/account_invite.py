from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, PkCreatedMixin


class AccountInvite(Base, PkCreatedMixin):
    """A one-time link that lets a panelist set their password (F9, V-100).

    Only the SHA-256 of the link's token is stored, so reading this table is
    not enough to accept an invite. Rows are never deleted while the account
    exists: a link is spent (`used_at`), withdrawn (`revoked_at`) or left to
    expire, which keeps the history of who was invited when.
    """

    __tablename__ = "account_invite"

    # Hex SHA-256 is always 64 characters.
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    account_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("instructor.id", ondelete="CASCADE"), index=True
    )
    created_by_instructor_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("instructor.id", ondelete="CASCADE")
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
