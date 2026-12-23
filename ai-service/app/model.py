"""Model boundary for third-party OpenAI-compatible LLM providers (e.g. NVIDIA NIM).

Supports:
- Multi-tier model routing (``planner``, ``fast``, ``vision``) with automatic fallback
  to ``LLM_MODEL`` -> ``NVIDIA_MODEL`` -> default model (Option A).
- 3-tier prompt layout (stable system -> context block -> volatile input) for prompt caching.
- Egress secret redaction via ``SecretRedactor`` before outbound HTTP requests.
- Token & call-budget telemetry via ``TokenTracker``.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any
import requests
from fastapi import HTTPException

from .safety import SecretRedactor

logger = logging.getLogger(__name__)
TRANSIENT_STATUSES = frozenset({429, 502, 503, 504})
DEFAULT_LLM_MODEL = "nvidia/nemotron-3-ultra-550b-a55b"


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


def _try_load_json_dict(raw: str) -> dict[str, Any] | None:
    for strict in (True, False):
        try:
            parsed = json.loads(raw, strict=strict)
            if isinstance(parsed, dict):
                return parsed
        except ValueError:
            pass
    return None


def _extract_json_payload(raw_text: str) -> dict[str, Any]:
    """Parses JSON reliably even if wrapped in <think> blocks or markdown fences."""
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("Empty model response")

    text = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE).strip()

    parsed = _try_load_json_dict(text)
    if parsed is not None:
        return parsed

    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    if fence_match:
        parsed = _try_load_json_dict(fence_match.group(1).strip())
        if parsed is not None:
            return parsed

    first_brace = text.find("{")
    last_brace = text.rfind("}")
    if first_brace != -1 and last_brace > first_brace:
        parsed = _try_load_json_dict(text[first_brace:last_brace + 1])
        if parsed is not None:
            return parsed

    raise ValueError("No valid JSON object found in model output")


class NvidiaModel:
    def is_configured(self) -> bool:
        return bool((os.getenv("LLM_API_KEY") or os.getenv("NVIDIA_API_KEY") or "").strip())

    def _base_model_name(self) -> str:
        return (
            os.getenv("LLM_MODEL")
            or os.getenv("NVIDIA_MODEL")
            or DEFAULT_LLM_MODEL
        ).strip()

    def model_name(self, tier: str = "planner") -> str:
        t = (tier or "planner").strip().lower()
        if t == "vision":
            return (os.getenv("LLM_VISION_MODEL") or "").strip()
        if t == "fast":
            fast = (os.getenv("LLM_FAST_MODEL") or "").strip()
            return fast or self._base_model_name()
        planner = (os.getenv("LLM_PLANNER_MODEL") or "").strip()
        return planner or self._base_model_name()

    def has_vision(self) -> bool:
        return bool(self.model_name("vision"))

    def tier_summary(self) -> dict[str, str | None]:
        return {
            "planner": self.model_name("planner"),
            "fast": self.model_name("fast"),
            "vision": self.model_name("vision") or None,
        }

    def _endpoint_and_headers(self, tier: str = "planner") -> tuple[str, dict[str, str], str, float]:
        key = (os.getenv("LLM_API_KEY") or os.getenv("NVIDIA_API_KEY") or "").strip()
        if not key:
            raise HTTPException(
                503,
                detail={"code": "AI_NOT_CONFIGURED", "message": "Chưa cấu hình LLM_API_KEY / NVIDIA_API_KEY"},
            )
        base_url = (
            os.getenv("LLM_BASE_URL")
            or os.getenv("NVIDIA_BASE_URL")
            or "https://integrate.api.nvidia.com/v1"
        ).rstrip("/")
        url = base_url + "/chat/completions"
        model_name = self.model_name(tier)
        if not model_name:
            raise HTTPException(
                503,
                detail={"code": "AI_VISION_NOT_CONFIGURED", "message": f"Chưa cấu hình model cho tầng '{tier}'"},
            )
        timeout = float(os.getenv("LLM_TIMEOUT_SECONDS") or os.getenv("NVIDIA_TIMEOUT_SECONDS") or "90")
        return url, {"Authorization": f"Bearer {key}"}, model_name, timeout

    def _post_with_retry(
        self,
        payload: dict[str, Any],
        *,
        expect_json: bool,
        tier: str = "planner",
        redactor: SecretRedactor | None = None,
        tracker: TokenTracker | None = None,
    ) -> Any:
        if tracker is not None and not tracker.can_call():
            raise HTTPException(
                429,
                detail={"code": "AI_BUDGET_EXCEEDED", "message": "Đã đạt giới hạn lượt gọi AI cho phiên này"},
            )
        url, headers, model_name, timeout = self._endpoint_and_headers(tier)
        base_url = url.rsplit("/chat/completions", 1)[0]
        if "nemotron" in model_name.lower() or "integrate.api.nvidia.com" in base_url.lower():
            payload.setdefault("chat_template_kwargs", {"enable_thinking": False})

        outbound_payload = dict(payload)
        if redactor is not None and redactor.has_secrets and "messages" in outbound_payload:
            outbound_payload["messages"] = redactor.redact_obj(outbound_payload["messages"])

        for attempt in range(3):
            started = time.monotonic()
            try:
                response = requests.post(url, headers=headers, json=outbound_payload, timeout=timeout)
                elapsed_ms = int((time.monotonic() - started) * 1000)
                if response.status_code in (401, 403):
                    logger.warning("LLM provider rejected credentials with status %s", response.status_code)
                    raise HTTPException(503, detail={"code": "AI_AUTH_FAILED", "message": "Nhà cung cấp AI từ chối API key"})
                if response.status_code in TRANSIENT_STATUSES:
                    logger.warning("Transient LLM HTTP %s (attempt %d/3)", response.status_code, attempt + 1)
                    if attempt < 2:
                        time.sleep(0.5 * (attempt + 1))
                        continue
                    if response.status_code == 429:
                        raise HTTPException(503, detail={"code": "AI_RATE_LIMIT", "message": "API AI đã giới hạn lượt gọi; hãy thử lại sau"})
                    raise HTTPException(503, detail={"code": "AI_UNAVAILABLE", "message": "Dịch vụ AI tạm thời quá tải; hãy thử lại sau"})
                response.raise_for_status()
                body = response.json()
                if tracker is not None:
                    tracker.record_call(tier, body.get("usage"), elapsed_ms)
                content = body["choices"][0]["message"]["content"]
                if not expect_json:
                    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", str(content or ""), flags=re.IGNORECASE).strip()
                    if not cleaned:
                        raise ValueError("Empty chat content")
                    return cleaned
                return _extract_json_payload(content)
            except HTTPException:
                raise
            except requests.Timeout:
                logger.warning("LLM request timed out after %ss", timeout)
                raise HTTPException(504, detail={"code": "AI_TIMEOUT", "message": "Nhà cung cấp AI phản hồi quá chậm"}) from None
            except requests.RequestException as exc:
                logger.warning("LLM network error: %s", type(exc).__name__)
                raise HTTPException(503, detail={"code": "AI_UNAVAILABLE", "message": "Không thể kết nối tới API AI"}) from None
            except (ValueError, KeyError, IndexError, TypeError) as exc:
                logger.warning("LLM output parse failure on attempt %d/3: %s", attempt + 1, exc)
                if attempt == 2:
                    raise HTTPException(502, detail={"code": "AI_INVALID_OUTPUT", "message": "Model trả kết quả không hợp lệ"}) from None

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
        messages: list[dict[str, Any]] = [
            {
                "role": "system",
                "content": instruction + " Return only a JSON object matching this schema: " + json.dumps(schema, ensure_ascii=False),
            },
        ]
        if context_block and str(context_block).strip():
            messages.append({"role": "system", "content": str(context_block).strip()})
        messages.append({"role": "user", "content": json.dumps(data, ensure_ascii=False)})
        payload: dict[str, Any] = {
            "model": self.model_name(tier),
            "messages": messages,
            "max_tokens": max_tokens,
            "temperature": 0.2,
            "response_format": {"type": "json_object"},
        }
        return self._post_with_retry(
            payload,
            expect_json=True,
            tier=tier,
            redactor=redactor,
            tracker=tracker,
        )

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
        chat_messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
        if context_block and str(context_block).strip():
            chat_messages.append({"role": "system", "content": str(context_block).strip()})
        for m in messages:
            role = m.get("role", "user")
            if role not in ("user", "assistant"):
                role = "user"
            content = str(m.get("content", "")).strip()
            if content:
                chat_messages.append({"role": role, "content": content})
        payload: dict[str, Any] = {
            "model": self.model_name(tier),
            "messages": chat_messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
        }
        return str(
            self._post_with_retry(
                payload,
                expect_json=False,
                tier=tier,
                redactor=redactor,
                tracker=tracker,
            )
        )
