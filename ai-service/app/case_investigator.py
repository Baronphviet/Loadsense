"""Structured Case Investigator: Find the Cause, Find a Fix, and Ticket Bug Draft.

Always works deterministically with grounded step/HTTP/finding evidence even when
no LLM API key is configured. When an LLM is configured, enriches rootCause,
proposedFix, fixPrompt, and ticketDraft.title using the ``fast`` tier with a
strict JSON schema and safe fallback on any error.
"""
from __future__ import annotations

import hashlib
import logging
import re
from typing import Any

from .model import NvidiaModel
from .repo_index import load_repo_snapshot, search_repo_code

logger = logging.getLogger(__name__)

_SIGN_IN_RE = re.compile(r"(login|signin|sign-in|đăng nhập|phiên xác thực|bootstrap)", re.IGNORECASE)
_AUTH_RE = re.compile(r"(401|403|unauthorized|forbidden|quyền truy cập|rbac)", re.IGNORECASE)
_CAPTCHA_RE = re.compile(r"(captcha|turnstile|hcaptcha|recaptcha|anti-bot|otp|2fa|xác thực email)", re.IGNORECASE)
_UNREACH_RE = re.compile(r"(err_connection|econnrefused|enotfound|timeout|unreachable|502|503|504)", re.IGNORECASE)
_VALIDATION_RE = re.compile(r"(validation|required|invalid|không hợp lệ|400|422|xss|canary)", re.IGNORECASE)
_LOCATOR_RE = re.compile(r"(locator|selector|not found|không tìm thấy|strict mode|detached|hidden|click.*fail)", re.IGNORECASE)


def _compute_fingerprint(case_id: str, target_url: str, cause_category: str, failure_summary: str) -> str:
    norm_fail = re.sub(r"\d+", "#", (failure_summary or "").strip().lower())[:160]
    raw = f"{case_id}|{target_url.strip().lower()}|{cause_category}|{norm_fail}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _classify_cause(
    *,
    status: str,
    http_status: int,
    failure_summary: str,
    step_logs: list[dict[str, Any]],
    findings: list[dict[str, Any]],
    block_reason_type: str | None = None,
) -> tuple[str, float, str]:
    """Return ``(causeCategory, confidence, severity)``."""
    st = (status or "PLANNED").upper()
    if st == "PASSED":
        return "PASSED_HEALTHY", 0.95, "LOW"
    if st == "FLAKY":
        return "FLAKY_TEST", 0.9, "MEDIUM"
    if st == "TEST_ERROR":
        return "TEST_SCRIPT_ERROR", 0.92, "MEDIUM"
    if st == "INCONCLUSIVE":
        return "INSUFFICIENT_ASSERTION", 0.88, "MEDIUM"

    br = (block_reason_type or "").upper()
    if br in ("SIGN_IN_BLOCKED", "AUTH_REQUIRED", "CAPTCHA_OR_2FA", "TARGET_UNREACHABLE", "PRECONDITION_MISSING"):
        sev = "MEDIUM" if br in ("SIGN_IN_BLOCKED", "AUTH_REQUIRED") else "HIGH"
        return br, 0.9, sev

    blob_parts = [failure_summary or ""]
    for s in step_logs or []:
        if str(s.get("status") or "").upper() in ("FAILED", "BLOCKED"):
            blob_parts.append(str(s.get("action") or ""))
            blob_parts.append(str(s.get("detail") or ""))
    for f in findings or []:
        blob_parts.append(str(f.get("title") or ""))
        blob_parts.append(str(f.get("ruleId") or ""))
    blob = " ".join(blob_parts)

    if _CAPTCHA_RE.search(blob):
        return "CAPTCHA_OR_2FA", 0.9, "MEDIUM"
    if _UNREACH_RE.search(blob) and (st == "BLOCKED" or http_status in (0, 502, 503, 504)):
        return "TARGET_UNREACHABLE", 0.85, "HIGH"
    if any("rbac" in str(f.get("domain") or "").lower() or "rbac" in str(f.get("ruleId") or "").lower() for f in (findings or [])):
        return "RBAC_BYPASS", 0.9, "CRITICAL"
    if http_status >= 500 or any(int(f.get("httpStatus") or 0) >= 500 for f in (findings or [])):
        return "HTTP_5XX", 0.92, "CRITICAL"
    if st == "BLOCKED" and _SIGN_IN_RE.search(blob):
        return "SIGN_IN_BLOCKED", 0.88, "MEDIUM"
    if st == "BLOCKED" and _AUTH_RE.search(blob):
        return "AUTH_REQUIRED", 0.85, "MEDIUM"
    if _VALIDATION_RE.search(blob):
        return "VALIDATION_ERROR", 0.78, "HIGH"
    if _LOCATOR_RE.search(blob):
        return "UI_LOCATOR_OR_FLOW", 0.72, "MEDIUM"
    if st == "BLOCKED":
        return "PRECONDITION_MISSING", 0.7, "MEDIUM"
    return "APP_BUG", 0.75, "HIGH"


