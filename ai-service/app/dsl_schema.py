"""Strict Test Step DSL v2 Schema & Validation (Loadsense V2 Foundation).

Guarantees:
1. Unknown step kinds are NEVER silently rewritten to ``goto``.
2. Strong business assertions are cleanly separated from passive technical checks.
3. Production Read-Only Guard can deterministically identify mutating steps.
"""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import urljoin

NAVIGATION_KINDS = frozenset({"goto", "reload", "wait_for", "wait_for_response"})

INTERACTIVE_KINDS = frozenset({
    "click",
    "fill",
    "clear",
    "select",
    "check",
    "uncheck",
    "hover",
    "press",
})

API_ACTION_KINDS = frozenset({"api_request"})

STRONG_ASSERTION_KINDS = frozenset({
    "assert_url",
    "assert_text",
    "assert_not_text",
    "assert_visible",
    "assert_hidden",
    "assert_value",
    "assert_count",
    "assert_api_response",
    "assert_access_denied",
    "assert_semantic",
})

PASSIVE_ASSERTION_KINDS = frozenset({"assert_status", "assert_no_http_5xx"})

ALLOWED_STEP_KINDS = (
    NAVIGATION_KINDS
    | INTERACTIVE_KINDS
    | API_ACTION_KINDS
    | STRONG_ASSERTION_KINDS
    | PASSIVE_ASSERTION_KINDS
)

TARGET_REQUIRED_KINDS = frozenset({
    "click",
    "fill",
    "clear",
    "select",
    "check",
    "uncheck",
    "hover",
    "assert_visible",
    "assert_hidden",
    "assert_value",
    "assert_count",
})

MUTATING_ACTION_KINDS = frozenset({"fill", "clear", "select", "check", "uncheck"})

_MUTATING_CLICK_RE = re.compile(
    r"\b(submit|save|delete|remove|destroy|pay|checkout|place\s*order|order|cancel|create|update|patch|post|put|lưu|xóa|xoá|đặt\s*hàng|thanh\s*toán|hủy|huỷ|gửi|tạo|cập\s*nhật)\b",
    re.IGNORECASE,
)

_DESCRIPTOR_ALLOWED_KEYS = ("role", "name", "label", "placeholder", "testId", "ancestorText", "cssHint")


class InvalidStepError(ValueError):
    """Raised when a test step violates the DSL v2 contract."""


def _has_target(raw_step: dict[str, Any]) -> bool:
    if str(raw_step.get("ref") or "").strip():
        return True
    if str(raw_step.get("selector") or "").strip():
        return True
    if str(raw_step.get("fallbackText") or "").strip():
        return True
    desc = raw_step.get("descriptor")
    if isinstance(desc, dict) and any(str(v or "").strip() for v in desc.values()):
        return True
    return False


def _sanitize_descriptor(raw_desc: Any) -> dict[str, str] | None:
    if not isinstance(raw_desc, dict) or not raw_desc:
        return None
    cleaned = {
        k: str(v).strip()[:140]
        for k, v in raw_desc.items()
        if k in _DESCRIPTOR_ALLOWED_KEYS and v is not None and str(v).strip()
    }
    return cleaned or None


