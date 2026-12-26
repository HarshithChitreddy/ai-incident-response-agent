"""Public demo mode (PUBLIC_DEMO=true): a dashboard strangers can use without a login.

Everyone shares one database, so visitors can only fire the bundled sample alerts,
can't leave free text for each other, and have a limited number of AI runs. What
they create is deleted after an hour, and the starting incidents come back.
"""

import asyncio
import hashlib
import hmac
import ipaddress
import json
import logging
import secrets
import time
import uuid
from collections import deque
from datetime import datetime, timedelta
from typing import Any

from fastapi import HTTPException, Request
from sqlalchemy import ColumnElement, DateTime, Uuid, delete, insert, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings, get_settings
from app.models import (
    AgentRun,
    AlertEvent,
    Incident,
    Resolution,
    SlackMessage,
    TraceStep,
    utcnow,
)
from app.schemas.alert import AlertmanagerWebhook

logger = logging.getLogger("uvicorn.error")

SNAPSHOT_FILE = "demo_incidents.json"
FIRED_PREFIX = "demo-"  # fingerprints of incidents a visitor created
# Fingerprints are visible in the API, so visitors are only named by a keyed hash
VISITOR_KEY = secrets.token_bytes(32)
KEEP_FOR = timedelta(hours=1)
SNAPSHOT_MODELS = (Incident, AlertEvent, Resolution, AgentRun, TraceStep, SlackMessage)
# When the incident happened, which has to keep matching the sample logs and metrics.
# Every other timestamp is when the app did something, and is moved to look recent.
INCIDENT_TIMES = {"started_at", "resolved_at"}


class RunLimiter:
    """Sliding-window limits on AI runs. In memory, which is enough for one process."""

    def __init__(self) -> None:
        self._everyone: deque[float] = deque()
        self._visitors: dict[str, deque[float]] = {}

    @staticmethod
    def _prune(times: deque[float], now: float, window: float) -> None:
        while times and now - times[0] >= window:
            times.popleft()

    def take(self, visitor: str, settings: Settings) -> None:
        if settings.demo_ends_at and utcnow() >= settings.demo_ends_at:
            raise HTTPException(403, "This live demo has ended. The code is still on GitHub.")
        now = time.monotonic()
        self._prune(self._everyone, now, 86400)
        for key in list(self._visitors):
            self._prune(self._visitors[key], now, 600)
            if not self._visitors[key]:
                del self._visitors[key]
        mine = self._visitors.get(visitor, deque())
        if len(mine) >= settings.demo_runs_per_visitor:
            raise HTTPException(429, "You've used your AI runs for now. Try again in 10 minutes.")
        if len(self._everyone) >= settings.demo_runs_per_day:
            logger.warning("demo limit reached: AI runs for the day")
            raise HTTPException(429, "The demo has used its AI runs for today. Try again tomorrow.")
        if sum(now - at < 3600 for at in self._everyone) >= settings.demo_runs_per_hour:
            logger.warning("demo limit reached: AI runs for the hour")
            raise HTTPException(429, "The demo has used its AI runs for this hour. Try again later.")
        mine.append(now)
        self._visitors[visitor] = mine
        self._everyone.append(now)

    def clear(self) -> None:
        self._everyone.clear()
        self._visitors.clear()


run_limiter = RunLimiter()


def visitor_of(request: Request) -> str:
    # Cloud Run appends the real address, so only the last entry can be trusted
    forwarded = request.headers.get("x-forwarded-for", "").rsplit(",", 1)[-1].strip()
    address = forwarded or (request.client.host if request.client else "")
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return address
    if ip.version == 6:  # one connection owns a whole /64, so count that as one visitor
        return str(ipaddress.ip_network((ip, 64), strict=False))
    return address


def limit_ai_run(request: Request) -> None:
    settings = get_settings()
    if settings.public_demo:
        run_limiter.take(visitor_of(request), settings)


async def refuse_in_demo() -> None:
    if get_settings().public_demo:
        raise HTTPException(403, "The public demo doesn't accept alerts from outside")


