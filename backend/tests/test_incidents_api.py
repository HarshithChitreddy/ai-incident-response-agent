import uuid

from app.agents.runner import fail_interrupted_runs
from app.models import AgentRun, Incident
from tests.factories import make_alert, make_webhook

WEBHOOK_URL = "/api/v1/alerts/webhook"


async def test_list_incidents_filters_by_status(client):
    await client.post(WEBHOOK_URL, json=make_webhook(alerts=[make_alert(fingerprint="fp-1")]))
    created = (
        await client.post(WEBHOOK_URL, json=make_webhook(alerts=[make_alert(fingerprint="fp-2")]))
    ).json()["created"]
    await client.post(f"/api/v1/incidents/{created[0]}/resolve")

    open_incidents = (await client.get("/api/v1/incidents", params={"status": "open"})).json()
    resolved = (await client.get("/api/v1/incidents", params={"status": "resolved"})).json()

    assert len(open_incidents) == 1
    assert len(resolved) == 1
    assert resolved[0]["id"] == created[0]


async def test_get_unknown_incident_returns_404(client):
    resp = await client.get(f"/api/v1/incidents/{uuid.uuid4()}")
    assert resp.status_code == 404


async def test_manual_resolve_is_idempotent(client):
    created = (await client.post(WEBHOOK_URL, json=make_webhook())).json()["created"]

    first = (await client.post(f"/api/v1/incidents/{created[0]}/resolve")).json()
    second = (await client.post(f"/api/v1/incidents/{created[0]}/resolve")).json()

    assert first["status"] == "resolved"
    assert second["resolved_at"] == first["resolved_at"]


async def test_list_includes_the_latest_triage_outcome(client, session_factory):
    created = (await client.post(WEBHOOK_URL, json=make_webhook())).json()["created"]
    row = (await client.get("/api/v1/incidents")).json()[0]
    assert row["triage_status"] == "completed"
    assert row["root_cause"]

    async with session_factory() as db:
        db.add(AgentRun(incident_id=uuid.UUID(created[0]), kind="triage", status="failed"))
        await db.commit()
    row = (await client.get("/api/v1/incidents")).json()[0]
    assert row["triage_status"] == "failed"


async def test_interrupted_runs_are_marked_failed(client, session_factory):
    created = (await client.post(WEBHOOK_URL, json=make_webhook())).json()["created"]
    async with session_factory() as db:
        db.add(AgentRun(incident_id=uuid.UUID(created[0]), kind="postmortem", status="running"))
        await db.commit()

    await fail_interrupted_runs(session_factory)

    runs = (await client.get(f"/api/v1/incidents/{created[0]}/runs")).json()
    assert {r["kind"]: r["status"] for r in runs} == {"triage": "completed", "postmortem": "failed"}


async def test_open_filter_includes_acknowledged_incidents(client, session_factory):
    created = (await client.post(WEBHOOK_URL, json=make_webhook())).json()["created"]
    async with session_factory() as db:
        (await db.get(Incident, uuid.UUID(created[0]))).status = "acknowledged"
        await db.commit()

    rows = (await client.get("/api/v1/incidents", params={"status": "open"})).json()
    assert [row["id"] for row in rows] == created