def validate_and_normalize_step(
    raw_step: dict[str, Any],
    base_url: str,
    *,
    strict: bool = True,
) -> dict[str, Any]:
    """Validate and normalize a single DSL v2 step.

    Never rewrites unknown ``kind`` to ``goto``. When ``strict=False``, invalid
    steps are preserved with ``invalid=True`` and ``validationError`` so callers
    can quarantine them and fail fast as ``TEST_ERROR`` instead of False PASS.
    """
    if not isinstance(raw_step, dict):
        msg = f"Step must be an object, got {type(raw_step).__name__}"
        if strict:
            raise InvalidStepError(msg)
        return {"kind": "unknown", "label": str(raw_step)[:120], "invalid": True, "validationError": msg}

    raw_kind = str(raw_step.get("kind") or "").strip().lower()
    label = str(
        raw_step.get("label")
        or f"{raw_kind or 'unknown'} {raw_step.get('url') or raw_step.get('selector') or raw_step.get('urlPattern') or raw_step.get('value') or ''}"
    ).strip()[:200]

    def _fail(reason: str) -> dict[str, Any]:
        if strict:
            raise InvalidStepError(reason)
        out_bad = dict(raw_step)
        out_bad["kind"] = raw_kind or "unknown"
        out_bad["label"] = label
        out_bad["invalid"] = True
        out_bad["validationError"] = reason
        return out_bad

    if not raw_kind or raw_kind not in ALLOWED_STEP_KINDS:
        return _fail(f"Unsupported step kind: '{raw_kind or '<empty>'}'")

    if raw_kind in ("goto", "api_request") and not str(raw_step.get("url") or "").strip():
        return _fail(f"Step '{raw_kind}' requires a non-empty 'url'")

    if raw_kind in ("assert_text", "assert_not_text") and not str(raw_step.get("value") or "").strip():
        return _fail(f"Step '{raw_kind}' requires a non-empty 'value'")

    if raw_kind == "assert_api_response":
        has_pattern = bool(str(raw_step.get("urlPattern") or raw_step.get("url") or "").strip())
        has_status = raw_step.get("expectedStatus") is not None or str(raw_step.get("value") or "").strip() != ""
        if not (has_pattern or has_status):
            return _fail("Step 'assert_api_response' requires 'urlPattern' or 'expectedStatus'")

    if raw_kind == "assert_count":
        if raw_step.get("expectedCount") is None and str(raw_step.get("value") or "").strip() == "":
            return _fail("Step 'assert_count' requires 'expectedCount' or 'value'")

    if raw_kind in TARGET_REQUIRED_KINDS and not _has_target(raw_step):
        return _fail(f"Step '{raw_kind}' requires a target locator ('ref', 'descriptor', 'selector', or 'fallbackText')")

    step: dict[str, Any] = {"kind": raw_kind, "label": label}

    if raw_step.get("intent"):
        step["intent"] = str(raw_step["intent"]).strip()[:200]
    if raw_step.get("ref"):
        step["ref"] = str(raw_step["ref"]).strip()[:32]
    desc = _sanitize_descriptor(raw_step.get("descriptor"))
    if desc:
        step["descriptor"] = desc
    if raw_step.get("timeoutMs") is not None:
        try:
            step["timeoutMs"] = max(100, min(15000, int(raw_step["timeoutMs"])))
        except (TypeError, ValueError):
            pass
    if raw_step.get("url"):
        step["url"] = urljoin(base_url, str(raw_step["url"]).strip())
    if raw_step.get("selector"):
        step["selector"] = str(raw_step["selector"]).strip()
    if raw_step.get("fallbackText"):
        step["fallbackText"] = str(raw_step["fallbackText"]).strip()
    if raw_step.get("value") is not None:
        step["value"] = str(raw_step["value"])
    if raw_step.get("checkDeadClick") is not None:
        step["checkDeadClick"] = bool(raw_step["checkDeadClick"])
    if raw_step.get("allowErrorStatus") is not None:
        step["allowErrorStatus"] = bool(raw_step["allowErrorStatus"])

    # DSL v2 extended fields
    for key in ("urlPattern", "method", "jsonPath", "matchMode", "saveAs"):
        if raw_step.get(key) is not None and str(raw_step.get(key)).strip():
            step[key] = str(raw_step[key]).strip()
    if raw_step.get("expectedStatus") is not None:
        step["expectedStatus"] = raw_step["expectedStatus"]
    if raw_step.get("expectedValue") is not None:
        step["expectedValue"] = raw_step["expectedValue"]
    if raw_step.get("expectedCount") is not None:
        step["expectedCount"] = raw_step["expectedCount"]
    if isinstance(raw_step.get("headers"), dict):
        step["headers"] = {str(k): str(v) for k, v in raw_step["headers"].items()}
    if raw_step.get("body") is not None:
        step["body"] = raw_step["body"]
    if raw_step.get("requirementCode"):
        step["requirementCode"] = str(raw_step["requirementCode"]).strip()

    return step


def is_strong_assertion_step(step: dict[str, Any]) -> bool:
    """Return True if step verifies a concrete business outcome."""
    if not isinstance(step, dict) or step.get("invalid"):
        return False
    kind = str(step.get("kind") or "").strip().lower()
    if kind in STRONG_ASSERTION_KINDS:
        return True
    if kind == "assert_status":
        val = str(step.get("value") or "").strip()
        return val not in ("", "<400")
    if kind == "api_request":
        return step.get("expectedStatus") is not None and str(step.get("expectedStatus")).strip() not in ("", "<400")
    return False


def has_strong_assertion(steps: list[dict[str, Any]]) -> bool:
    return any(is_strong_assertion_step(s) for s in (steps or []))


def is_mutating_step(step: dict[str, Any]) -> bool:
    """Return True if executing ``step`` may mutate server/application state."""
    if not isinstance(step, dict):
        return False
    kind = str(step.get("kind") or "").strip().lower()
    if kind in MUTATING_ACTION_KINDS:
        return True
    if kind == "api_request":
        method = str(step.get("method") or "GET").strip().upper()
        return method not in ("GET", "HEAD", "OPTIONS")
    if kind == "click":
        desc = step.get("descriptor") if isinstance(step.get("descriptor"), dict) else {}
        hint = " ".join([
            str(step.get("label") or ""),
            str(step.get("intent") or ""),
            str(step.get("selector") or ""),
            str(step.get("fallbackText") or ""),
            str(desc.get("name") or ""),
        ])
        if "submit" in str(step.get("selector") or "").lower():
            return True
        if _MUTATING_CLICK_RE.search(hint):
            return True
    if kind == "press" and str(step.get("value") or "").strip().lower() == "enter":
        return True
    return False