def _extract_evidence_points(
    *,
    status: str,
    http_status: int,
    latency_ms: int,
    failure_summary: str,
    step_logs: list[dict[str, Any]],
    findings: list[dict[str, Any]],
) -> list[str]:
    points: list[str] = []
    if failure_summary:
        points.append(f"Kết luận thực thi ({status}): {failure_summary.strip()}")
    if http_status:
        points.append(f"Mã HTTP ghi nhận: {http_status} (độ trễ {latency_ms} ms).")
    for s in step_logs or []:
        sst = str(s.get("status") or "").upper()
        if sst in ("FAILED", "BLOCKED"):
            num = s.get("stepNumber") or "?"
            act = str(s.get("action") or "").strip()
            det = str(s.get("detail") or "").strip()
            url = str(s.get("currentUrl") or "").strip()
            msg = f"Bước #{num} [{sst}] {act}"
            if det:
                msg += f" — {det}"
            if url:
                msg += f" (URL: {url})"
            points.append(msg[:320])
    for f in (findings or [])[:4]:
        title = str(f.get("title") or "").strip()
        sev = str(f.get("severity") or "").upper()
        ep = str(f.get("endpointOrSelector") or "").strip()
        ev = str(f.get("hardEvidence") or "").strip()
        line = f"Finding [{sev}] {title}"
        if ep:
            line += f" tại `{ep}`"
        if ev:
            line += f": {ev[:160]}"
        points.append(line)
    return points[:8]


def _extract_steps_to_reproduce(step_logs: list[dict[str, Any]], target_url: str, http_method: str) -> list[str]:
    steps: list[str] = []
    for s in (step_logs or [])[:20]:
        num = s.get("stepNumber") or (len(steps) + 1)
        act = str(s.get("action") or "").strip()
        if not act:
            continue
        sst = str(s.get("status") or "").upper()
        line = f"Bước {num}: {act}"
        if sst in ("FAILED", "BLOCKED"):
            det = str(s.get("detail") or "").strip()
            line += f" -> [{sst}] {det}" if det else f" -> [{sst}]"
        steps.append(line[:280])
    if not steps and target_url:
        steps.append(f"Gửi yêu cầu {http_method or 'GET'} tới {target_url} và quan sát phản hồi.")
    return steps


def _extract_evidence_frames(step_logs: list[dict[str, Any]]) -> list[str]:
    frames: list[str] = []
    seen: set[str] = set()
    # Prioritize FAILED/BLOCKED step frames first, then fill with remaining frames up to 6
    prioritized = [s for s in (step_logs or []) if str(s.get("status") or "").upper() in ("FAILED", "BLOCKED")]
    rest = [s for s in (step_logs or []) if str(s.get("status") or "").upper() not in ("FAILED", "BLOCKED")]
    for s in [*prioritized, *rest]:
        shot = str(s.get("screenshot") or "").strip()
        if shot and shot not in seen:
            seen.add(shot)
            frames.append(shot)
        if len(frames) >= 6:
            break
    return frames


