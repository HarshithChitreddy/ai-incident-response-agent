import json
from types import SimpleNamespace

import pytest
from google.genai import types

from app.config import Settings, get_settings
from app.ml.eval_agent import _blamed_commit, _same_commit, write_case_world
from app.services.gemini import GeminiLLMClient
from app.services.llm import MockLLMClient, get_llm_client
from app.tools.registry import anthropic_tool_defs

SIGNATURE = b"\x00\xffopaque-signature"


def _response(parts, finish="STOP"):
    return types.GenerateContentResponse(
        candidates=[
            types.Candidate(content=types.Content(role="model", parts=parts), finish_reason=finish)
        ],
        usage_metadata=types.GenerateContentResponseUsageMetadata(
            prompt_token_count=100, candidates_token_count=20, thoughts_token_count=30
        ),
    )


def _client(*responses):
    """GeminiLLMClient over a fake SDK client that replays canned responses."""
    requests = []
    queue = list(responses)

    async def generate_content(**kwargs):
        requests.append(kwargs)
        return queue.pop(0)

    sdk = SimpleNamespace(aio=SimpleNamespace(models=SimpleNamespace(generate_content=generate_content)))
    return GeminiLLMClient(Settings(_env_file=None), client=sdk), requests


def _call(name, call_id=None, signature=None, **args):
    return types.Part(
        function_call=types.FunctionCall(id=call_id, name=name, args=args),
        thought_signature=signature,
    )


async def test_tool_round_trip_replays_signed_parts_unchanged():
    signed = _call("search_logs", signature=SIGNATURE, service="orders-service")
    unsigned = _call("query_metrics", call_id="g-2", service="orders-service")
    client, requests = _client(_response([signed, unsigned]), _response([types.Part(text="done")]))
    messages = [{"role": "user", "content": "investigate"}]

    first = await client.create_message(system="sys", messages=messages, tools=anthropic_tool_defs())
    assert first.stop_reason == "tool_use"
    assert [c.name for c in first.tool_calls] == ["search_logs", "query_metrics"]
    assert first.tool_calls[0].input == {"service": "orders-service"}
    assert first.usage == {"input_tokens": 100, "output_tokens": 50}

    ids = [c.id for c in first.tool_calls]
    messages += [
        first.as_assistant_message(),
        {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": ids[0], "content": '[{"level": "ERROR"}]'},
            {"type": "tool_result", "tool_use_id": ids[1], "content": '{"error": "boom"}', "is_error": True},
        ]},
    ]
    second = await client.create_message(system="sys", messages=messages, tools=anthropic_tool_defs())
    assert second.stop_reason == "end_turn"
    assert second.text == "done"

    user, model, results = requests[1]["contents"]
    assert (user.role, model.role, results.role) == ("user", "model", "user")
    assert model.parts == [signed, unsigned]
    replies = [p.function_response for p in results.parts]
    assert [(r.id, r.name) for r in replies] == [(None, "search_logs"), ("g-2", "query_metrics")]
    assert replies[0].response == {"result": [{"level": "ERROR"}]}
    assert replies[1].response == {"error": {"error": "boom"}}


async def test_all_agent_tools_are_declared():
    client, requests = _client(_response([types.Part(text="ok")]))
    await client.create_message(
        system="sys", messages=[{"role": "user", "content": "x"}], tools=anthropic_tool_defs()
    )
    declared = requests[0]["config"].tools[0].function_declarations
    assert [d.name for d in declared] == [t["name"] for t in anthropic_tool_defs()]
    assert declared[0].parameters_json_schema["required"] == ["service"]


async def test_blocked_or_truncated_responses():
    client, _ = _client(
        _response([], finish="SAFETY"),
        _response([_call("search_logs", service="s")], finish="MAX_TOKENS"),
    )
    kwargs = {"system": "s", "messages": [{"role": "user", "content": "x"}]}
    with pytest.raises(RuntimeError, match="SAFETY"):
        await client.create_message(**kwargs)
    assert (await client.create_message(**kwargs)).stop_reason == "max_tokens"


async def test_provider_selection_and_missing_credentials():
    gemini = get_llm_client(
        Settings(_env_file=None, mock_llm=False, llm_provider="gemini", google_cloud_project="", gemini_api_key="")
    )
    assert isinstance(gemini, GeminiLLMClient)
    with pytest.raises(ValueError, match="GOOGLE_CLOUD_PROJECT or GEMINI_API_KEY"):
        await gemini.create_message(system="s", messages=[{"role": "user", "content": "x"}])
    # mock mode wins, so choosing a provider can never cause billed calls by itself
    assert isinstance(get_llm_client(Settings(_env_file=None, mock_llm=True, llm_provider="gemini")), MockLLMClient)


def test_eval_scores_only_the_blamed_commit():
    culprit = "9f2c41ab7e03"
    ruled_out = {"root_cause_commit": "4b8e19d3c5f7", "root_cause": f"{culprit} looks unrelated"}
    assert not _same_commit(_blamed_commit(ruled_out, []), culprit)
    assert not _same_commit(_blamed_commit({"root_cause_commit": ""}, [{"commit": culprit}]), culprit)
    assert _same_commit(_blamed_commit({"root_cause_commit": culprit[:7]}, []), culprit)


def test_eval_world_does_not_reveal_the_answer(tmp_path):
    spec = json.loads((get_settings().data_dir / "eval_incidents.json").read_text())
    for case in spec["cases"]:
        write_case_world(case, spec["benign_commit_pool"], tmp_path)
        visible = case["title"] + case["description"]
        visible += "".join(f.read_text() for f in tmp_path.iterdir())
        for leak in ("c0ffee", "dec0de", "b0b0b0", "Designed", "culprit", "decoy"):
            assert leak not in visible, f"{case['id']} leaks {leak!r}"
