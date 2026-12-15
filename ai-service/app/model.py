"""Model boundary for third-party OpenAI-compatible LLM providers (e.g. NVIDIA NIM)."""
from __future__ import annotations

import json
import logging
import os
import re
import time
from typing import Any
import requests
from fastapi import HTTPException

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

    def model_name(self) -> str:
        return (
            os.getenv("LLM_MODEL")
            or os.getenv("NVIDIA_MODEL")
            or "nvidia/nemotron-3-ultra-550b-a55b"
        ).strip()

    def _endpoint_and_headers(self) -> tuple[str, dict[str, str], str, float]:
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
        model_name = self.model_name()
        timeout = float(os.getenv("LLM_TIMEOUT_SECONDS") or os.getenv("NVIDIA_TIMEOUT_SECONDS") or "90")
        return url, {"Authorization": f"Bearer {key}"}, model_name, timeout

    def _post_with_retry(self, payload: dict[str, Any], *, expect_json: bool) -> Any:
        url, headers, model_name, timeout = self._endpoint_and_headers()
        base_url = url.rsplit("/chat/completions", 1)[0]
        if "nemotron" in model_name.lower() or "integrate.api.nvidia.com" in base_url.lower():
            payload.setdefault("chat_template_kwargs", {"enable_thinking": False})

        for attempt in range(3):
            try:
                response = requests.post(url, headers=headers, json=payload, timeout=timeout)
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
                content = response.json()["choices"][0]["message"]["content"]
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

    def generate(self, instruction: str, data: dict, schema: dict, *, max_tokens: int = 8192) -> dict:
        payload: dict[str, Any] = {
            "model": self.model_name(),
            "messages": [
                {
                    "role": "system",
                    "content": instruction + " Return only a JSON object matching this schema: " + json.dumps(schema, ensure_ascii=False),
                },
                {"role": "user", "content": json.dumps(data, ensure_ascii=False)},
            ],
            "max_tokens": max_tokens,
            "temperature": 0.2,
            "response_format": {"type": "json_object"},
        }
        return self._post_with_retry(payload, expect_json=True)

    def generate_chat(
        self,
        system_prompt: str,
        messages: list[dict[str, str]],
        temperature: float = 0.35,
        max_tokens: int = 2048,
    ) -> str:
        chat_messages = [{"role": "system", "content": system_prompt}]
        for m in messages:
            role = m.get("role", "user")
            if role not in ("user", "assistant"):
                role = "user"
            content = str(m.get("content", "")).strip()
            if content:
                chat_messages.append({"role": role, "content": content})
        payload: dict[str, Any] = {
            "model": self.model_name(),
            "messages": chat_messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
        }
        return str(self._post_with_retry(payload, expect_json=False))
