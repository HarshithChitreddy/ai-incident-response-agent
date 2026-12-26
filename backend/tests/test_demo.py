import json
import uuid
from datetime import timedelta

import pytest
from app.config import Settings, get_settings
from app.models import AgentRun, Incident, utcnow
from app.services import demo
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import event, select, update
from tests.factories import make_webhook


@pytest.fixture
def public(client, monkeypatch):
    settings = Settings(_env_file=None, public_demo=True, demo_runs_per_hour=5, demo_runs_per_visitor=3)
    for module in ("app.services.demo", "app.api.demo", "app.api.incidents"):
        monkeypatch.setattr(f"{module}.get_settings", lambda: settings)
    client._transport.app.dependency_overrides[get_settings] = lambda: settings
    demo.run_limiter.clear()
    yield client
    demo.run_limiter.clear()


async def fire(client, visitor="1.1.1.1", scenario="high_error_rate"):
    return await client.post(f"/api/v1/demo/alerts/{scenario}", headers={"X-Forwarded-For": visitor})


async def test_demo_routes_are_off_by_default(client):
    assert (await client.get("/api/v1/demo/alerts")).status_code == 404
    assert (await fire(client)).status_code == 404


async def test_each_visitor_gets_a_fresh_investigated_incident(public):
    assert (await public.get("/api/v1/auth/session")).json()["demo"] is True
    assert len((await public.get("/api/v1/demo/alerts")).json()) == 4
    first, second = [(await fire(public)).json()["created"][0] for _ in range(2)]
    assert first != second
    assert (await public.get(f"/api/v1/incidents/{first}/analysis")).status_code == 200


async def test_the_list_hides_what_other_visitors_fired(public, session_factory):
    async with session_factory() as db:
        await demo.load_snapshot(db)
    mine = (await fire(public, "1.1.1.1")).json()["created"][0]

    async def open_for(visitor):
        rows = (await public.get("/api/v1/incidents?status=open", headers={"X-Forwarded-For": visitor})).json()
        return [row["id"] for row in rows]

    assert len(await open_for("2.2.2.2")) == 2
    assert mine in await open_for("1.1.1.1") and len(await open_for("1.1.1.1")) == 3


async def test_outside_alerts_and_unknown_samples_are_refused(public):
    assert (await public.post("/api/v1/alerts/webhook", json=make_webhook())).status_code == 403
    assert (await fire(public, scenario="nope")).status_code == 404


async def test_ai_runs_are_limited_per_visitor_and_overall(public):
    # a visitor can't dodge the limit by adding their own address in front
    codes = [(await fire(public, f"9.9.9.{n}, 1.1.1.1")).status_code for n in range(4)]
    assert codes == [202, 202, 202, 429]
    codes = [(await fire(public, "2.2.2.2")).status_code for _ in range(3)]
    assert codes == [202, 202, 429]


async def test_changing_ipv6_address_does_not_dodge_the_limit(public):
    codes = [(await fire(public, f"2001:db8:1:2::{n}")).status_code for n in range(1, 5)]
    assert codes == [202, 202, 202, 429]
    assert (await fire(public, "2001:db8:1:3::1")).status_code == 202


async def test_resolving_takes_no_free_text_and_reads_as_minutes(public):
    incident = (await fire(public)).json()["created"][0]
    url = f"/api/v1/incidents/{incident}/resolve"
    for body in ({"how": "other", "note": "rude"}, {"how": "self", "note": "rude"}):
        assert (await public.post(url, json=body)).status_code == 403
    done = (await public.post(url, json={"how": "self", "cause_correct": "yes"})).json()
    assert done["status"] == "resolved"
    assert done["resolved_at"].startswith("2026-07-07T14:03")
    markdown = (await public.get(f"/api/v1/incidents/{incident}/postmortem")).json()["markdown"]
    assert "recovered without anyone changing" in markdown


async def test_run_errors_are_not_shown_to_visitors(public, session_factory):
    incident = (await fire(public)).json()["created"][0]
    async with session_factory() as db:
        await db.execute(update(AgentRun).values(error="403 on projects/secret-project"))
        await db.commit()
    runs = (await public.get(f"/api/v1/incidents/{incident}/runs")).text
    assert "secret-project" not in runs and "had a problem" in runs


async def test_cleanup_drops_old_visitor_incidents_and_restores_the_samples(
    public, session_factory, db_engine
):
    @event.listens_for(db_engine.sync_engine, "connect")
    def _(connection, _record):
        connection.execute("PRAGMA foreign_keys=ON")

    async with db_engine.connect() as connection:
        await connection.exec_driver_sql("PRAGMA foreign_keys=ON")
    old, new = [(await fire(public)).json()["created"][0] for _ in range(2)]
    long_ago = utcnow() - timedelta(hours=2)
    async with session_factory() as db:
        await demo.load_snapshot(db)
        samples = [i.id for i in await db.scalars(select(Incident).where(Incident.status == "open"))
                   if not i.fingerprint.startswith("demo-")]
        assert samples
        await db.execute(update(Incident).where(Incident.id == uuid.UUID(old)).values(created_at=long_ago))
        await db.execute(update(Incident).where(Incident.id == samples[0])
                         .values(status="resolved", updated_at=long_ago))
        await db.commit()
        await demo.tidy(db)
        db.expire_all()
        left = {str(i.id): i.status for i in await db.scalars(select(Incident))}
    assert old not in left and new in left
    assert left[str(samples[0])] == "open"


def test_snapshot_is_recorded_from_a_real_model_and_holds_nothing_private():
    text = (get_settings().data_dir / demo.SNAPSHOT_FILE).read_text()
    runs = json.loads(text)["agent_runs"]
    assert runs and all(r["status"] == "completed" and r["model"].startswith("gemini") for r in runs)
    assert "gemini_part" not in text and "projects/" not in text


def test_demo_and_login_cannot_be_combined():
    with pytest.raises(ValidationError, match="PUBLIC_DEMO"):
        Settings(_env_file=None, public_demo=True, dashboard_password="x", webhook_secret="y")


def test_daily_limit_and_end_date_stop_ai_runs(monkeypatch):
    now = [0.0]
    monkeypatch.setattr(demo.time, "monotonic", lambda: now[0])
    limiter = demo.RunLimiter()
    settings = Settings(_env_file=None, demo_runs_per_day=2)
    for hour in range(3):
        now[0] = hour * 3600.0
        if hour < 2:
            limiter.take("a", settings)
    with pytest.raises(HTTPException, match="today"):
        limiter.take("b", settings)
    now[0] = 86400.0
    limiter.take("b", settings)
    ended = Settings(_env_file=None, demo_ends_at=utcnow() - timedelta(seconds=1))
    with pytest.raises(HTTPException, match="ended"):
        demo.RunLimiter().take("a", ended)


def test_limiter_frees_up_again(monkeypatch):
    now = [0.0]
    monkeypatch.setattr(demo.time, "monotonic", lambda: now[0])
    limiter = demo.RunLimiter()
    settings = Settings(_env_file=None, demo_runs_per_hour=2, demo_runs_per_visitor=1)
    limiter.take("a", settings)
    with pytest.raises(HTTPException):
        limiter.take("a", settings)
    now[0] = 600
    limiter.take("a", settings)
    with pytest.raises(HTTPException):
        limiter.take("b", settings)
    now[0] = 3600
    limiter.take("b", settings)
