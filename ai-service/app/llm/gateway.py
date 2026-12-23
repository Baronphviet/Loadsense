"""Multi-Provider LLM Gateway with retries, redaction, thinking config, and tool calling."""
from __future__ import annotations

import json
import logging
import re
import time
from typing import Any, Callable

import requests
from fastapi import HTTPException

from ..safety import SecretRedactor
from .config import GatewayConfig, TierConfig
from .providers.anthropic import build_anthropic_request, parse_anthropic_response
from .providers.gemini import build_gemini_request, parse_gemini_response
from .providers.nvidia import build_nvidia_request, parse_openai_like_response
from .providers.openai import build_openai_request, parse_openai_response
from .schemas import LLMMessage, LLMResponse, ToolDefinition

logger = logging.getLogger(__name__)
TRANSIENT_STATUSES = frozenset({429, 502, 503, 504})


def _try_load_json_dict(raw: str) -> dict[str, Any] | None:
    for strict in (True, False):
        try:
            parsed = json.loads(raw, strict=strict)
            if isinstance(parsed, dict):
                return parsed
        except ValueError:
            pass
    return None


def extract_json_payload(raw_text: str) -> dict[str, Any]:
    """Parse JSON reliably even if wrapped in ``<think>`` blocks or markdown fences."""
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


