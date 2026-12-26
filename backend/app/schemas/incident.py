import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class AlertEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    status: str
    payload: dict
    received_at: datetime


class IncidentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    fingerprint: str
    alertname: str
    service: str
    severity: str
    status: str
    title: str
    description: str
    labels: dict
    annotations: dict
    started_at: datetime
    resolved_at: datetime | None
    created_at: datetime
    updated_at: datetime


class IncidentSummaryOut(IncidentOut):
    """A list row: the incident plus what its latest triage concluded."""

    triage_status: str | None = None  # running | completed | failed; None if never triaged
    root_cause: str | None = None
    cause_commit_sha: str | None = None
    cause_commit_message: str | None = None


class ResolutionIn(BaseModel):
    how: Literal["rollback", "other", "self"]
    commit: str | None = Field(default=None, pattern=r"^[0-9a-f]{7,40}$")
    note: str = Field(default="", max_length=500)
    cause_correct: Literal["yes", "no", "unsure"] | None = None

    @model_validator(mode="after")
    def _check(self) -> "ResolutionIn":
        self.note = " ".join(self.note.split())
        if self.how == "rollback" and not self.commit:
            raise ValueError("a rollback needs the commit that was rolled back")
        if self.how == "other" and not self.note:
            raise ValueError("say what fixed it")
        return self


class ResolutionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    how: str
    commit: str | None
    note: str
    cause_correct: str | None
    created_at: datetime


class IncidentDetailOut(IncidentOut):
    events: list[AlertEventOut]
    resolution: ResolutionOut | None


class WebhookIngestResult(BaseModel):
    """Summary of what one webhook delivery did, keyed by incident id."""

    created: list[uuid.UUID]
    updated: list[uuid.UUID]
    resolved: list[uuid.UUID]
    ignored: int
