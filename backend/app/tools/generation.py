"""LLM-backed generation steps: Slack brief and postmortem.

These are invoked deterministically by the agent runner (every triage produces
a brief; every resolution produces a postmortem) rather than left to the
model's tool choice — you never want an incident without them.
"""

import json
import re
from typing import Any

from app.models import Incident, Resolution
from app.services.llm import LLMClient, LLMResponse

_SLACK_SYSTEM = (
    "You write Slack incident briefs for an engineering on-call channel. "
    "Use Slack markdown (*bold*, emoji shortcodes like :rotating_light:). "
    "Keep it under 12 lines: a status headline, what we know, the likely cause "
    "with confidence, user impact, and the immediate next step. No preamble."
)

_POSTMORTEM_SYSTEM = (
    "You write blameless engineering postmortems in Markdown. Structure: "
    "# Postmortem title, then sections: ## Summary, ## Timeline (UTC), ## Root Cause, "
    "## Impact, ## Resolution, ## Action Items (numbered), ## Prevention. "
    "Be specific and factual; use only the evidence provided. No preamble.\n"
    "`resolution` is what a person reported about the fix. If it is null, nobody said: "
    "write 'Not recorded.' under Resolution, and don't describe a fix as done anywhere. "
    "Recommended runbook steps are suggestions, not things that happened. "
    "If cause_correct is 'no', a person rejected the agent's cause: say so under Root Cause "
    "and don't present it as the cause or list undoing it as an action. "
    "If it is null or 'unsure', call the cause likely, not confirmed. "
    "Write for people: never mention these field names."
)

_ANALYSIS_KEYS = (
    "root_cause",
    "why_it_might_be_wrong",
    "competing_candidates",
    "confidence",
    "severity",
    "user_impact",
    "recommended_runbook_steps",
)


def _incident_context(incident: Incident) -> dict[str, Any]:
    return {
        "alertname": incident.alertname,
        "service": incident.service,
        "severity": incident.severity,
        "status": incident.status,
        "title": incident.title,
        "description": incident.description,
        "started_at": incident.started_at.isoformat(),
        "resolved_at": incident.resolved_at.isoformat() if incident.resolved_at else None,
    }


async def generate_slack_brief(
    llm: LLMClient, incident: Incident, analysis: dict[str, Any]
) -> LLMResponse:
    payload = {
        "incident": _incident_context(incident),
        "analysis": {k: analysis.get(k) for k in _ANALYSIS_KEYS},
    }
    return await llm.create_message(
        system=_SLACK_SYSTEM,
        messages=[
            {
                "role": "user",
                "content": f"Write the Slack brief for this incident:\n{json.dumps(payload, default=str)}",
            }
        ],
    )


def _resolution_context(resolution: Resolution | None) -> dict[str, Any] | None:
    if resolution is None:
        return None
    return {
        "how": resolution.how,
        "commit": resolution.commit,
        "note": resolution.note,
        "cause_correct": resolution.cause_correct,
    }


def describe_resolution(resolution: Resolution | None) -> str:
    if resolution is None:
        return "Not recorded. Nobody has said what fixed this incident."
    fix = {
        "rollback": f"Rolled back commit `{resolution.commit}`.",
        "self": "It recovered without anyone changing anything.",
        "other": "",
    }[resolution.how]
    return f"{fix} {resolution.note}".strip()


def state_resolution(markdown: str, resolution: Resolution | None) -> str:
    """Write the Resolution section from the record. A prompt can ask a model not
    to invent a fix, but this is the one section that must never be a guess."""
    section = f"## Resolution\n{describe_resolution(resolution)}\n\n"
    pattern = re.compile(r"^##[ \t]+Resolution\b.*?(?=^##[ \t]|\Z)", re.M | re.S | re.I)
    if pattern.search(markdown):
        return pattern.sub(lambda _: section, markdown, count=1).strip() + "\n"
    return f"{markdown.rstrip()}\n\n{section}".rstrip() + "\n"


async def generate_postmortem(
    llm: LLMClient,
    incident: Incident,
    analysis: dict[str, Any],
    timeline: list[dict[str, Any]],
) -> LLMResponse:
    keys = _ANALYSIS_KEYS
    if incident.resolution and incident.resolution.cause_correct == "no":
        # the steps act on the rejected cause, and models repeat them if they see them
        keys = ("root_cause", "user_impact")
    payload = {
        "incident": _incident_context(incident),
        "analysis": {k: analysis.get(k) for k in keys},
        "timeline": timeline,
        "resolution": _resolution_context(incident.resolution),
    }
    return await llm.create_message(
        system=_POSTMORTEM_SYSTEM,
        messages=[
            {
                "role": "user",
                "content": f"Write the postmortem for this resolved incident:\n{json.dumps(payload, default=str)}",
            }
        ],
    )
