import json

import pytest
from app.models import Incident, Resolution, utcnow
from app.tools.generation import state_resolution
from tests.factories import make_alert, make_webhook

WEBHOOK_URL = "/api/v1/alerts/webhook"


async def _open(client) -> str:
    created = (await client.post(WEBHOOK_URL, json=make_webhook(alerts=[make_alert()]))).json()
    return f"/api/v1/incidents/{created['created'][0]}"


async def _resolution_section(client, incident: str) -> str:
    markdown = (await client.get(f"{incident}/postmortem")).json()["markdown"]
    return markdown.split("## Resolution\n")[1].split("\n\n")[0]


async def test_postmortem_never_claims_a_fix_nobody_reported(client):
    incident = await _open(client)
    assert (await client.post(f"{incident}/resolve")).json()["resolution"] is None
    assert (await _resolution_section(client, incident)).startswith("Not recorded.")


async def test_postmortem_states_the_reported_fix(client):
    incident = await _open(client)
    body = {"how": "rollback", "commit": "9f2c41ab7e03", "cause_correct": "yes"}
    resolved = (await client.post(f"{incident}/resolve", json=body)).json()
    assert resolved["resolution"]["cause_correct"] == "yes"
    assert await _resolution_section(client, incident) == "Rolled back commit `9f2c41ab7e03`."


async def test_fix_can_be_recorded_later_but_only_once(client):
    incident = await _open(client)
    first = (await client.post(f"{incident}/resolve")).json()
    body = {"how": "other", "note": "Restarted\n## the workers", "cause_correct": "no"}
    later = await client.post(f"{incident}/resolve", json=body)
    assert later.json()["resolved_at"] == first["resolved_at"]

    assert await _resolution_section(client, incident) == "Restarted ## the workers"
    markdown = (await client.get(f"{incident}/postmortem")).json()["markdown"]
    assert "suggested cause was wrong" in markdown
    kinds = [m["kind"] for m in (await client.get(f"{incident}/slack")).json()]
    assert kinds.count("incident_resolved") == 1

    assert (await client.post(f"{incident}/resolve", json=body)).status_code == 409


@pytest.mark.parametrize(
    "body",
    [{}, {"cause_correct": "yes"}, {"how": "other"}, {"how": "rollback"}, {"how": "rollback", "commit": "x; rm -rf"}, {"how": "magic"}],
)
async def test_incomplete_answers_are_refused_and_leave_it_open(client, body):
    incident = await _open(client)
    assert (await client.post(f"{incident}/resolve", json=body)).status_code == 422
    assert (await client.get(incident)).json()["status"] == "open"


def test_model_text_cannot_override_the_record():
    invented = "# P\n\n## Resolution\nWe did X.\n\n### Detail\nmore\n\n## Action Items\n1. a"
    fixed = state_resolution(invented, None)
    assert "We did X" not in fixed and "Detail" not in fixed
    assert "## Action Items\n1. a" in fixed
    assert "Not recorded" in state_resolution("# P\n\n## Summary\ns", None)
    note = Resolution(how="other", note=r"Used \1 and \g<0>")
    assert r"Used \1 and \g<0>" in state_resolution(invented, note)


async def test_list_leads_with_the_blamed_commit_message(client):
    await _open(client)
    row = (await client.get("/api/v1/incidents")).json()[0]
    assert row["cause_commit_sha"] == "9f2c41ab7e03"
    assert row["cause_commit_message"].startswith("Tighten payment gateway timeout")


def test_accuracy_is_only_given_for_a_tested_model():
    from app.services.accuracy import tested_accuracy

    assert tested_accuracy("gemini-3.5-flash-lite")["runs"] == 36
    assert tested_accuracy("mock/gemini-3.5-flash-lite") is None
    assert json.dumps(tested_accuracy("other")) == "null"


async def test_steps_for_a_rejected_cause_are_kept_from_the_model():
    from app.services.llm import MockLLMClient
    from app.tools.generation import generate_postmortem

    sent = []

    class Recorder(MockLLMClient):
        async def create_message(self, **kwargs):
            sent.append(kwargs["messages"][0]["content"])
            return await super().create_message(**kwargs)

    analysis = {"root_cause": "The deploy", "recommended_runbook_steps": ["Roll back the deploy"]}
    for verdict in ("yes", "no"):
        incident = Incident(
            alertname="HighErrorRate", service="checkout-service", title="t", description="",
            severity="critical", status="resolved", started_at=utcnow(), resolved_at=utcnow(),
            resolution=Resolution(how="self", cause_correct=verdict),
        )
        await generate_postmortem(Recorder(), incident, analysis, [])
    assert "Roll back the deploy" in sent[0]
    assert "Roll back the deploy" not in sent[1]
