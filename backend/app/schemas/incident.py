import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict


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


class IncidentDetailOut(IncidentOut):
    events: list[AlertEventOut]


class WebhookIngestResult(BaseModel):
    """Summary of what one webhook delivery did, keyed by incident id."""

    created: list[uuid.UUID]
    updated: list[uuid.UUID]
    resolved: list[uuid.UUID]
    ignored: int
