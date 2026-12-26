"""Tests for the LLM client seam and the deterministic mock.

`run_tool_loop` below is deliberately the same loop Phase 2's agent will run:
call the model, append the assistant turn verbatim, execute tool calls, feed
tool_result blocks back, repeat until stop_reason != tool_use.
"""

import json

import pytest

from app.config import Settings
from app.services.llm import (
    AnthropicLLMClient,
    LLMResponse,
    MockLLMClient,
    ToolCall,
    get_llm_client,
)

TOOLS = [
    {
        "name": "get_recent_commits",
        "description": "List recent commits for a service.",
        "input_schema": {
            "type": "object",
            "properties": {
                "service": {"type": "string"},
                "hours": {"type": "integer"},
            },
            "required": ["service"],
        },
    },
    {
        "name": "search_logs",
        "description": "Search application logs.",
        "input_schema": {
            "type": "object",
            "properties": {
                "service": {"type": "string"},
                "query": {"type": "string"},
                "level": {"type": "string", "enum": ["ERROR", "WARNING", "INFO"]},
            },
            "required": ["service", "query", "level"],
        },
    },
    {
        "name": "query_metrics",
        "description": "Fetch metrics for a service.",
        "input_schema": {
            "type": "object",
            "properties": {"service": {"type": "string"}},
            "required": ["service"],
        },
    },
]


async def run_tool_loop(
    client, tools, user_message: str, system: str = "You are an incident triage agent."
) -> tuple[LLMResponse, list[ToolCall]]:
    messages = [{"role": "user", "content": user_message}]
    transcript: list[ToolCall] = []

    for _ in range(20):
        resp = await client.create_message(system=system, messages=messages, tools=tools)
        messages.append(resp.as_assistant_message())
        if resp.stop_reason != "tool_use":
            return resp, transcript
        results = []
        for call in resp.tool_calls:
            transcript.append(call)
            results.append(
                {
                    "type": "tool_result",
                    "tool_use_id": call.id,
                    "content": f"fake result for {call.name}",
                }
            )
        messages.append({"role": "user", "content": results})

    pytest.fail("tool loop did not terminate")


def test_factory_defaults_to_mock():
    client = get_llm_client(Settings(_env_file=None))
    assert isinstance(client, MockLLMClient)


def test_factory_returns_real_client_only_when_explicitly_disabled():
    client = get_llm_client(Settings(_env_file=None, mock_llm=False, anthropic_api_key="test-key"))
    assert isinstance(client, AnthropicLLMClient)
    assert client.model == "claude-opus-4-8"


async def test_mock_calls_each_tool_once_then_analyzes():
    resp, transcript = await run_tool_loop(
        MockLLMClient(), TOOLS, "Investigate HighErrorRate on checkout-service"
    )

    assert [c.name for c in transcript] == [t["name"] for t in TOOLS]
    assert resp.stop_reason == "end_turn"

    analysis = json.loads(resp.text)
    assert "root_cause" in analysis
    assert "why_it_might_be_wrong" in analysis
    assert 0 <= analysis["confidence"] <= 1
    assert len(analysis["competing_candidates"]) >= 2


async def test_mock_tool_inputs_satisfy_the_schema():
    client = MockLLMClient()
    resp = await client.create_message(
        system="triage",
        messages=[{"role": "user", "content": "Investigate orders-service pool exhaustion"}],
        tools=TOOLS,
    )

    assert resp.stop_reason == "tool_use"
    [call] = resp.tool_calls
    assert call.name == "get_recent_commits"
    assert call.input["service"] == "orders-service"  # context-aware, not hardcoded
    assert call.id.startswith("toolu_")

    # enum fields get a valid member
    resp2 = await client.create_message(
        system="triage",
        messages=[
            {"role": "user", "content": "Investigate orders-service"},
            resp.as_assistant_message(),
            {
                "role": "user",
                "content": [
                    {"type": "tool_result", "tool_use_id": call.id, "content": "ok"}
                ],
            },
        ],
        tools=TOOLS,
    )
    [call2] = resp2.tool_calls
    assert call2.name == "search_logs"
    assert call2.input["level"] in ("ERROR", "WARNING", "INFO")
    assert set(call2.input) >= {"service", "query", "level"}


async def test_mock_fills_alertname_and_service_from_context():
    tools = [
        {
            "name": "predict_severity",
            "description": "Predict severity.",
            "input_schema": {
                "type": "object",
                "properties": {"service": {"type": "string"}, "alertname": {"type": "string"}},
                "required": ["service", "alertname"],
            },
        }
    ]
    client = MockLLMClient()
    resp = await client.create_message(
        system="triage",
        messages=[
            {
                "role": "user",
                "content": "alertname: HighMemoryUsage\nservice: recommendation-service\nstarted_at: ...",
            }
        ],
        tools=tools,
    )

    [call] = resp.tool_calls
    assert call.input["alertname"] == "HighMemoryUsage"  # not "mock-alertname"
    assert call.input["service"] == "recommendation-service"