def _build_deterministic_diagnosis(
    *,
    case_id: str,
    case_name: str,
    target_url: str,
    http_method: str,
    status: str,
    http_status: int,
    failure_summary: str,
    expected_outcome: str,
    cause_category: str,
    evidence_points: list[str],
    steps_to_reproduce: list[str],
    findings: list[dict[str, Any]],
) -> tuple[str, str, str, str]:
    """Return ``(rootCause, proposedFix, fixPrompt, ticketTitle)`` in Vietnamese."""
    label = case_name or case_id
    first_finding_fix = next((str(f.get("concreteFix") or "").strip() for f in (findings or []) if f.get("concreteFix")), "")
    first_finding_prompt = next((str(f.get("agentFixPrompt") or "").strip() for f in (findings or []) if f.get("agentFixPrompt")), "")

    templates: dict[str, tuple[str, str, str]] = {
        "SIGN_IN_BLOCKED": (
            f"Test case bị chặn tại cổng đăng nhập trước khi chạm tới chức năng `{target_url}`. "
            "Chưa có phiên xác thực hợp lệ (cookie/token) hoặc thông tin tài khoản test lưu trong Environment đã hết hạn/sai.",
            "1) Mở mục **Thiết lập → Environments** và bấm **Update Test Account** để cập nhật đúng tài khoản kiểm thử.\n"
            "2) Hoặc cho phép Agent tự đăng ký tài khoản test mới từ thẻ chat `AUTH_CHOICE`.\n"
            "3) Sau khi lưu tài khoản, bấm **Chạy lại các case Bị chặn** (`Re-Run Blocked`).",
            f"[{case_id}] Bị chặn đăng nhập tại {target_url}",
        ),
        "AUTH_REQUIRED": (
            f"Endpoint hoặc trang `{target_url}` trả về HTTP {http_status or 401}/403 vì thiếu quyền truy cập tương ứng với vai trò đang chạy.",
            "1) Kiểm tra quyền (RBAC role/scope) của tài khoản kiểm thử trong Environment.\n"
            "2) Nếu tính năng vốn dành cho người dùng đã đăng nhập, hãy cấu hình đúng Login URL và credential cho vai trò.\n"
            "3) Nếu đây là trang công khai, kiểm tra lại middleware xác thực đang chặn nhầm route.",
            f"[{case_id}] Thiếu quyền truy cập (HTTP {http_status or 403}) tại {target_url}",
        ),
        "CAPTCHA_OR_2FA": (
            "Luồng thực thi gặp cơ chế chống bot (CAPTCHA/Turnstile/hCaptcha) hoặc yêu cầu OTP/2FA mà kiểm thử tự động không được phép vượt qua.",
            "1) Trên môi trường **Staging/Test**, cấu hình cờ tắt CAPTCHA hoặc cung cấp tài khoản test whitelist không yêu cầu OTP.\n"
            "2) Tách riêng bước xác thực thủ công nếu đang chạy trên môi trường gần Production.",
            f"[{case_id}] Bị chặn bởi CAPTCHA/OTP tại {target_url}",
        ),
        "TARGET_UNREACHABLE": (
            f"Không thể kết nối hoặc máy chủ đích phản hồi lỗi hạ tầng (HTTP {http_status or 'timeout'}) tại `{target_url}`.",
            "1) Kiểm tra server ứng dụng đích đang chạy và đúng port/hostname trong `ALLOWED_TARGET_HOSTS`.\n"
            "2) Kiểm tra healthcheck, reverse proxy/tunnel hoặc độ trễ kết nối mạng.",
            f"[{case_id}] Không kết nối được máy chủ đích {target_url}",
        ),
        "HTTP_5XX": (
            f"Máy chủ backend trả về lỗi nghiêm trọng **HTTP {http_status or 500}** khi thực thi `{http_method} {target_url}`. "
            f"Chi tiết: {failure_summary or 'Lỗi nội bộ máy chủ (Unhandled Exception)'}.",
            "1) Mở log ứng dụng backend ngay tại thời điểm chạy để xem stack trace tương ứng endpoint.\n"
            "2) Kiểm tra null-safety, schema dữ liệu đầu vào, transaction DB và các lời gọi dịch vụ phụ thuộc.\n"
            "3) Bổ sung kiểm tra dữ liệu đầu vào (trả 400/422 thay vì 500) và thêm test hồi quy cho endpoint này.",
            f"[{case_id}] Lỗi máy chủ HTTP {http_status or 500} tại {target_url}",
        ),
        "RBAC_BYPASS": (
            f"Phát hiện rủi ro phân quyền nghiêm trọng tại `{target_url}`: tài khoản không đủ quyền vẫn truy cập hoặc thao tác được dữ liệu bảo vệ.",
            "1) Kiểm tra middleware/interceptor phân quyền ở **backend** (không chỉ ẩn nút ở frontend).\n"
            "2) Xác minh ownership check theo user/role trên mọi route đọc/ghi nhạy cảm.\n"
            "3) Bổ sung test tự động xác nhận Guest/User thường luôn nhận HTTP 401/403.",
            f"[{case_id}] Nghi ngờ lỗ hổng phân quyền RBAC tại {target_url}",
        ),
        "VALIDATION_ERROR": (
            f"Kiểm tra ràng buộc dữ liệu hoặc phản hồi form tại `{target_url}` không đạt kỳ vọng. "
            f"Chi tiết: {failure_summary or 'Dữ liệu kiểm thử hoặc thông báo lỗi không khớp'}.",
            "1) Kiểm tra cả validation phía client (HTML5/JS) và backend (trả lỗi 400/422 kèm thông báo rõ ràng).\n"
            "2) Escape/sanitize đầy đủ dữ liệu đầu ra nếu liên quan XSS Canary.\n"
            "3) Đối chiếu lại dữ liệu mẫu trong Test Case có đúng định dạng nghiệp vụ yêu cầu không.",
            f"[{case_id}] Lỗi validation dữ liệu tại {target_url}",
        ),
        "UI_LOCATOR_OR_FLOW": (
            f"Không tìm thấy hoặc không thể tương tác đúng phần tử giao diện trên `{target_url}` theo bước đã lập. "
            "Có thể UI đã đổi selector/text, phần tử bị modal che phủ, hoặc trang tải chậm chưa ổn định.",
            "1) Kiểm tra ảnh chụp màn hình frame lỗi để xem trạng thái DOM thật tại bước gãy.\n"
            "2) Cập nhật lại bước/selector bằng **role/label** ổn định hơn hoặc thêm bước chờ hiển thị.\n"
            "3) Kiểm tra xem có popup/cookie banner/toast che nút thao tác hay không.",
            f"[{case_id}] Lỗi thao tác giao diện / selector tại {target_url}",
        ),
        "PRECONDITION_MISSING": (
            f"Kịch bản chưa đủ tiền điều kiện để hoàn tất tại `{target_url}`. Chi tiết: {failure_summary or 'Thiếu trạng thái/dữ liệu nền'}.",
            "1) Bổ sung dữ liệu nền (seed) hoặc bước tạo dữ liệu trước khi kiểm tra thao tác đích.\n"
            "2) Xác minh đúng Environment/Base URL đang chọn.",
            f"[{case_id}] Thiếu tiền điều kiện kiểm thử tại {target_url}",
        ),
        "FLAKY_TEST": (
            f"Kịch bản `{label}` tại `{target_url}` thất bại ở lần chạy đầu nhưng ĐẠT khi chạy lại trên context độc lập.",
            "1) Kiểm tra điều kiện chờ (wait_for_response / selector ổn định) thay vì thao tác ngay khi trang đang render.\n"
            "2) Kiểm tra race condition ở API backend hoặc state client khi gọi song song.\n"
            "3) Chạy lại 2–3 lần để xác nhận mức độ ổn định trước khi phát hành.",
            f"[{case_id}] Kịch bản chập chờn (Flaky) tại {target_url}",
        ),
        "TEST_SCRIPT_ERROR": (
            f"Kịch bản `{label}` chứa bước kiểm thử DSL không hợp lệ hoặc thiếu tham số bắt buộc.",
            "1) Rà soát danh sách actionSteps theo chuẩn DSL v2.\n"
            "2) Sửa hoặc loại bỏ bước báo UNSUPPORTED_STEP_KIND rồi chạy lại.",
            f"[{case_id}] Lỗi định nghĩa kịch bản test: {label}",
        ),
        "INSUFFICIENT_ASSERTION": (
            f"Kịch bản `{label}` chạy không báo lỗi kỹ thuật nhưng chưa có bước kiểm chứng nghiệp vụ (strong assertion) nào được thực thi.",
            "1) Bổ sung assertion cụ thể (assert_text, assert_value, assert_api_response, assert_access_denied hoặc assert_semantic).\n"
            "2) Đảm bảo assertion xác minh đúng kết quả nghiệp vụ kỳ vọng (Zero False PASS).",
            f"[{case_id}] Thiếu assertion kiểm chứng nghiệp vụ: {label}",
        ),
        "PASSED_HEALTHY": (
            f"Kịch bản `{label}` đã hoàn thành tất cả các bước kiểm chứng mà không phát hiện lỗi.",
            "Không cần sửa lỗi. Tiếp tục theo dõi trong các lần chạy hồi quy sau.",
            f"[{case_id}] Đạt kiểm thử: {label}",
        ),
    }

    root_cause, proposed_fix, ticket_title = templates.get(
        cause_category,
        (
            f"Hành vi thực tế tại `{target_url}` không khớp kết quả kỳ vọng. Chi tiết: {failure_summary or 'Kiểm tra assertion thất bại'}.",
            "1) Đối chiếu ảnh chụp frame lỗi và log các bước thất bại.\n"
            "2) Tái hiện thủ công đúng theo danh sách Steps to Reproduce.\n"
            "3) Sửa logic nghiệp vụ/UI tại route đích và chạy lại Test Case để xác nhận.",
            f"[{case_id}] Lỗi chức năng: {label}",
        ),
    )

    if first_finding_fix and cause_category != "PASSED_HEALTHY":
        proposed_fix = f"{proposed_fix}\n\nGợi ý từ Bằng chứng bảo mật/API: {first_finding_fix}"

    if first_finding_prompt and cause_category != "PASSED_HEALTHY":
        fix_prompt = first_finding_prompt
    else:
        ev_block = "\n".join(f"- {p}" for p in evidence_points[:5]) or f"- {failure_summary or status}"
        st_block = "\n".join(f"{i + 1}. {st}" for i, st in enumerate(steps_to_reproduce[:8])) or f"1. Mở {target_url}"
        fix_prompt = (
            f"Hãy điều tra và sửa lỗi cho test case `{case_id}` ({label}) tại `{http_method or 'GET'} {target_url}`.\n"
            f"- Trạng thái: {status} (nhóm nguyên nhân: {cause_category})\n"
            f"- Kỳ vọng: {expected_outcome or 'Hoàn thành luồng không phát sinh lỗi HTTP/UI'}\n"
            f"- Bằng chứng ghi nhận:\n{ev_block}\n"
            f"- Các bước tái hiện:\n{st_block}\n"
            f"Hãy tìm nguyên nhân gốc trong code backend/frontend, áp dụng bản sửa tối thiểu an toàn và thêm test kiểm chứng."
        )

    return root_cause, proposed_fix, fix_prompt, ticket_title[:240]


