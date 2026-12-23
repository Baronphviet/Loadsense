"""Google Gemini native REST adapter (x-goog-api-key, thinkingConfig, functionDeclarations)."""
from __future__ import annotations

import json
import re
import uuid
from typing import Any

from ..config import TierConfig
from ..schemas import LLMMessage, LLMResponse, ToolCall, ToolDefinition


def _extract_thought_and_text(parts: list[dict[str, Any]]) -> tuple[str, str, list[ToolCall]]:
    text_parts: list[str] = []
    thought_parts: list[str] = []
    tool_calls: list[ToolCall] = []

    for part in parts or []:
        if not isinstance(part, dict):
            continue
        if "functionCall" in part and isinstance(part["functionCall"], dict):
            fc = part["functionCall"]
            name = str(fc.get("name") or "").strip()
            if name:
                args = fc.get("args")
                tool_calls.append(ToolCall(
                    id=str(fc.get("id") or f"call_{uuid.uuid4().hex[:10]}"),
                    name=name,
                    arguments=args if isinstance(args, dict) else {},
                ))
            continue
        txt = part.get("text")
        if txt is not None:
            if part.get("thought") is True:
                thought_parts.append(str(txt))
            else:
                text_parts.append(str(txt))

    return "\n".join(text_parts).strip(), "\n".join(thought_parts).strip(), tool_calls


def _to_gemini_payload(
    *,
    messages: list[LLMMessage],
    tier_cfg: TierConfig,
    max_tokens: int,
    temperature: float,
    expect_json: bool,
    tools: list[ToolDefinition] | None = None,
    tool_choice: str | None = None,
) -> tuple[str, dict[str, str], dict[str, Any]]:
    url = f"{tier_cfg.base_url.rstrip('/')}/models/{tier_cfg.model}:generateContent"
    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": tier_cfg.api_key,
    }

    system_texts: list[str] = []
    contents: list[dict[str, Any]] = []
    for msg in messages:
        if msg.role == "system":
            if msg.content and msg.content.strip():
                system_texts.append(msg.content.strip())
        elif msg.role == "tool":
            # Gemini expects tool responses as user role with functionResponse part
            try:
                resp_obj = json.loads(msg.content) if msg.content else {}
                if not isinstance(resp_obj, dict):
                    resp_obj = {"result": resp_obj}
            except ValueError:
                resp_obj = {"result": msg.content}
            contents.append({
                "role": "user",
                "parts": [{
                    "functionResponse": {
                        "name": msg.tool_name or msg.tool_call_id or "tool",
                        "response": resp_obj,
                    }
                }],
            })
        else:
            gem_role = "model" if msg.role == "assistant" else "user"
            parts: list[dict[str, Any]] = []
            if msg.content and msg.content.strip():
                parts.append({"text": msg.content.strip()})
            for tc in msg.tool_calls:
                parts.append({
                    "functionCall": {
                        "name": tc.name,
                        "args": tc.arguments or {},
                    }
                })
            if parts:
                contents.append({"role": gem_role, "parts": parts})

    gen_cfg: dict[str, Any] = {
        "temperature": temperature,
        "maxOutputTokens": max_tokens,
    }
    if expect_json and not tools:
        gen_cfg["responseMimeType"] = "application/json"

    # Gemini 2.5 thinkingConfig control
    model_low = tier_cfg.model.lower()
    if "gemini-2.5" in model_low or "thinking" in model_low:
        if tier_cfg.enable_thinking:
            gen_cfg["thinkingConfig"] = {"thinkingBudget": max(128, int(tier_cfg.thinking_budget or 2048))}
        elif "flash" in model_low:
            # gemini-2.5-pro requires thinking on; only set budget=0 for flash variants
            gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}

    payload: dict[str, Any] = {
        "contents": contents or [{"role": "user", "parts": [{"text": ""}]}],
        "generationConfig": gen_cfg,
    }
    if system_texts:
        payload["systemInstruction"] = {
            "parts": [{"text": "\n\n".join(system_texts)}],
        }
    if tools:
        payload["tools"] = [{"functionDeclarations": [t.to_gemini_dict() for t in tools]}]
        if tool_choice:
            tc_low = tool_choice.strip().lower()
            if tc_low == "required" or tc_low == "any":
                payload["toolConfig"] = {"functionCallingConfig": {"mode": "ANY"}}
            elif tc_low == "none":
                payload["toolConfig"] = {"functionCallingConfig": {"mode": "NONE"}}
            else:
                payload["toolConfig"] = {"functionCallingConfig": {"mode": "AUTO"}}

    return url, headers, payload


def parse_gemini_response(
    body: dict[str, Any],
    *,
    tier_cfg: TierConfig,
    latency_ms: int,
) -> LLMResponse:
    candidates = body.get("candidates") or []
    first = candidates[0] if candidates else {}
    parts = (first.get("content") or {}).get("parts") or []
    content, reasoning_trace, tool_calls = _extract_thought_and_text(parts)

    # Also strip any stray <think> tags if emitted inline
    think_match = re.findall(r"<think>([\s\S]*?)</think>", content, flags=re.IGNORECASE)
    if think_match:
        reasoning_trace = ("\n".join([reasoning_trace, *think_match])).strip()
        content = re.sub(r"<think>[\s\S]*?</think>", "", content, flags=re.IGNORECASE).strip()

    um = body.get("usageMetadata") or {}
    prompt_toks = int(um.get("promptTokenCount") or 0)
    cand_toks = int(um.get("candidatesTokenCount") or 0)
    thought_toks = int(um.get("thoughtsTokenCount") or 0)
    comp_toks = cand_toks + thought_toks
    total_toks = int(um.get("totalTokenCount") or (prompt_toks + comp_toks))

    return LLMResponse(
        content=content,
        provider="gemini",
        model=tier_cfg.model,
        reasoning_trace=reasoning_trace,
        tool_calls=tool_calls,
        usage={
            "prompt_tokens": prompt_toks,
            "completion_tokens": comp_toks,
            "total_tokens": total_toks,
        },
        latency_ms=latency_ms,
        finish_reason=str(first.get("finishReason") or ""),
    )


def build_gemini_request(
    *,
    messages: list[LLMMessage],
    tier_cfg: TierConfig,
    max_tokens: int,
    temperature: float,
    expect_json: bool,
    tools: list[ToolDefinition] | None = None,
    tool_choice: str | None = None,
) -> tuple[str, dict[str, str], dict[str, Any]]:
    return _to_gemini_payload(
        messages=messages,
        tier_cfg=tier_cfg,
        max_tokens=max_tokens,
        temperature=temperature,
        expect_json=expect_json,
        tools=tools,
        tool_choice=tool_choice,
    )
