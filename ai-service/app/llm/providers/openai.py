"""OpenAI chat completions adapter (JSON mode, reasoning_effort, tool calling)."""
from __future__ import annotations

from typing import Any

from ..config import TierConfig
from ..schemas import LLMMessage, ToolDefinition
from .nvidia import _messages_to_openai, parse_openai_like_response


def build_openai_request(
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
    }
    model_low = tier_cfg.model.lower()
    is_reasoning_model = model_low.startswith(("o1", "o3", "o4", "gpt-5"))
    if is_reasoning_model or tier_cfg.enable_thinking:
        payload["reasoning_effort"] = tier_cfg.reasoning_effort or "medium"
    else:
        payload["temperature"] = temperature
    if expect_json and not tools:
        payload["response_format"] = {"type": "json_object"}
    if tools:
        payload["tools"] = [t.to_openai_dict() for t in tools]
        if tool_choice:
            payload["tool_choice"] = tool_choice
    return url, headers, payload


parse_openai_response = parse_openai_like_response
