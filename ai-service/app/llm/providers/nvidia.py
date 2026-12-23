"""NVIDIA NIM / OpenAI-compatible chat completions adapter (configurable enable_thinking & tools)."""
from __future__ import annotations

import json
import re
import uuid
from typing import Any

from ..config import TierConfig
from ..schemas import LLMMessage, LLMResponse, ToolCall, ToolDefinition


def _messages_to_openai(messages: list[LLMMessage]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for msg in messages:
        if msg.role == "tool":
            out.append({
                "role": "tool",
                "tool_call_id": msg.tool_call_id or "call_0",
                "content": msg.content,
            })
        elif msg.role == "assistant" and msg.tool_calls:
            out.append({
                "role": "assistant",
                "content": msg.content or None,
                "tool_calls": [
                    {
                        "id": tc.id,
                        "type": "function",
                        "function": {
                            "name": tc.name,
                            "arguments": json.dumps(tc.arguments or {}, ensure_ascii=False),
                        },
                    }
                    for tc in msg.tool_calls
                ],
            })
        else:
            out.append({"role": msg.role, "content": msg.content})
    return out


def build_nvidia_request(
    *,
    messages: list[LLMMessage],
    tier_cfg: TierConfig,
    max_tokens: int,
    temperature: float,
    expect_json: bool,
    tools: list[ToolDefinition] | None = None,
    tool_choice: str | None = None,
) -> tuple[str, dict[str, str], dict[str, Any]]:
    url = tier_cfg.base_url.rstrip("/") + "/chat/completions"
    headers = {"Authorization": f"Bearer {tier_cfg.api_key}"}
    payload: dict[str, Any] = {
        "model": tier_cfg.model,
        "messages": _messages_to_openai(messages),
        "max_tokens": max_tokens,
        "temperature": temperature,
    }
    if expect_json and not tools:
        payload["response_format"] = {"type": "json_object"}
    if tools:
        payload["tools"] = [t.to_openai_dict() for t in tools]
        if tool_choice:
            payload["tool_choice"] = tool_choice
    if "nemotron" in tier_cfg.model.lower() or "integrate.api.nvidia.com" in tier_cfg.base_url.lower():
        payload["chat_template_kwargs"] = {"enable_thinking": bool(tier_cfg.enable_thinking)}
    return url, headers, payload


def parse_openai_like_response(
    body: dict[str, Any],
    *,
    tier_cfg: TierConfig,
    latency_ms: int,
) -> LLMResponse:
    choice = (body.get("choices") or [{}])[0]
    msg = choice.get("message") or {}
    raw_content = str(msg.get("content") or "")
    reasoning = str(msg.get("reasoning_content") or "").strip()

    think_blocks = re.findall(r"<think>([\s\S]*?)</think>", raw_content, flags=re.IGNORECASE)
    if think_blocks:
        reasoning = ("\n".join([reasoning, *think_blocks])).strip()
        raw_content = re.sub(r"<think>[\s\S]*?</think>", "", raw_content, flags=re.IGNORECASE).strip()

    tool_calls: list[ToolCall] = []
    for raw_tc in msg.get("tool_calls") or []:
        fn = raw_tc.get("function") or {}
        name = str(fn.get("name") or "").strip()
        if not name:
            continue
        raw_args = fn.get("arguments")
        parsed_args: dict[str, Any] = {}
        if isinstance(raw_args, dict):
            parsed_args = raw_args
        elif isinstance(raw_args, str) and raw_args.strip():
            try:
                loaded = json.loads(raw_args)
                if isinstance(loaded, dict):
                    parsed_args = loaded
            except ValueError:
                parsed_args = {}
        tool_calls.append(ToolCall(
            id=str(raw_tc.get("id") or f"call_{uuid.uuid4().hex[:10]}"),
            name=name,
            arguments=parsed_args,
        ))

    u = body.get("usage") or {}
    p_tok = int(u.get("prompt_tokens") or 0)
    c_tok = int(u.get("completion_tokens") or 0)
    t_tok = int(u.get("total_tokens") or (p_tok + c_tok))
    return LLMResponse(
        content=raw_content,
        provider=tier_cfg.provider,
        model=tier_cfg.model,
        reasoning_trace=reasoning,
        tool_calls=tool_calls,
        usage={"prompt_tokens": p_tok, "completion_tokens": c_tok, "total_tokens": t_tok},
        latency_ms=latency_ms,
        finish_reason=str(choice.get("finish_reason") or ""),
    )
