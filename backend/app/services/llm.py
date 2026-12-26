"""LLM client seam: one interface, three implementations.

- AnthropicLLMClient: real calls to the Claude Messages API.
- GeminiLLMClient (services/gemini.py): real calls to Gemini, LLM_PROVIDER=gemini.
- MockLLMClient: deterministic, token-free stand-in (MOCK_LLM=true, the default).

All return `LLMResponse` carrying Anthropic wire-format content blocks. The agent loop
appends `response.as_assistant_message()` verbatim, which keeps thinking blocks
intact for replay on the real API and makes the mock indistinguishable in shape.

The mock drives a realistic triage loop: given tools, it calls each one exactly
once (in the order provided) with schema-valid fake inputs, then emits a final
analysis. Prompts mentioning "postmortem" or "slack" get text built from the
incident in the prompt plus per-alertname narrative, so demos read coherently.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Protocol

from app.config import Settings, get_settings

# Anthropic Messages API wire format: {"role": ..., "content": str | [blocks]}
Message = dict[str, Any]


@dataclass
class ToolCall:
    id: str
    name: str
    input: dict[str, Any]


@dataclass
class LLMResponse:
    content: list[dict[str, Any]]
    stop_reason: str
    model: str
    usage: dict[str, int] = field(default_factory=dict)

    @property
    def text(self) -> str:
        return "\n".join(
            b.get("text", "") for b in self.content if b.get("type") == "text"
        ).strip()

    @property
    def tool_calls(self) -> list[ToolCall]:
        return [
            ToolCall(id=b["id"], name=b["name"], input=b.get("input", {}))
            for b in self.content
            if b.get("type") == "tool_use"
        ]

    def as_assistant_message(self) -> Message:
        return {"role": "assistant", "content": self.content}


class LLMClient(Protocol):
    async def create_message(
        self,
        *,
        system: str,
        messages: list[Message],
        tools: list[dict[str, Any]] | None = None,
        max_tokens: int = 16000,
    ) -> LLMResponse: ...


# --------------------------------------------------------------------------- #
# Mock implementation
# --------------------------------------------------------------------------- #

_SERVICE_RE = re.compile(r"\b[a-z][a-z0-9]*(?:-[a-z0-9]+)*-service\b")
_ALERTNAME_RE = re.compile(r"alertname[\"':\s]+([A-Za-z][A-Za-z0-9_]+)")


class MockLLMClient:
    def __init__(self, model: str = "mock-claude") -> None:
        self.model = model
        self._counter = 0

    async def create_message(
        self,
        *,
        system: str,
        messages: list[Message],
        tools: list[dict[str, Any]] | None = None,
        max_tokens: int = 16000,
    ) -> LLMResponse:
        tools = tools or []
        called = self._called_tool_names(messages)
        next_tool = next((t for t in tools if t["name"] not in called), None)

        if next_tool is not None:
            self._counter += 1
            block = {
                "type": "tool_use",
                "id": f"toolu_mock_{self._counter:04d}",
                "name": next_tool["name"],
                "input": self._fake_input(next_tool.get("input_schema", {}), messages),
            }
            return LLMResponse(
                content=[block],
                stop_reason="tool_use",
                model=self.model,
                usage={"input_tokens": 1200, "output_tokens": 60},
            )

        return LLMResponse(
            content=[{"type": "text", "text": self._final_text(system, messages)}],
            stop_reason="end_turn",
            model=self.model,
            usage={"input_tokens": 4800, "output_tokens": 420},
        )

    @staticmethod
    def _called_tool_names(messages: list[Message]) -> set[str]:
        called: set[str] = set()
        for msg in messages:
            content = msg.get("content")
            if msg.get("role") == "assistant" and isinstance(content, list):
                called.update(
                    b["name"] for b in content if isinstance(b, dict) and b.get("type") == "tool_use"
                )
        return called

    def _fake_input(self, schema: dict[str, Any], messages: list[Message]) -> dict[str, Any]:
        props: dict[str, Any] = schema.get("properties", {})
        required = set(schema.get("required", list(props)))
        observed = self._observed_metrics(messages)
        out: dict[str, Any] = {}
        for name, spec in props.items():
            if name in required:
                out[name] = self._fake_value(name, spec, messages)
            elif spec.get("type") == "number" and name in observed:
                # optional numerics get the values actually observed earlier in
                # the loop (query_metrics result) — like a real model would pass
                out[name] = observed[name]
        return out

    @staticmethod
    def _observed_metrics(messages: list[Message]) -> dict[str, float]:
        """Current metric values from a query_metrics tool result, if any."""
        for msg in reversed(messages):
            content = msg.get("content")
            if not isinstance(content, list):
                continue
            for block in content:
                if not (isinstance(block, dict) and block.get("type") == "tool_result"):
                    continue
                try:
                    parsed = json.loads(block.get("content", ""))
                except (json.JSONDecodeError, TypeError, ValueError):
                    continue
                summary = parsed.get("summary") if isinstance(parsed, dict) else None
                if isinstance(summary, dict) and summary:
                    return {
                        key: stats["current"]
                        for key, stats in summary.items()
                        if isinstance(stats, dict) and isinstance(stats.get("current"), (int, float))
                    }
        return {}

    def _fake_value(self, name: str, spec: dict[str, Any], messages: list[Message]) -> Any:
        if "enum" in spec:
            return spec["enum"][0]
        match spec.get("type"):
            case "string":
                if "alertname" in name or "alert_name" in name:
                    return self._detect_alertname(messages) or "HighErrorRate"
                if "service" in name:
                    return self._detect_service(messages)
                if any(k in name for k in ("query", "pattern", "keyword")):
                    # compose a realistic search query from the incident context
                    alertname = self._detect_alertname(messages)
                    service = self._detect_service(messages)
                    return f"{alertname} {service} error".strip()
                return f"mock-{name}"
            case "integer":
                return 5
            case "number":
                return 1.0
            case "boolean":
                return True
            case "array":
                return []
            case _:
                return {}

    @staticmethod
    def _all_text(messages: list[Message]) -> str:
        chunks: list[str] = []
        for msg in messages:
            content = msg.get("content")
            if isinstance(content, str):
                chunks.append(content)
            elif isinstance(content, list):
                for b in content:
                    if isinstance(b, dict):
                        chunks.append(str(b.get("text", "")) + str(b.get("content", "")))
        return " ".join(chunks)

    @classmethod
    def _detect_service(cls, messages: list[Message]) -> str:
        match = _SERVICE_RE.search(cls._all_text(messages))
        return match.group(0) if match else "checkout-service"

    @classmethod
    def _detect_alertname(cls, messages: list[Message]) -> str:
        match = _ALERTNAME_RE.search(cls._all_text(messages))
        return match.group(1) if match else ""

    @staticmethod
    def _ranked_shas_from_tools(messages: list[Message]) -> list[str]:
        """Pull the rank_likely_commits tool result out of the conversation so
        the mock's verdict is grounded in the actual evidence pipeline — this
        is what makes mock-mode agent evals measure ranking quality, not
        canned text."""
        id_to_name: dict[str, str] = {}
        results: dict[str, str] = {}
        for msg in messages:
            content = msg.get("content")
            if not isinstance(content, list):
                continue
            for block in content:
                if not isinstance(block, dict):
                    continue
                if block.get("type") == "tool_use":
                    id_to_name[block.get("id", "")] = block.get("name", "")
                elif block.get("type") == "tool_result":
                    results[block.get("tool_use_id", "")] = block.get("content", "")

        for tool_id, name in id_to_name.items():
            if name != "rank_likely_commits" or tool_id not in results:
                continue
            try:
                ranked = json.loads(results[tool_id])
            except (json.JSONDecodeError, TypeError, ValueError):
                continue
            if isinstance(ranked, list):
                shas = [c.get("sha") for c in ranked if isinstance(c, dict) and c.get("sha")]
                if shas:
                    return shas
        return []

    @staticmethod
    def _prompt_payload(messages: list[Message]) -> dict[str, Any]:
        """The generation prompts embed incident + analysis JSON after a header
        line; recover it so briefs and postmortems describe the actual incident."""
        for msg in reversed(messages):
            content = msg.get("content")
            if msg.get("role") == "user" and isinstance(content, str) and "{" in content:
                try:
                    payload = json.loads(content[content.index("{") :])
                except ValueError:
                    continue
                if isinstance(payload, dict):
                    return payload
        return {}

    def _final_text(self, system: str, messages: list[Message]) -> str:
        service = self._detect_service(messages)
        blob = (system + " " + json.dumps(messages, default=str)).lower()
        payload = self._prompt_payload(messages)
        incident = payload.get("incident") or {}
        alertname = incident.get("alertname") or self._detect_alertname(messages)
        scenario = _SCENARIOS.get(alertname, _SCENARIOS["HighErrorRate"])

        if "postmortem" in blob:
            return _render_postmortem(scenario, service, payload)
        if "slack" in blob:
            return _render_slack_brief(scenario, service, payload)

        shas = self._ranked_shas_from_tools(messages)
        top_sha = shas[0] if shas else scenario["default_commit"]
        runner_up = shas[1] if len(shas) > 1 else "4b8e19d3c5f7"

        analysis = {
            "root_cause_commit": top_sha,
            "root_cause": (
                f"Commit {top_sha} is the most likely cause: it deployed shortly before the "
                f"regression on {service} began, touches the failing code path, and carries "
                f"risky change markers that match the observed symptoms."
            ),
            "why_it_might_be_wrong": scenario["why_it_might_be_wrong"],
            "competing_candidates": [
                {
                    "commit": top_sha,
                    "reason": "Deployed closest to onset; touches the failing call path.",
                    "likelihood": "high",
                },
                {
                    "commit": runner_up,
                    "reason": "Same service and window, but the diff looks behavior-neutral.",
                    "likelihood": "low",
                },
            ],
            "confidence": 0.72,
            "severity": "critical",
            "user_impact": scenario["user_impact"].format(service=service),
            "recommended_runbook_steps": scenario["steps"],
        }
        return json.dumps(analysis, indent=2)


# Per-alert narrative for mock mode, keyed by alertname. The real model writes
# this from evidence; the mock needs it so demos read coherently per scenario.
_SCENARIOS: dict[str, dict[str, Any]] = {
    "HighErrorRate": {
        "default_commit": "9f2c41ab7e03",
        "owner": "payments on-call",
        "symptom": "payment authorization timeouts on POST /api/checkout/confirm",
        "why_it_might_be_wrong": (
            "An upstream dependency degraded in the same window — if it was failing "
            "independently, the top-ranked commit is an aggravator rather than the root "
            "cause, and rolling back alone will not fully recover."
        ),
        "user_impact": (
            "~12% of {service} confirmations failing (~19 orders/min at current traffic); "
            "affected users see a payment error and may retry or abandon checkout."
        ),
        "steps": [
            "Roll back to the previous release (see deploy-rollback runbook).",
            "Disable the no-backoff retry wrapper before any forward fix.",
            "Verify error rate returns under 1% for 15 consecutive minutes.",
        ],
        "mechanism": (
            "The 2s gateway deadline sat below the upstream's ~2.1s p50, so most authorization "
            "calls timed out; 3-attempt retries without backoff tripled request volume."
        ),
        "resolution": "Rolled back to the prior release, restoring the 5s timeout.",
        "action_items": [
            "Add a canary stage gating deploys on checkout error rate.",
            "Require backoff + jitter on all retry wrappers (lint rule).",
            "Alert when a client deadline is configured below upstream p95.",
        ],
        "prevention": "Timeout changes must cite measured upstream latency percentiles in the PR.",
    },
    "DBConnectionPoolExhausted": {
        "default_commit": "e71a5cd90b26",
        "owner": "fulfillment on-call",
        "symptom": "requests queueing for a database connection with zero idle connections",
        "why_it_might_be_wrong": (
            "A slow query or lock contention would also hold connections open — if query "
            "latency rose independently, the smaller pool only exposed it, and restoring the "
            "pool size will mask rather than fix the problem."
        ),
        "user_impact": (
            "Order placement on {service} is timing out for a large share of requests; "
            "customers see a spinner then an error at checkout and orders are not created."
        ),
        "steps": [
            "Restore the DB pool max size to 20 (revert or hotfix the pool config).",
            "Check pg_stat_activity for long-running queries or lock waits holding connections.",
            "Confirm idle connections recover and order p95 returns to baseline.",
        ],
        "mechanism": (
            "The pool max was cut from 20 to 5 to reduce idle RDS connections, but peak "
            "concurrency on {service} needs ~12 connections, so requests queued until they timed out."
        ),
        "resolution": "Hotfixed the pool max back to 20; queued requests drained within minutes.",
        "action_items": [
            "Load-test connection pool changes against peak concurrency before deploy.",
            "Alert on pool wait time, not just idle-connection count.",
            "Use RDS Proxy for idle-connection savings instead of shrinking app pools.",
        ],
        "prevention": "Pool sizing changes require a capacity estimate from production peak metrics.",
    },
    "HighLatencyP95": {
        "default_commit": "12dfe08a94bc",
        "owner": "discovery on-call",
        "symptom": "slow query parsing on /api/search after synonym expansion",
        "why_it_might_be_wrong": (
            "Index growth or a cold cache after the base-image rollout could also raise p95 — "
            "if latency was climbing before the deploy, disabling synonyms only buys headroom."
        ),
        "user_impact": (
            "Search on {service} is 3x slower at p95 (~2.4s); users see laggy results and "
            "search-driven conversions drop."
        ),
        "steps": [
            "Disable synonym expansion via feature flag.",
            "Compare query parse time and index latency before and after the flag flip.",
            "Verify p95 returns under 800ms for 15 consecutive minutes.",
        ],
        "mechanism": (
            "Synonym expansion multiplied each query into many sub-clauses, pushing parse and "
            "scoring time on {service} well past the latency budget."
        ),
        "resolution": "Disabled synonym expansion behind its feature flag; p95 recovered.",
        "action_items": [
            "Cap synonym fan-out per query term.",
            "Add a latency regression check to the search load-test suite.",
            "Roll out query-parser changes behind a percentage flag.",
        ],
        "prevention": "Query-parser changes ship behind a gradual-rollout flag with a p95 guardrail.",
    },
    "HighMemoryUsage": {
        "default_commit": "77c3ab6f21e9",
        "owner": "discovery on-call",
        "symptom": "steadily climbing memory from an unbounded in-process embedding cache",
        "why_it_might_be_wrong": (
            "The batch size increase also raises peak memory — if usage spikes per batch "
            "rather than growing steadily, the cache is not the main driver."
        ),
        "user_impact": (
            "{service} pods are approaching their memory limit; OOM restarts will drop "
            "in-flight requests and users will see generic fallback recommendations."
        ),
        "steps": [
            "Roll back the in-process embedding cache or cap its size.",
            "Rolling-restart pods to reclaim memory while the fix deploys.",
            "Verify memory plateaus below 70% of limit over the next hour.",
        ],
        "mechanism": (
            "The new in-process cache of user embeddings had no size bound or eviction, so "
            "memory on {service} grew with every unique user served."
        ),
        "resolution": "Replaced the unbounded cache with an LRU capped at 50k entries.",
        "action_items": [
            "Require size bounds and eviction on all in-process caches.",
            "Alert on memory growth rate, not just absolute usage.",
            "Add a soak test that runs for an hour at production traffic.",
        ],
        "prevention": "New caches must document max size and eviction policy in the PR.",
    },
}


def _hhmm(iso: str | None) -> str:
    return iso[11:16] if iso and len(iso) >= 16 else "--:--"


def _render_slack_brief(scenario: dict[str, Any], service: str, payload: dict[str, Any]) -> str:
    incident = payload.get("incident") or {}
    analysis = payload.get("analysis") or {}
    alertname = incident.get("alertname") or "HighErrorRate"
    confidence = analysis.get("confidence")
    conf = f"{round(confidence * 100)}%" if isinstance(confidence, (int, float)) else "72%"
    steps = analysis.get("recommended_runbook_steps") or scenario["steps"]
    title = incident.get("title") or f"{alertname} on {service}"
    return (
        f":rotating_light: *[CRITICAL] {alertname} — {service}*\n\n"
        f"*Status:* Investigating | *Started:* {_hhmm(incident.get('started_at'))} UTC | "
        f"*Owner:* {scenario['owner']}\n\n"
        f"*What we know:* {title}, driven by {scenario['symptom']}.\n\n"
        f"*Likely cause (confidence {conf}):* "
        f"{analysis.get('root_cause') or 'Commit ' + scenario['default_commit'] + ' under investigation.'}\n\n"
        f"*Impact:* {analysis.get('user_impact') or scenario['user_impact'].format(service=service)} "
        f"*Next step:* {steps[0]}\n"
    )


def _render_postmortem(scenario: dict[str, Any], service: str, payload: dict[str, Any]) -> str:
    incident = payload.get("incident") or {}
    analysis = payload.get("analysis") or {}
    alertname = incident.get("alertname") or "HighErrorRate"
    timeline = payload.get("timeline") or [
        {"at": incident.get("started_at"), "event": "alert fired, incident opened"},
        {"at": incident.get("resolved_at"), "event": "incident resolved"},
    ]
    # Replayed scenarios receive webhooks at wall-clock time; keep the timeline to
    # events inside the incident window so it reads in order.
    start, end = incident.get("started_at"), incident.get("resolved_at")
    if start and end:
        timeline = [e for e in timeline if start <= (e.get("at") or "") <= end]
    timeline_md = "\n".join(f"- {_hhmm(e.get('at'))} — {e.get('event')}" for e in timeline)
    actions = "\n".join(f"{i}. {a}" for i, a in enumerate(scenario["action_items"], 1))
    root_cause = analysis.get("root_cause") or f"Commit {scenario['default_commit']}."
    return (
        f"# Postmortem: {alertname} on {service}\n\n"
        f"## Summary\n{incident.get('title') or alertname + ' on ' + service}. "
        f"{incident.get('description') or ''}\n\n"
        f"## Timeline (UTC)\n{timeline_md}\n\n"
        f"## Root Cause\n{root_cause} {scenario['mechanism'].format(service=service)}\n\n"
        f"## Impact\n{analysis.get('user_impact') or scenario['user_impact'].format(service=service)}\n\n"
        f"## Resolution\n{scenario['resolution']}\n\n"
        f"## Action Items\n{actions}\n\n"
        f"## Prevention\n{scenario['prevention']}\n"
    )


# --------------------------------------------------------------------------- #
# Real implementation
# --------------------------------------------------------------------------- #


class AnthropicLLMClient:
    def __init__(self, settings: Settings) -> None:
        # Imported here so mock-only environments never need the SDK at import time
        from anthropic import AsyncAnthropic

        # api_key=None lets the SDK fall back to its own env/profile resolution
        self._client = AsyncAnthropic(api_key=settings.anthropic_api_key or None)
        self.model = settings.anthropic_model

    async def create_message(
        self,
        *,
        system: str,
        messages: list[Message],
        tools: list[dict[str, Any]] | None = None,
        max_tokens: int = 16000,
    ) -> LLMResponse:
        kwargs: dict[str, Any] = {}
        if tools:
            kwargs["tools"] = tools

        resp = await self._client.messages.create(
            model=self.model,
            max_tokens=max_tokens,
            system=system,
            messages=messages,
            thinking={"type": "adaptive"},
            **kwargs,
        )
        data = resp.model_dump(mode="json")
        return LLMResponse(
            content=data["content"],
            stop_reason=data["stop_reason"] or "end_turn",
            model=data["model"],
            usage={
                "input_tokens": data["usage"]["input_tokens"],
                "output_tokens": data["usage"]["output_tokens"],
            },
        )


def get_llm_client(settings: Settings | None = None) -> LLMClient:
    settings = settings or get_settings()
    if settings.mock_llm:
        return MockLLMClient(model=f"mock/{settings.anthropic_model}")
    if settings.llm_provider == "gemini":
        from app.services.gemini import GeminiLLMClient

        return GeminiLLMClient(settings)
    return AnthropicLLMClient(settings)
