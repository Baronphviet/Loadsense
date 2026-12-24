"""Multi-State Verdict Classifier: PASSED | BLOCKED | FAILED | TEST_ERROR | INCONCLUSIVE | FLAKY.

Enforces Zero False PASS:
- Invalid/unsupported DSL steps return ``TEST_ERROR``.
- Functional tests without any executed strong business assertion return ``INCONCLUSIVE``.
- Precondition / environment / sign-in / CAPTCHA / Production read-only guards return ``BLOCKED``.
- Failures that pass on isolated 1x re-run confirmation return ``FLAKY``.
- Confirmed defects return ``FAILED`` with ``verdictType='APP_BUG'``.
"""
from __future__ import annotations

import logging
import re
from typing import Any
from urllib.parse import urlparse

from .model import NvidiaModel, TokenTracker
from .safety import SecretRedactor

logger = logging.getLogger(__name__)

_LOGIN_PATH_RE = re.compile(r"/(login|signin|sign-in|auth|sso)(/|$|\?)", re.IGNORECASE)
_UNREACHABLE_RE = re.compile(r"(err_connection_refused|err_name_not_resolved|err_connection_timed_out|econnrefused|enotfound|timeout.*goto|net::err_)", re.IGNORECASE)
_CAPTCHA_RE = re.compile(r"(captcha|turnstile|hcaptcha|recaptcha|anti-bot|otp|2fa|xác thực email|mã xác thực)", re.IGNORECASE)