def sample_alerts() -> dict[str, dict[str, Any]]:
    return json.loads((get_settings().data_dir / "sample_alerts.json").read_text())


def fired_by(visitor: str) -> str:
    """How the fingerprints of this visitor's incidents start."""
    name = hmac.new(VISITOR_KEY, visitor.encode(), hashlib.sha256).hexdigest()[:16]
    return f"{FIRED_PREFIX}{name}-"


def listed_for(request: Request) -> ColumnElement[bool]:
    """The starting incidents plus this visitor's own, not everyone else's."""
    return or_(
        Incident.fingerprint.not_like(f"{FIRED_PREFIX}%"),
        Incident.fingerprint.startswith(fired_by(visitor_of(request))),
    )


def visitor_alert(scenario: str, visitor: str) -> AlertmanagerWebhook:
    """A sample alert under its own fingerprint, so each visitor gets a fresh incident."""
    payload = sample_alerts()[scenario]
    for alert in payload["alerts"]:
        alert["fingerprint"] = f"{fired_by(visitor)}{uuid.uuid4().hex[:16]}"
    return AlertmanagerWebhook.model_validate(payload)


def replayed_resolution_time(incident: Incident) -> datetime:
    """Sample alerts carry a fixed past date. Count from when the app received this
    one, so resolving it takes minutes rather than months."""
    created = incident.created_at
    if created.tzinfo is None:  # SQLite drops the timezone
        created = created.replace(tzinfo=utcnow().tzinfo)
    return incident.started_at + max(utcnow() - created, timedelta(minutes=1))


def _load_value(column, value: Any, shift: timedelta) -> Any:
    if value is None:
        return None
    if isinstance(column.type, DateTime):
        moment = datetime.fromisoformat(value)
        return moment if column.name in INCIDENT_TIMES and column.table.name == "incidents" else moment + shift
    if isinstance(column.type, Uuid):
        return uuid.UUID(value)
    return value


async def load_snapshot(db: AsyncSession) -> None:
    """Put the starting incidents back exactly as recorded, with recent timestamps."""
    path = get_settings().data_dir / SNAPSHOT_FILE
    snapshot = json.loads(path.read_text())
    newest = max(datetime.fromisoformat(row["created_at"]) for row in snapshot["incidents"])
    shift = utcnow() - timedelta(minutes=6) - newest
    ids = [uuid.UUID(row["id"]) for row in snapshot["incidents"]]
    await db.execute(delete(Incident).where(Incident.id.in_(ids)))
    for model in SNAPSHOT_MODELS:
        columns = model.__table__.columns
        rows = [
            {name: _load_value(columns[name], value, shift) for name, value in row.items()}
            for row in snapshot[model.__tablename__]
        ]
        if rows:
            await db.execute(insert(model.__table__), rows)
    await db.commit()


async def tidy(db: AsyncSession) -> None:
    """Drop visitors' old incidents, and restore the starting ones if any were resolved."""
    cutoff = utcnow() - KEEP_FOR
    await db.execute(
        delete(Incident).where(
            Incident.fingerprint.startswith(FIRED_PREFIX), Incident.created_at < cutoff
        )
    )
    await db.commit()
    snapshot = json.loads((get_settings().data_dir / SNAPSHOT_FILE).read_text())
    was_open = [uuid.UUID(r["id"]) for r in snapshot["incidents"] if r["status"] == "open"]
    touched = (
        await db.scalars(
            select(Incident.updated_at).where(Incident.id.in_(was_open), Incident.status != "open")
        )
    ).all()
    # give whoever resolved one time to read its postmortem
    settled = (utcnow() - timedelta(minutes=15)).replace(tzinfo=None)
    if touched and all(at.replace(tzinfo=None) < settled for at in touched):
        await load_snapshot(db)


async def keep_tidy(factory: async_sessionmaker[AsyncSession]) -> None:
    while True:
        await asyncio.sleep(60)
        try:
            async with factory() as db:
                await tidy(db)
        except Exception:
            logger.exception("demo cleanup failed")
