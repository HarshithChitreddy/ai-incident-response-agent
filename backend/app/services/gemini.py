"""Gemini implementation of the LLMClient seam.

The agent loop speaks Anthropic wire format, so this translates in both directions.
Each assistant block keeps the Gemini part it came from under `gemini_part`, and that
part is replayed untouched on the next turn: Gemini rejects tool-call history whose
thought signatures are missing or altered.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

from google import genai
from google.genai import types

from app.config import Settings
from app.services.llm import LLMResponse, Message

_STOP_REASONS = {"STOP": "end_turn", "MAX_TOKENS": "max_tokens"}


class GeminiLLMClient:
    def __init__(self, settings: Settings, client: genai.Client | None = None) -> None:
        self._settings = settings
        self._client = client
        self.model = settings.gemini_model

    def _get_client(self) -> genai.Client:
        # Built on first call so bad credentials surface as a failed agent run
        if self._client is None:
            s = self._settings
            # Pay-as-you-go capacity is shared, so 429s are routine: back off for minutes
            http_options = types.HttpOptions(
                timeout=120_000,
                retry_options=types.HttpRetryOptions(attempts=9, initial_delay=2, max_delay=60),
            )
            if s.google_cloud_project:
                self._client = genai.Client(
                    enterprise=True,
                    project=s.google_cloud_project,
                    location=s.google_cloud_location,
                    http_options=http_options,
                )
            elif s.gemini_api_key:
                self._client = genai.Client(
                    enterprise=False, api_key=s.gemini_api_key, http_options=http_options
                )
            else:
                raise ValueError("LLM_PROVIDER=gemini needs GOOGLE_CLOUD_PROJECT or GEMINI_API_KEY")
        return self._client

    async def create_message(
        self,
        *,
        system: str,
        messages: list[Message],
        tools: list[dict[str, Any]] | None = None,
        max_tokens: int = 16000,
    ) -> LLMResponse:
        config = types.GenerateContentConfig(
            system_instruction=system,
            max_output_tokens=max_tokens,
            tools=[_to_gemini_tool(tools)] if tools else None,
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
        )
        resp = await self._get_client().aio.models.generate_content(
            model=self.model, contents=to_gemini_contents(messages), config=config
        )
        return _to_llm_response(resp, self.model)


def _to_gemini_tool(tools: list[dict[str, Any]]) -> types.Tool:
    return types.Tool(
        function_declarations=[
            types.FunctionDeclaration(
                name=t["name"],
                description=t["description"],
                parameters_json_schema=t["input_schema"],
            )
            for t in tools
        ]
    )


def to_gemini_contents(messages: list[Message]) -> list[types.Content]:
    contents = []
    calls: dict[str, types.FunctionCall] = {}  # tool_use id -> the call it answers
    for msg in messages:
        content = msg["content"]
        blocks = [{"type": "text", "text": content}] if isinstance(content, str) else content
        parts = []
        for block in blocks:
            if "gemini_part" in block:
                part = types.Part.model_validate(block["gemini_part"])
                if part.function_call:
                    calls[block["id"]] = part.function_call
            elif block["type"] == "tool_result":
                call = calls[block["tool_use_id"]]
                key = "error" if block.get("is_error") else "result"
                part = types.Part(
                    function_response=types.FunctionResponse(
                        id=call.id, name=call.name, response={key: json.loads(block["content"])}
                    )
                )
            else:
                part = types.Part(text=block["text"])
            parts.append(part)
        contents.append(
            types.Content(role="model" if msg["role"] == "assistant" else "user", parts=parts)
        )
    return contents


def _to_llm_response(resp: types.GenerateContentResponse, model: str) -> LLMResponse:
    candidate = resp.candidates[0] if resp.candidates else None
    parts = (candidate.content.parts if candidate and candidate.content else None) or []
    finish = candidate.finish_reason.name if candidate and candidate.finish_reason else "NO_CANDIDATE"
    if not parts or finish not in _STOP_REASONS:
        raise RuntimeError(f"Gemini returned no usable response (finish reason: {finish})")

    blocks = [_to_block(part) for part in parts]
    has_calls = any(b["type"] == "tool_use" for b in blocks)
    usage = resp.usage_metadata
    return LLMResponse(
        content=blocks,
        # A truncated turn may hold an incomplete tool call, so don't act on it
        stop_reason="tool_use" if has_calls and finish == "STOP" else _STOP_REASONS[finish],
        model=resp.model_version or model,
        usage={
            "input_tokens": (usage.prompt_token_count or 0) if usage else 0,
            # thinking is billed as output
            "output_tokens": (
                (usage.candidates_token_count or 0) + (usage.thoughts_token_count or 0)
                if usage
                else 0
            ),
        },
    )


def _to_block(part: types.Part) -> dict[str, Any]:
    raw = part.model_dump(mode="json", exclude_none=True)
    if part.function_call:
        call = part.function_call
        return {
            "type": "tool_use",
            "id": call.id or f"call_{uuid.uuid4().hex[:12]}",
            "name": call.name,
            "input": call.args or {},
            "gemini_part": raw,
        }
    if part.thought:
        return {"type": "thinking", "thinking": part.text or "", "gemini_part": raw}
    return {"type": "text", "text": part.text or "", "gemini_part": raw}