def classify_case_verdict(
    *,
    test_case: dict[str, Any],
    case_ok: bool,
    main_status: int,
    final_url: str,
    step_logs: list[dict[str, Any]],
    findings: list[dict[str, Any]] | None = None,
    exchanges: list[dict[str, Any]] | None = None,
    console_errors: list[str] | None = None,
    auth_bootstrap_failed: bool = False,
    strong_assertions_passed: int | None = None,
    requires_strong_assertion: bool = False,
    has_test_error: bool = False,
    mutation_blocked: bool = False,
    flaky_confirmed: bool = False,
    model: NvidiaModel | None = None,
    redactor: SecretRedactor | None = None,
    tracker: TokenTracker | None = None,
) -> dict[str, Any]:
    """Classify test outcome cleanly into PASSED, BLOCKED, TEST_ERROR, INCONCLUSIVE, FLAKY, or FAILED."""
    # 0. Explicit TEST_ERROR (invalid/unsupported DSL step)
    if has_test_error or any(str(s.get("errorCode") or "").upper() == "UNSUPPORTED_STEP_KIND" for s in (step_logs or [])):
        err_step = next(
            (s for s in (step_logs or []) if str(s.get("errorCode") or "").upper() == "UNSUPPORTED_STEP_KIND"),
            None,
        )
        return {
            "status": "TEST_ERROR",
            "verdictType": "TEST_ERROR",
            "blockReasonType": "INVALID_STEP_DSL",
            "reason": str((err_step or {}).get("detail") or "Kịch bản chứa bước DSL không hợp lệ hoặc chưa được hỗ trợ."),
        }

    # 0b. Production read-only guardrail blocked a mutating step
    if mutation_blocked or any(str(s.get("errorCode") or "").upper() == "MUTATION_BLOCKED_IN_PRODUCTION" for s in (step_logs or [])):
        blk_step = next(
            (s for s in (step_logs or []) if str(s.get("errorCode") or "").upper() == "MUTATION_BLOCKED_IN_PRODUCTION"),
            None,
        )
        return {
            "status": "BLOCKED",
            "verdictType": "BLOCKED",
            "blockReasonType": "MUTATION_BLOCKED_IN_PRODUCTION",
            "reason": str((blk_step or {}).get("detail") or "Đã chặn thao tác ghi dữ liệu trên môi trường PRODUCTION."),
        }

    # 0c. Flake confirmed by 1x isolated re-run passing after an initial non-deterministic failure
    if flaky_confirmed:
        return {
            "status": "FLAKY",
            "verdictType": "FLAKY",
            "blockReasonType": "FLAKY_PASS_ON_RETRY",
            "reason": "Kịch bản thất bại ở lần chạy đầu nhưng ĐẠT khi chạy lại trên context độc lập (Flaky).",
        }

    if case_ok:
        # Zero False PASS guard: semantic verifier inconclusive or missing strong assertion
        if any(str(s.get("detail") or "").startswith("[INCONCLUSIVE]") for s in (step_logs or [])):
            return {
                "status": "INCONCLUSIVE",
                "verdictType": "INCONCLUSIVE",
                "blockReasonType": "SEMANTIC_INCONCLUSIVE",
                "reason": "Kiểm chứng ngữ nghĩa (assert_semantic) không đủ bằng chứng để kết luận PASSED.",
            }
        if requires_strong_assertion and strong_assertions_passed is not None and strong_assertions_passed <= 0:
            return {
                "status": "INCONCLUSIVE",
                "verdictType": "INCONCLUSIVE",
                "blockReasonType": "MISSING_BUSINESS_ASSERTION",
                "reason": "Kịch bản không có bước kiểm chứng nghiệp vụ (strong assertion) nào được thực thi.",
            }
        return {"status": "PASSED", "verdictType": "PASSED", "blockReasonType": None, "reason": ""}

    role = str(test_case.get("role") or "guest").strip().lower()
    category = str(test_case.get("category") or "FUNCTIONAL").strip().upper()
    target_url = str(test_case.get("targetUrl") or "")
    target_path = urlparse(target_url).path or "/"
    final_path = urlparse(final_url or "").path or "/"

    # 1. Role session bootstrap failed -> BLOCKED
    if auth_bootstrap_failed and role not in ("", "guest"):
        sign_in_detail = next((str(s.get("detail")) for s in (step_logs or []) if s.get("detail")), "")
        return {
            "status": "BLOCKED",
            "verdictType": "BLOCKED",
            "blockReasonType": "SIGN_IN_BLOCKED",
            "reason": sign_in_detail or f"Không thể đăng nhập tài khoản kiểm thử cho vai trò '{role}' trước khi chạy kịch bản.",
        }

    failed_step = next((s for s in (step_logs or []) if s.get("status") == "FAILED"), None)
    failed_detail = str((failed_step or {}).get("detail") or "")
    failed_action = str((failed_step or {}).get("action") or "")
    failed_idx = int((failed_step or {}).get("stepNumber") or 1)
    all_details_blob = " ".join(str(s.get("detail") or "") for s in (step_logs or []))

    # 2. CAPTCHA / 2FA / OTP blocker -> BLOCKED
    if _CAPTCHA_RE.search(all_details_blob):
        return {
            "status": "BLOCKED",
            "verdictType": "BLOCKED",
            "blockReasonType": "CAPTCHA_OR_2FA",
            "reason": failed_detail or "Kịch bản bị chặn bởi CAPTCHA, OTP hoặc xác thực hai bước.",
        }

    # 3. Initial navigation unreachable / 502 / 503 / 504 -> BLOCKED
    if failed_idx == 1 and (_UNREACHABLE_RE.search(failed_detail) or main_status in (502, 503, 504)):
        return {
            "status": "BLOCKED",
            "verdictType": "BLOCKED",
            "blockReasonType": "TARGET_UNREACHABLE",
            "reason": failed_detail or f"Không thể truy cập máy chủ đích (HTTP {main_status}).",
        }

    # 4. Non-RBAC functional test blocked by login wall / 401 / 403 before reaching feature
    is_auth_target = bool(_LOGIN_PATH_RE.search(target_path))
    redirected_to_login = bool(_LOGIN_PATH_RE.search(final_path)) and not is_auth_target
    if category != "AUTH_RBAC" and not is_auth_target:
        if redirected_to_login:
            return {
                "status": "BLOCKED",
                "verdictType": "BLOCKED",
                "blockReasonType": "SIGN_IN_BLOCKED",
                "reason": f"Bị chặn tại trang đăng nhập ({final_path}) — chưa có phiên xác thực hợp lệ để kiểm tra màn hình {target_path}.",
            }
        if failed_idx <= 2 and main_status in (401, 403):
            return {
                "status": "BLOCKED",
                "verdictType": "BLOCKED",
                "blockReasonType": "AUTH_REQUIRED",
                "reason": f"Màn hình {target_path} yêu cầu quyền truy cập (HTTP {main_status}) trước khi thao tác kịch bản.",
            }

    # 5. Optional LLM disambiguation ONLY for precondition/navigation failures (never override failed assertions)
    is_assert_failure = any(
        tok in failed_action.lower()
        for tok in ("kiểm tra", "xác nhận", "xác minh", "assert")
    )
    if (
        model is not None
        and model.is_configured()
        and failed_step is not None
        and not is_assert_failure
        and failed_idx <= 2
        and not any(f.get("severity") in ("CRITICAL", "HIGH") for f in (findings or []))
    ):
        try:
            schema = {
                "type": "object",
                "properties": {
                    "verdict": {"type": "string", "enum": ["BLOCKED", "FAILED"]},
                    "blockReasonType": {"type": "string"},
                    "reason": {"type": "string"},
                },
                "required": ["verdict", "reason"],
            }
            instruction = (
                "Phân loại kết quả test case thất bại thành đúng 1 trong 2 mức:\n"
                "- `BLOCKED`: lỗi tiền điều kiện/môi trường/đăng nhập/thiếu quyền/máy chủ sập khiến CHƯA chạy được luồng nghiệp vụ.\n"
                "- `FAILED`: đã vào được luồng nhưng tính năng/API/DOM của ứng dụng chạy sai."
            )
            res = model.generate(
                instruction,
                {
                    "caseName": test_case.get("name"),
                    "category": category,
                    "role": role,
                    "targetUrl": target_url,
                    "finalUrl": final_url,
                    "mainStatus": main_status,
                    "failedStep": {"stepNumber": failed_idx, "action": failed_action, "detail": failed_detail},
                    "consoleErrors": (console_errors or [])[:4],
                },
                schema,
                max_tokens=200,
                tier="fast",
                redactor=redactor,
                tracker=tracker,
            )
            verdict = str(res.get("verdict") or "FAILED").upper()
            if verdict == "BLOCKED":
                return {
                    "status": "BLOCKED",
                    "verdictType": "BLOCKED",
                    "blockReasonType": str(res.get("blockReasonType") or "PRECONDITION_MISSING"),
                    "reason": str(res.get("reason") or failed_detail or "Bị chặn bởi điều kiện tiên quyết."),
                }
        except Exception as exc:
            logger.debug("LLM verdict disambiguation fallback to FAILED: %s", exc)

    # 6. Genuine application defect
    reason = failed_detail
    if not reason and findings:
        reason = str(findings[0].get("title") or "")
    return {
        "status": "FAILED",
        "verdictType": "APP_BUG",
        "blockReasonType": None,
        "reason": reason or f"HTTP {main_status}",
    }