class LLMGateway:
    """Unified gateway routing requests to Gemini, NVIDIA NIM, OpenAI, or Anthropic."""

    def __init__(
        self,
        *,
        post_fn: Callable[..., Any] | None = None,
        sleep_fn: Callable[[float], Any] | None = None,
    ) -> None:
        self._post_fn = post_fn
        self._sleep_fn = sleep_fn

    def config(self) -> GatewayConfig:
        return GatewayConfig.from_env()

    def resolve_tier(self, tier: str = "planner") -> TierConfig:
        return self.config().resolve_tier(tier)

    def _build_request(
        self,
        *,
        tier_cfg: TierConfig,
        messages: list[LLMMessage],
        max_tokens: int,
        temperature: float,
        expect_json: bool,
        tools: list[ToolDefinition] | None,
        tool_choice: str | None,
    ) -> tuple[str, dict[str, str], dict[str, Any]]:
        if tier_cfg.provider == "gemini":
            return build_gemini_request(
                messages=messages,
                tier_cfg=tier_cfg,
                max_tokens=max_tokens,
                temperature=temperature,
                expect_json=expect_json,
                tools=tools,
                tool_choice=tool_choice,
            )
        if tier_cfg.provider == "anthropic":
            return build_anthropic_request(
                messages=messages,
                tier_cfg=tier_cfg,
                max_tokens=max_tokens,
                temperature=temperature,
                expect_json=expect_json,
                tools=tools,
                tool_choice=tool_choice,
            )
        if tier_cfg.provider == "openai":
            return build_openai_request(
                messages=messages,
                tier_cfg=tier_cfg,
                max_tokens=max_tokens,
                temperature=temperature,
                expect_json=expect_json,
                tools=tools,
                tool_choice=tool_choice,
            )
        return build_nvidia_request(
            messages=messages,
            tier_cfg=tier_cfg,
            max_tokens=max_tokens,
            temperature=temperature,
            expect_json=expect_json,
            tools=tools,
            tool_choice=tool_choice,
        )

    def _parse_response(self, body: dict[str, Any], tier_cfg: TierConfig, latency_ms: int) -> LLMResponse:
        if tier_cfg.provider == "gemini":
            return parse_gemini_response(body, tier_cfg=tier_cfg, latency_ms=latency_ms)
        if tier_cfg.provider == "anthropic":
            return parse_anthropic_response(body, tier_cfg=tier_cfg, latency_ms=latency_ms)
        if tier_cfg.provider == "openai":
            return parse_openai_response(body, tier_cfg=tier_cfg, latency_ms=latency_ms)
        return parse_openai_like_response(body, tier_cfg=tier_cfg, latency_ms=latency_ms)

    def complete(
        self,
        messages: list[LLMMessage],
        *,
        tier: str = "planner",
        max_tokens: int = 8192,
        temperature: float = 0.2,
        expect_json: bool = False,
        tools: list[ToolDefinition] | None = None,
        tool_choice: str | None = None,
        redactor: SecretRedactor | None = None,
        tracker: Any | None = None,
        post_fn: Callable[..., Any] | None = None,
        sleep_fn: Callable[[float], Any] | None = None,
    ) -> LLMResponse:
        if tracker is not None and not tracker.can_call():
            raise HTTPException(
                429,
                detail={"code": "AI_BUDGET_EXCEEDED", "message": "Đã đạt giới hạn lượt gọi AI cho phiên này"},
            )
        tier_cfg = self.resolve_tier(tier)
        if not tier_cfg.api_key:
            raise HTTPException(
                503,
                detail={
                    "code": "AI_NOT_CONFIGURED",
                    "message": f"Chưa cấu hình API key cho provider '{tier_cfg.provider}' (GEMINI_API_KEY / LLM_API_KEY / NVIDIA_API_KEY)",
                },
            )
        if not tier_cfg.model:
            raise HTTPException(
                503,
                detail={"code": "AI_VISION_NOT_CONFIGURED", "message": f"Chưa cấu hình model cho tầng '{tier}'"},
            )

        # Redact outbound messages before serialization
        safe_messages = messages
        if redactor is not None and redactor.has_secrets:
            safe_messages = [
                LLMMessage(
                    role=m.role,
                    content=redactor.redact_text(m.content) if m.content else m.content,
                    tool_calls=m.tool_calls,
                    tool_call_id=m.tool_call_id,
                    tool_name=m.tool_name,
                )
                for m in messages
            ]

        url, headers, payload = self._build_request(
            tier_cfg=tier_cfg,
            messages=safe_messages,
            max_tokens=max_tokens,
            temperature=temperature,
            expect_json=expect_json,
            tools=tools,
            tool_choice=tool_choice,
        )

        do_post = post_fn or self._post_fn or requests.post
        do_sleep = sleep_fn or self._sleep_fn or time.sleep

        for attempt in range(3):
            started = time.monotonic()
            try:
                response = do_post(url, headers=headers, json=payload, timeout=tier_cfg.timeout_s)
                elapsed_ms = int((time.monotonic() - started) * 1000)
                if response.status_code in (401, 403):
                    logger.warning("LLM provider '%s' rejected credentials with status %s", tier_cfg.provider, response.status_code)
                    raise HTTPException(503, detail={"code": "AI_AUTH_FAILED", "message": "Nhà cung cấp AI từ chối API key"})
                if response.status_code in TRANSIENT_STATUSES:
                    logger.warning("Transient LLM HTTP %s (provider=%s attempt=%d/3)", response.status_code, tier_cfg.provider, attempt + 1)
                    if attempt < 2:
                        do_sleep(0.5 * (attempt + 1))
                        continue
                    if response.status_code == 429:
                        raise HTTPException(503, detail={"code": "AI_RATE_LIMIT", "message": "API AI đã giới hạn lượt gọi; hãy thử lại sau"})
                    raise HTTPException(503, detail={"code": "AI_UNAVAILABLE", "message": "Dịch vụ AI tạm thời quá tải; hãy thử lại sau"})
                response.raise_for_status()
                body = response.json()
                llm_resp = self._parse_response(body, tier_cfg, elapsed_ms)
                if tracker is not None:
                    tracker.record_call(tier, llm_resp.usage, elapsed_ms)
                if expect_json and not tools:
                    llm_resp.parsed_json = extract_json_payload(llm_resp.content)
                elif not tools and not llm_resp.content:
                    raise ValueError("Empty chat content")
                return llm_resp
            except HTTPException:
                raise
            except requests.Timeout:
                logger.warning("LLM request timed out after %ss (provider=%s)", tier_cfg.timeout_s, tier_cfg.provider)
                raise HTTPException(504, detail={"code": "AI_TIMEOUT", "message": "Nhà cung cấp AI phản hồi quá chậm"}) from None
            except requests.RequestException as exc:
                logger.warning("LLM network error (provider=%s): %s", tier_cfg.provider, type(exc).__name__)
                raise HTTPException(503, detail={"code": "AI_UNAVAILABLE", "message": "Không thể kết nối tới API AI"}) from None
            except (ValueError, KeyError, IndexError, TypeError) as exc:
                logger.warning("LLM output parse failure on attempt %d/3 (provider=%s): %s", attempt + 1, tier_cfg.provider, exc)
                if attempt == 2:
                    raise HTTPException(502, detail={"code": "AI_INVALID_OUTPUT", "message": "Model trả kết quả không hợp lệ"}) from None

        raise HTTPException(502, detail={"code": "AI_INVALID_OUTPUT", "message": "Model trả kết quả không hợp lệ"})
