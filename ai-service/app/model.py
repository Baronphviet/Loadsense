"""Model boundary facade delegating to the multi-provider LLMGateway.

Preserves backward compatibility for ``NvidiaModel``, ``TokenTracker``,
``_extract_json_payload``, and ``patch('app.model.requests.post')`` mocks while
unlocking Google Gemini (native API), OpenAI, Anthropic, configurable thinking,
and normalized tool calling.
"""
from __future__ import annotations

import json
import os
import threading
import time
from dataclasses import dataclass, field
from typing import Any

import requests
from fastapi import HTTPException

from .llm.config import DEFAULT_NVIDIA_MODEL, GatewayConfig
from .llm.gateway import LLMGateway, TRANSIENT_STATUSES, extract_json_payload
from .llm.schemas import LLMMessage, LLMResponse, ToolDefinition
from .safety import SecretRedactor

DEFAULT_LLM_MODEL = DEFAULT_NVIDIA_MODEL
_extract_json_payload = extract_json_payload

__all__ = [
    "DEFAULT_LLM_MODEL",
    "TRANSIENT_STATUSES",
    "NvidiaModel",
    "TokenTracker",
    "_extract_json_payload",
]


@dataclass
class TokenTracker:
    """Thread-safe call budget, token accounting, and execution telemetry tracker."""

    max_calls: int | None = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    calls_by_tier: dict[str, int] = field(default_factory=dict)
    total_latency_ms: int = 0
    cache_hits: int = 0
    cache_misses: int = 0
    healed_steps: int = 0
    _lock: threading.Lock = field(default_factory=threading.Lock, init=False, repr=False, compare=False)

    @property
    def total_calls(self) -> int:
        with self._lock:
            return sum(self.calls_by_tier.values())

    def can_call(self) -> bool:
        if self.max_calls is None:
            return True
        with self._lock:
            return sum(self.calls_by_tier.values()) < self.max_calls

    def record_call(self, tier: str, usage: dict[str, Any] | None, latency_ms: int) -> None:
        u = usage if isinstance(usage, dict) else {}
        p_tok = int(u.get("prompt_tokens") or 0)
        c_tok = int(u.get("completion_tokens") or 0)
        t_tok = int(u.get("total_tokens") or (p_tok + c_tok))
        with self._lock:
            self.prompt_tokens += max(0, p_tok)
            self.completion_tokens += max(0, c_tok)
            self.total_tokens += max(0, t_tok)
            self.calls_by_tier[tier] = self.calls_by_tier.get(tier, 0) + 1
            self.total_latency_ms += max(0, int(latency_ms))

    def to_dict(self) -> dict[str, Any]:
        with self._lock:
            calls_copy = dict(self.calls_by_tier)
            total_cache_ops = self.cache_hits + self.cache_misses
            hit_rate = round((self.cache_hits / total_cache_ops) * 100.0, 1) if total_cache_ops > 0 else 0.0
            return {
                "promptTokens": self.prompt_tokens,
                "completionTokens": self.completion_tokens,
                "totalTokens": self.total_tokens,
                "totalCalls": sum(calls_copy.values()),
                "callsByTier": calls_copy,
                "totalLatencyMs": self.total_latency_ms,
                "maxCalls": self.max_calls,
                "cacheHits": self.cache_hits,
                "cacheMisses": self.cache_misses,
                "cacheHitRate": hit_rate,
                "healedSteps": self.healed_steps,
            }


class NvidiaModel:
    """Backward-compatible facade over ``LLMGateway`` (supports Gemini, NVIDIA, OpenAI, Anthropic)."""

    def __init__(self, gateway: LLMGateway | None = None) -> None:
        self._gateway = gateway or LLMGateway()

    def _cfg(self) -> GatewayConfig:
        return self._gateway.config()

    def is_configured(self) -> bool:
        return self._cfg().is_any_configured()

    def provider_name(self, tier: str = "planner") -> str:
        return self._cfg().resolve_tier(tier).provider

    def thinking_enabled(self, tier: str = "planner") -> bool:
        return self._cfg().resolve_tier(tier).enable_thinking

    def model_name(self, tier: str = "planner") -> str:
        return self._cfg().resolve_tier(tier).model

    def has_vision(self) -> bool:
        return bool(self.model_name("vision"))

    def tier_summary(self) -> dict[str, str | None]:
        return {
            "planner": self.model_name("planner"),
            "fast": self.model_name("fast"),
            "vision": self.model_name("vision") or None,
        }

    def generate(
        self,
        instruction: str,
        data: dict,
        schema: dict,
        *,
        max_tokens: int = 8192,
        tier: str = "planner",
        context_block: str | None = None,
        redactor: SecretRedactor | None = None,
        tracker: TokenTracker | None = None,
    ) -> dict:
        messages: list[LLMMessage] = [
            LLMMessage(
                role="system",
                content=instruction + " Return only a JSON object matching this schema: " + json.dumps(schema, ensure_ascii=False),
            ),
        ]
        if context_block and str(context_block).strip():
            messages.append(LLMMessage(role="system", content=str(context_block).strip()))
        messages.append(LLMMessage(role="user", content=json.dumps(data, ensure_ascii=False)))
        resp = self._gateway.complete(
            messages,
            tier=tier,
            max_tokens=max_tokens,
            temperature=0.2,
            expect_json=True,
            redactor=redactor,
            tracker=tracker,
            post_fn=requests.post,
            sleep_fn=time.sleep,
        )
        if resp.parsed_json is None:
            raise HTTPException(502, detail={"code": "AI_INVALID_OUTPUT", "message": "Model trả kết quả không hợp lệ"})
        return resp.parsed_json

    def generate_chat(
        self,
        system_prompt: str,
        messages: list[dict[str, str]],
        temperature: float = 0.35,
        max_tokens: int = 2048,
        *,
        tier: str = "fast",
        context_block: str | None = None,
        redactor: SecretRedactor | None = None,
        tracker: TokenTracker | None = None,
    ) -> str:
        chat_messages: list[LLMMessage] = [LLMMessage(role="system", content=system_prompt)]
        if context_block and str(context_block).strip():
            chat_messages.append(LLMMessage(role="system", content=str(context_block).strip()))
        for m in messages:
            role = m.get("role", "user")
            if role not in ("user", "assistant"):
                role = "user"
            content = str(m.get("content", "")).strip()
            if content:
                chat_messages.append(LLMMessage(role=role, content=content))
        resp = self._gateway.complete(
            chat_messages,
            tier=tier,
            max_tokens=max_tokens,
            temperature=temperature,
            expect_json=False,
            redactor=redactor,
            tracker=tracker,
            post_fn=requests.post,
            sleep_fn=time.sleep,
        )
        return resp.content

    def chat_with_tools(
        self,
        messages: list[LLMMessage],
        tools: list[ToolDefinition],
        *,
        tier: str = "executor",
        max_tokens: int = 2048,
        temperature: float = 0.1,
        tool_choice: str | None = "auto",
        redactor: SecretRedactor | None = None,
        tracker: TokenTracker | None = None,
    ) -> LLMResponse:
        return self._gateway.complete(
            messages,
            tier=tier,
            max_tokens=max_tokens,
            temperature=temperature,
            expect_json=False,
            tools=tools,
            tool_choice=tool_choice,
            redactor=redactor,
            tracker=tracker,
            post_fn=requests.post,
            sleep_fn=time.sleep,
        )