def investigate_case(payload: dict[str, Any], model: NvidiaModel | None = None) -> dict[str, Any]:
    """Run grounded investigation on a single Test Case for Cause, Fix, and Bug Ticket draft."""
    case_id = str(payload.get("caseId") or "CASE")
    case_name = str(payload.get("caseName") or payload.get("name") or case_id)
    target_url = str(payload.get("targetUrl") or "")
    http_method = str(payload.get("httpMethod") or "GET").upper()
    status = str(payload.get("status") or "PLANNED").upper()
    http_status = int(payload.get("httpStatus") or 0)
    latency_ms = int(payload.get("latencyMs") or 0)
    failure_summary = str(payload.get("failureSummary") or "").strip()
    expected_outcome = str(payload.get("expectedOutcome") or payload.get("description") or "").strip()
    step_logs = list(payload.get("stepLogs") or [])
    findings = list(payload.get("findings") or [])
    mode = str(payload.get("mode") or "ALL").upper()
    if mode not in ("CAUSE", "FIX", "TICKET_DRAFT", "ALL"):
        mode = "ALL"
    block_reason_type = payload.get("blockReasonType")

    cause_category, confidence, severity = _classify_cause(
        status=status,
        http_status=http_status,
        failure_summary=failure_summary,
        step_logs=step_logs,
        findings=findings,
        block_reason_type=block_reason_type,
    )
    evidence_points = _extract_evidence_points(
        status=status,
        http_status=http_status,
        latency_ms=latency_ms,
        failure_summary=failure_summary,
        step_logs=step_logs,
        findings=findings,
    )
    steps_to_reproduce = _extract_steps_to_reproduce(step_logs, target_url, http_method)
    evidence_frames = _extract_evidence_frames(step_logs)

    root_cause, proposed_fix, fix_prompt, ticket_title = _build_deterministic_diagnosis(
        case_id=case_id,
        case_name=case_name,
        target_url=target_url,
        http_method=http_method,
        status=status,
        http_status=http_status,
        failure_summary=failure_summary,
        expected_outcome=expected_outcome,
        cause_category=cause_category,
        evidence_points=evidence_points,
        steps_to_reproduce=steps_to_reproduce,
        findings=findings,
    )

    code_summary = payload.get("codeSummary") or {}
    code_evidence: list[dict[str, Any]] = []
    repo_full_name = str(code_summary.get("repoFullName") or "").strip()
    if repo_full_name and code_summary.get("connected"):
        ref = str(code_summary.get("commitSha") or code_summary.get("defaultBranch") or "")
        snap = load_repo_snapshot(repo_full_name, ref, ignore_ttl=True)
        if snap is None and code_summary.get("defaultBranch"):
            snap = load_repo_snapshot(repo_full_name, str(code_summary["defaultBranch"]), ignore_ttl=True)
        if snap is not None:
            url_path = target_url.split("?")[0].rstrip("/").split("/")[-1] if target_url else ""
            search_q = " ".join(x for x in (url_path, case_name, failure_summary[:80]) if x)
            code_evidence = search_repo_code(snap, search_q, limit=4)
            for hit in code_evidence[:2]:
                evidence_points.append(f"Mã nguồn nghi ngờ: `{hit['file']}:{hit['line']}` (score {hit['score']})")

    ai_generated = False
    if model is not None and model.is_configured() and status != "PASSED":
        schema = {
            "type": "object",
            "properties": {
                "rootCause": {"type": "string"},
                "proposedFix": {"type": "string"},
                "fixPrompt": {"type": "string"},
                "ticketTitle": {"type": "string"},
            },
            "required": ["rootCause", "proposedFix", "fixPrompt", "ticketTitle"],
        }
        instruction = (
            "Bạn là kỹ sư QA/Backend senior đang điều tra 1 Test Case bị FAILED hoặc BLOCKED. "
            "Chỉ dựa vào bằng chứng thực tế trong đầu vào, trả lời bằng tiếng Việt rõ ràng, súc tích: "
            "`rootCause` (nguyên nhân gốc khả dĩ nhất), `proposedFix` (các bước khắc phục cụ thể đánh số 1/2/3), "
            "`fixPrompt` (prompt ngắn gọn để Developer copy cho AI Coding Agent sửa lỗi), và `ticketTitle` (tiêu đề Bug Ticket <= 120 ký tự)."
        )
        try:
            ai_out = model.generate(
                instruction,
                {
                    "caseId": case_id,
                    "caseName": case_name,
                    "targetUrl": target_url,
                    "httpMethod": http_method,
                    "status": status,
                    "httpStatus": http_status,
                    "causeCategory": cause_category,
                    "failureSummary": failure_summary,
                    "expectedOutcome": expected_outcome,
                    "evidencePoints": evidence_points,
                    "stepsToReproduce": steps_to_reproduce[:10],
                    "excerpt": str(payload.get("excerpt") or "")[:400],
                    "codeSummary": code_summary,
                    "codeEvidence": code_evidence[:4],
                },
                schema,
                max_tokens=700,
                tier="fast",
            )
            if ai_out.get("rootCause"):
                root_cause = str(ai_out["rootCause"]).strip()
            if ai_out.get("proposedFix"):
                proposed_fix = str(ai_out["proposedFix"]).strip()
            if ai_out.get("fixPrompt"):
                fix_prompt = str(ai_out["fixPrompt"]).strip()
            if ai_out.get("ticketTitle"):
                ticket_title = str(ai_out["ticketTitle"]).strip()[:240]
            ai_generated = True
        except Exception as exc:
            logger.debug("LLM case investigator fallback to deterministic: %s", exc)

    fingerprint = _compute_fingerprint(case_id, target_url, cause_category, failure_summary)
    actual_result = failure_summary or (
        f"Kết thúc với trạng thái {status} (HTTP {http_status})" if http_status else f"Kết thúc với trạng thái {status}"
    )

    ticket_draft = {
        "title": ticket_title,
        "severity": severity,
        "caseId": case_id,
        "caseName": case_name,
        "targetUrl": target_url,
        "rootCause": root_cause,
        "proposedFix": proposed_fix,
        "fixPrompt": fix_prompt,
        "stepsToReproduce": steps_to_reproduce,
        "expectedResult": expected_outcome or "Tất cả bước thao tác và kiểm chứng (assert) đều đạt.",
        "actualResult": actual_result,
        "evidenceFrames": evidence_frames,
        "fingerprint": fingerprint,
    }

    return {
        "caseId": case_id,
        "mode": mode,
        "status": status,
        "causeCategory": cause_category,
        "confidence": confidence,
        "rootCause": root_cause,
        "evidencePoints": evidence_points,
        "proposedFix": proposed_fix,
        "fixPrompt": fix_prompt,
        "ticketDraft": ticket_draft,
        "codeEvidence": code_evidence,
        "aiGenerated": ai_generated,
    }
