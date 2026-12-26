import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, utcnow


class Resolution(Base):
    """What a person said fixed the incident, and whether the agent blamed the
    right thing. No row means nobody said, so nothing may claim to know."""

    __tablename__ = "resolutions"

    incident_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("incidents.id", ondelete="CASCADE"), primary_key=True
    )
    how: Mapped[str] = mapped_column(String(16))  # rollback | other | self
    commit: Mapped[str | None] = mapped_column(String(40))
    note: Mapped[str] = mapped_column(Text, default="")
    cause_correct: Mapped[str | None] = mapped_column(String(8))  # yes | no | unsure
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