async def test_mock_passes_observed_metrics_to_optional_fields():
    tools = [
        {
            "name": "predict_severity",
            "description": "Predict severity.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "service": {"type": "string"},
                    "alertname": {"type": "string"},
                    "error_rate_pct": {"type": "number"},
                    "latency_p95_ms": {"type": "number"},
                },
                "required": ["service", "alertname"],
            },
        }
    ]
    metrics_result = json.dumps(
        {
            "service": "checkout-service",
            "summary": {
                "error_rate_pct": {"baseline": 0.5, "current": 12.2, "delta_pct": 2340.0},
                "latency_p95_ms": {"baseline": 395.0, "current": 2183.3, "delta_pct": 452.7},
            },
        }
    )
    client = MockLLMClient()
    resp = await client.create_message(
        system="triage",
        messages=[
            {"role": "user", "content": "alertname: HighErrorRate on checkout-service"},
            {
                "role": "assistant",
                "content": [
                    {"type": "tool_use", "id": "t1", "name": "query_metrics", "input": {}}
                ],
            },
            {
                "role": "user",
                "content": [
                    {"type": "tool_result", "tool_use_id": "t1", "content": metrics_result}
                ],
            },
        ],
        tools=tools,
    )

    [call] = resp.tool_calls
    assert call.input["error_rate_pct"] == 12.2  # observed, not imputed
    assert call.input["latency_p95_ms"] == 2183.3


async def test_mock_without_tools_returns_final_text():
    client = MockLLMClient()
    resp = await client.create_message(
        system="Analyze the incident evidence.",
        messages=[{"role": "user", "content": "Evidence for search-service latency"}],
    )
    assert resp.stop_reason == "end_turn"
    assert resp.tool_calls == []
    assert "search-service" in resp.text


async def test_mock_slack_brief_prompt():
    client = MockLLMClient()
    resp = await client.create_message(
        system="Write a Slack incident brief for the on-call channel.",
        messages=[{"role": "user", "content": "Incident on checkout-service"}],
    )
    assert "CRITICAL" in resp.text
    assert "checkout-service" in resp.text


async def test_mock_postmortem_prompt():
    client = MockLLMClient()
    resp = await client.create_message(
        system="Generate a postmortem for the resolved incident.",
        messages=[{"role": "user", "content": "Resolved incident on checkout-service"}],
    )
    assert resp.text.startswith("# Postmortem")
    for section in ("## Summary", "## Timeline", "## Root Cause", "## Action Items"):
        assert section in resp.text


async def test_mock_reports_usage_and_model():
    client = MockLLMClient(model="mock/claude-opus-4-8")
    resp = await client.create_message(system="x", messages=[{"role": "user", "content": "y"}])
    assert resp.model == "mock/claude-opus-4-8"
    assert resp.usage["input_tokens"] > 0
    assert resp.usage["output_tokens"] > 0


_DB_POOL_PAYLOAD = {
    "incident": {
        "alertname": "DBConnectionPoolExhausted",
        "service": "orders-service",
        "title": "orders-service DB connection pool exhausted (0 idle of 5)",
        "description": "Requests are queueing and timing out waiting for a connection.",
        "started_at": "2026-07-07T14:20:00+00:00",
        "resolved_at": "2026-07-07T15:07:00+00:00",
    },
    "analysis": {
        "root_cause": "Commit e71a5cd90b26 is the most likely cause.",
        "confidence": 0.72,
        "user_impact": "Order placement is timing out.",
        "recommended_runbook_steps": ["Restore the DB pool max size to 20."],
    },
    "timeline": [
        {"at": "2026-07-07T14:20:00+00:00", "event": "alert fired, incident opened"},
        {"at": "2026-07-07T15:07:00+00:00", "event": "incident resolved"},
    ],
}


async def test_mock_slack_brief_describes_the_actual_incident():
    resp = await MockLLMClient().create_message(
        system="Write a Slack incident brief.",
        messages=[{"role": "user", "content": f"Write the Slack brief:\n{json.dumps(_DB_POOL_PAYLOAD)}"}],
    )
    assert "DBConnectionPoolExhausted — orders-service" in resp.text
    assert "e71a5cd90b26" in resp.text
    assert "14:20 UTC" in resp.text
    assert "payment" not in resp.text.lower()


async def test_mock_postmortem_describes_the_actual_incident():
    resp = await MockLLMClient().create_message(
        system="You write blameless engineering postmortems.",
        messages=[{"role": "user", "content": f"Write the postmortem:\n{json.dumps(_DB_POOL_PAYLOAD)}"}],
    )
    assert resp.text.startswith("# Postmortem: DBConnectionPoolExhausted on orders-service")
    assert "- 15:07 — incident resolved" in resp.text
    assert "e71a5cd90b26" in resp.text
    assert "payment" not in resp.text.lower()


async def test_mock_analysis_uses_scenario_narrative():
    resp = await MockLLMClient().create_message(
        system="triage",
        messages=[{"role": "user", "content": "alertname: HighLatencyP95 on search-service"}],
    )
    analysis = json.loads(resp.text)
    assert "search-service" in analysis["user_impact"]
    assert "synonym" in analysis["recommended_runbook_steps"][0].lower()
