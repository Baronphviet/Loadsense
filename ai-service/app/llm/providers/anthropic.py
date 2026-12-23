"""Anthropic Messages API adapter (thinking, tool use, JSON output)."""
from __future__ import annotations

import uuid
from typing import Any

from ..config import TierConfig
from ..schemas import LLMMessage, LLMResponse, ToolCall, ToolDefinition


def build_anthropic_request(
    *,
    messages: list[LLMMessage],
    tier_cfg: TierConfig,
    max_tokens: int,
    temperature: float,
    expect_json: bool,
    tools: list[ToolDefinition] | None = None,
    tool_choice: str | None = None,
) -> tuple[str, dict[str, str], dict[str, Any]]:
    url = tier_cfg.base_url.rstrip("/") + "/messages"
    headers = {
        "Content-Type": "application/json",
        "x-api-key": tier_cfg.api_key,
        "anthropic-version": "2023-06-01",
    }
    system_texts: list[str] = []
    conv: list[dict[str, Any]] = []
    for msg in messages:
        if msg.role == "system":
            if msg.content and msg.content.strip():
                system_texts.append(msg.content.strip())
        elif msg.role == "tool":
            conv.append({
                "role": "user",
                "content": [{
                    "type": "tool_result",
                    "tool_use_id": msg.tool_call_id or "call_0",
                    "content": msg.content,
                }],
            })
        elif msg.role == "assistant" and msg.tool_calls:
            blocks: list[dict[str, Any]] = []
            if msg.content and msg.content.strip():
                blocks.append({"type": "text", "text": msg.content.strip()})
            for tc in msg.tool_calls:
                blocks.append({"type": "tool_use", "id": tc.id, "name": tc.name, "input": tc.arguments or {}})
            conv.append({"role": "assistant", "content": blocks})
        else:
            conv.append({"role": msg.role, "content": msg.content})

    payload: dict[str, Any] = {
        "model": tier_cfg.model,
        "max_tokens": max_tokens,
        "messages": conv or [{"role": "user", "content": ""}],
    }
    if system_texts:
        payload["system"] = "\n\n".join(system_texts)
    if tier_cfg.enable_thinking:
        budget = max(1024, min(max_tokens - 256, int(tier_cfg.thinking_budget or 2048)))
        payload["thinking"] = {"type": "enabled", "budget_tokens": budget}
    else:
        payload["temperature"] = temperature
    if tools:
        payload["tools"] = [t.to_anthropic_dict() for t in tools]
        if tool_choice:
            tc_low = tool_choice.strip().lower()
            payload["tool_choice"] = {"type": "any" if tc_low in ("any", "required") else "auto"}
    return url, headers, payload


def parse_anthropic_response(
    body: dict[str, Any],
    *,
    tier_cfg: TierConfig,
    latency_ms: int,
) -> LLMResponse:
    texts: list[str] = []
    thoughts: list[str] = []
    tool_calls: list[ToolCall] = []
    for block in body.get("content") or []:
        if not isinstance(block, dict):
            continue
        btype = block.get("type")
        if btype == "thinking":
            thoughts.append(str(block.get("thinking") or ""))
        elif btype == "text":
            texts.append(str(block.get("text") or ""))
        elif btype == "tool_use":
            tool_calls.append(ToolCall(
                id=str(block.get("id") or f"call_{uuid.uuid4().hex[:10]}"),
                name=str(block.get("name") or ""),
                arguments=block.get("input") if isinstance(block.get("input"), dict) else {},
            ))
    u = body.get("usage") or {}
    p_tok = int(u.get("input_tokens") or 0)
    c_tok = int(u.get("output_tokens") or 0)
    return LLMResponse(
        content="\n".join(texts).strip(),
        provider="anthropic",
        model=tier_cfg.model,
        reasoning_trace="\n".join(thoughts).strip(),
        tool_calls=tool_calls,
        usage={"prompt_tokens": p_tok, "completion_tokens": c_tok, "total_tokens": p_tok + c_tok},
        latency_ms=latency_ms,
        finish_reason=str(body.get("stop_reason") or ""),
    )
