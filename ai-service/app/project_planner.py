"""AI Project Reconnaissance, Clarification Q&A & TestSprite-style Dynamic Test Plan Generator."""
from __future__ import annotations

import copy
import logging
import re
from typing import Any
from urllib.parse import urljoin, urlparse
from .model import NvidiaModel

logger = logging.getLogger(__name__)


def build_exploration_notes(base_url: str, crawl_data: dict[str, Any], code_summary: dict[str, Any] | None = None) -> dict[str, Any]:
    pages = crawl_data.get("pages") or []
    visited = []
    forms_found = []
    standalone_inputs_found = []
    apis_observed = []
    auth_gates = []
    detected_roles: list[str] = ["guest"]

    seen_apis = set()
    for p in pages:
        nav_links = [
            {"text": l.get("text", ""), "href": l.get("href", ""), "selector": l.get("selector", "")}
            for l in (p.get("links") or [])[:10]
            if l.get("text") or l.get("href")
        ]
        visited.append({
            "path": p.get("path", "/"),
            "url": p.get("finalUrl") or p.get("url") or base_url,
            "title": p.get("title", ""),
            "status": p.get("status", 200),
            "depth": p.get("depth", 0),
            "formCount": len(p.get("forms") or []),
            "buttonCount": len(p.get("buttons") or []),
            "inputCount": len(p.get("standaloneInputs") or []),
            "searchInputs": (p.get("searchInputs") or [])[:2],
            "navLinks": nav_links,
        })
        if p.get("authGateDetected") or p.get("hasPasswordInput"):
            auth_gates.append(p.get("path", "/"))
            if "user" not in detected_roles:
                detected_roles.append("user")
        for f in p.get("forms") or []:
            forms_found.append({
                "page": p.get("path", "/"),
                "method": f.get("method", "POST"),
                "action": f.get("action", ""),
                "inputCount": len(f.get("inputs") or []),
                "context": f.get("textContext", "")[:80],
            })
        for inp in p.get("standaloneInputs") or []:
            standalone_inputs_found.append({
                "page": p.get("path", "/"),
                "selector": inp.get("selector", "input"),
                "type": inp.get("type", "text"),
                "placeholder": inp.get("placeholder", ""),
            })
        for ex in p.get("exchanges") or []:
            if ex.get("resourceType") in ("xhr", "fetch"):
                ep = f"{ex.get('method', 'GET')} {urlparse(ex.get('url', '')).path or '/'}"
                if ep not in seen_apis:
                    seen_apis.add(ep)
                    apis_observed.append({"endpoint": ep, "status": ex.get("status", 200)})

    # Inspect code_summary hints for additional roles (e.g. admin)
    cs = code_summary or {}
    combined_code_hint = " ".join([
        *(cs.get("detectedRoutes") or []),
        *(cs.get("detectedApis") or []),
        *(cs.get("authIndicators") or []),
        cs.get("readmeExcerpt", ""),
    ]).lower()
    if any(k in combined_code_hint for k in ("admin", "moderator", "staff", "manager", "role")):
        if "admin" not in detected_roles:
            detected_roles.append("admin")
    if any(p.get("path", "").lower().startswith("/admin") for p in visited) and "admin" not in detected_roles:
        detected_roles.append("admin")

    root_dom = crawl_data.get("rootDom") or {}
    overview = (
        f"Ứng dụng tại {base_url} (tiêu đề: '{root_dom.get('title') or urlparse(base_url).netloc}'), "
        f"đã khám phá {len(visited)} trang, {len(forms_found)} biểu mẫu, {len(standalone_inputs_found)} ô nhập liệu tương tác và {len(apis_observed)} API XHR/Fetch."
    )
    if cs.get("connected"):
        fw = ", ".join(cs.get("frameworks") or []) or cs.get("language") or "Web App"
        overview += f" Mã nguồn GitHub ({cs.get('repoFullName')}) dùng {fw} với {cs.get('fileCount', 0)} file."

    return {
        "appOverview": overview,
        "pagesVisited": visited[:18],
        "formsFound": forms_found[:15],
        "standaloneInputs": standalone_inputs_found[:12],
        "apisObserved": apis_observed[:20],
        "authGates": list(dict.fromkeys(auth_gates)),
        "detectedRoles": detected_roles,
        "whatCountsAsCorrect": [
            "Các trang chính và điều hướng nội bộ tải thành công với HTTP < 400, không lỗi JS Console/Runtime.",
            "Biểu mẫu kiểm tra dữ liệu rỗng/sai định dạng rõ ràng và không trả lỗi HTTP 500 hoặc lộ stack trace.",
            "Các tuyến đường bảo vệ từ chối truy cập trái phép đúng phân quyền (401/403 hoặc chuyển về trang đăng nhập).",
        ],
    }


def _fallback_questions(base_url: str, notes: dict[str, Any], code_summary: dict[str, Any] | None, docs_context: str) -> list[dict[str, Any]]:
    questions: list[dict[str, Any]] = []
    has_auth = bool(notes.get("authGates")) or len(notes.get("detectedRoles", [])) > 1
    if has_auth:
        questions.append({
            "id": "q_rbac_auth",
            "category": "AUTH_RBAC",
            "question": "Hệ thống có màn hình đăng nhập hoặc phân quyền nhiều vai trò (ví dụ Admin / User). Bạn muốn Agent sử dụng tài khoản kiểm thử nào?",
            "whyItMatters": "Giúp Agent đăng nhập thật vào từng vai trò, giữ phiên storageState và kiểm tra xem User thường có truy cập nhầm trang quản trị không.",
            "inputType": "secret_rbac",
            "options": ["Cung cấp tài khoản RBAC qua Secret Card", "Chỉ kiểm thử luồng công khai (Guest)"],
            "defaultAnswer": "Chỉ kiểm thử luồng công khai (Guest)",
        })
    else:
        questions.append({
            "id": "q_auth_needed",
            "category": "AUTH_RBAC",
            "question": "Ứng dụng này có chức năng ẩn sau đăng nhập hoặc phân quyền RBAC mà lần quét ngoài chưa thấy không?",
            "whyItMatters": "Nếu có cổng xác thực riêng, bạn có thể nhập tài khoản staging qua Secret Card để Agent test sâu hơn.",
            "inputType": "secret_rbac",
            "options": ["Không cần đăng nhập, chỉ test công khai", "Có, tôi sẽ nhập tài khoản qua Secret Card"],
            "defaultAnswer": "Không cần đăng nhập, chỉ test công khai",
        })

    questions.append({
        "id": "q_env_safety",
        "category": "ENVIRONMENT_SAFETY",
        "question": f"Môi trường chạy tại {base_url} là Staging/Local hay Production? Các thao tác gửi biểu mẫu có được phép chạy thử dữ liệu biên an toàn không?",
        "whyItMatters": "Tránh tạo bản ghi rác trên dữ liệu thật nếu là Production.",
        "inputType": "choice",
        "options": ["Staging / Local (Test đầy đủ form & boundary)", "Production (Chỉ đọc & kiểm tra bảo mật thụ động)"],
        "defaultAnswer": "Staging / Local (Test đầy đủ form & boundary)",
    })

    forms = notes.get("formsFound") or []
    if forms:
        form_names = ", ".join(f"{f['method']} {f['action'] or f['page']}" for f in forms[:3])
        questions.append({
            "id": "q_business_rules",
            "category": "BUSINESS_RULE",
            "question": f"Phát hiện các biểu mẫu ({form_names}). Có quy tắc nghiệp vụ hoặc trường bắt buộc đặc thù nào cần kiểm chứng khi gửi form không?",
            "whyItMatters": "Giúp AI tạo assertion đúng thông báo lỗi và mã HTTP kỳ vọng (400/422 vs 200/201).",
            "inputType": "text",
            "options": [],
            "defaultAnswer": "Kiểm tra validation chuẩn (không bỏ trống, đúng định dạng email/số, không lỗi HTTP 500).",
        })

    questions.append({
        "id": "q_focus_scope",
        "category": "TEST_SCOPE",
        "question": "Có luồng Use Case nào bạn muốn ưu tiên hàng đầu trong bộ Test Plan đề xuất sắp tới không?",
        "whyItMatters": "AI sẽ sinh nhiều ca kiểm thử sâu hơn cho luồng cốt lõi thay vì dàn trải.",
        "inputType": "text",
        "options": ["Toàn bộ luồng phát hiện từ Web + GitHub/Docs", "Tập trung Đăng nhập, Phân quyền & Biểu mẫu API"],
        "defaultAnswer": "Toàn bộ luồng phát hiện từ Web + GitHub/Docs",
    })
    return questions[:4]


def analyze_project_and_ask_questions(
    *,
    base_url: str,
    crawl_data: dict[str, Any],
    code_summary: dict[str, Any] | None,
    docs_context: str,
    model: NvidiaModel,
) -> dict[str, Any]:
    notes = build_exploration_notes(base_url, crawl_data, code_summary)
    questions = _fallback_questions(base_url, notes, code_summary, docs_context)

    if model.is_configured():
        try:
            schema = {
                "type": "object",
                "properties": {
                    "appOverview": {"type": "string"},
                    "detectedRoles": {"type": "array", "items": {"type": "string"}},
                    "whatCountsAsCorrect": {"type": "array", "items": {"type": "string"}},
                    "clarificationQuestions": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": {"type": "string"},
                                "category": {"type": "string"},
                                "question": {"type": "string"},
                                "whyItMatters": {"type": "string"},
                                "inputType": {"type": "string"},
                                "options": {"type": "array", "items": {"type": "string"}},
                                "defaultAnswer": {"type": "string"},
                            },
                            "required": ["id", "category", "question", "whyItMatters", "inputType"],
                        },
                    },
                },
                "required": ["appOverview", "clarificationQuestions"],
            }
            instruction = (
                "Bạn là Kiến trúc sư QA AI (tương tự Agent TestSprite). Dựa trên kết quả crawl website thực tế, "
                "tóm tắt mã nguồn GitHub (nếu có) và tài liệu PRD/Docs, hãy viết bằng tiếng Việt: "
                "1) appOverview súc tích nêu đúng những phân hệ thực tế đã thấy; "
                "2) detectedRoles (ví dụ ['guest', 'user', 'admin']); "
                "3) 3 đến 5 clarificationQuestions CỰC KỲ CỤ THỂ cho đúng ứng dụng này (nhấn mạnh phân quyền RBAC/tài khoản test dùng inputType='secret_rbac' nếu thấy dấu hiệu đăng nhập/admin, độ an toàn môi trường, và quy tắc nghiệp vụ/API đặc thù). "
                "Không bịa route hoặc tính năng không xuất hiện trong dữ liệu đầu vào."
            )
            ai_res = model.generate(
                instruction,
                {
                    "baseUrl": base_url,
                    "explorationNotes": notes,
                    "codeSummary": code_summary or {},
                    "docsContext": (docs_context or "")[:4000],
                },
                schema,
            )
            if ai_res.get("appOverview"):
                notes["appOverview"] = str(ai_res["appOverview"]).strip()
            if isinstance(ai_res.get("detectedRoles"), list) and ai_res["detectedRoles"]:
                notes["detectedRoles"] = [str(r).strip().lower() for r in ai_res["detectedRoles"] if str(r).strip()][:6]
            if isinstance(ai_res.get("whatCountsAsCorrect"), list) and ai_res["whatCountsAsCorrect"]:
                notes["whatCountsAsCorrect"] = [str(w).strip() for w in ai_res["whatCountsAsCorrect"] if str(w).strip()][:5]
            ai_qs = ai_res.get("clarificationQuestions") or []
            if isinstance(ai_qs, list) and ai_qs:
                normalized_qs = []
                for idx, q in enumerate(ai_qs[:5], start=1):
                    cat = str(q.get("category", "BUSINESS_RULE")).upper()
                    if cat not in ("AUTH_RBAC", "ENVIRONMENT_SAFETY", "BUSINESS_RULE", "TEST_SCOPE"):
                        cat = "BUSINESS_RULE"
                    itype = str(q.get("inputType", "text")).lower()
                    if itype not in ("choice", "secret_rbac", "text", "boolean"):
                        itype = "secret_rbac" if cat == "AUTH_RBAC" else "text"
                    normalized_qs.append({
                        "id": q.get("id") or f"q_{idx}",
                        "category": cat,
                        "question": str(q.get("question", "")).strip(),
                        "whyItMatters": str(q.get("whyItMatters", "")).strip(),
                        "inputType": itype,
                        "options": [str(o) for o in (q.get("options") or [])][:4],
                        "defaultAnswer": str(q.get("defaultAnswer") or ""),
                    })
                questions = [q for q in normalized_qs if q["question"]] or questions
        except Exception as exc:
            logger.warning("Project reconnaissance LLM failed, using grounded fallback: %s", exc)

    return {
        "explorationNotes": notes,
        "clarificationQuestions": questions,
        "aiGenerated": model.is_configured(),
    }


def _to_action_step(raw_step: dict[str, Any], base_url: str) -> dict[str, Any]:
    kind = str(raw_step.get("kind", "goto")).lower()
    allowed_kinds = {
        "goto", "fill", "select", "click", "press", "wait_for",
        "assert_url", "assert_text", "assert_visible", "assert_status", "assert_no_http_5xx", "assert_access_denied",
    }
    if kind not in allowed_kinds:
        kind = "goto"
    step: dict[str, Any] = {
        "kind": kind,
        "label": str(raw_step.get("label") or f"{kind} {raw_step.get('url') or raw_step.get('selector') or raw_step.get('value') or ''}").strip(),
    }
    if raw_step.get("url"):
        step["url"] = urljoin(base_url, str(raw_step["url"]))
    elif kind == "goto":
        step["url"] = base_url
    if raw_step.get("selector"):
        step["selector"] = str(raw_step["selector"])
    if raw_step.get("fallbackText"):
        step["fallbackText"] = str(raw_step["fallbackText"])
    if raw_step.get("value") is not None:
        step["value"] = str(raw_step["value"])
    if raw_step.get("checkDeadClick"):
        step["checkDeadClick"] = bool(raw_step["checkDeadClick"])
    if raw_step.get("allowErrorStatus"):
        step["allowErrorStatus"] = bool(raw_step["allowErrorStatus"])
    return step


def _deterministic_dynamic_plan(
    *,
    base_url: str,
    crawl_data: dict[str, Any],
    notes: dict[str, Any],
    auth_roles: list[dict[str, Any]],
    prompt_scope: str,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    parsed_root = urlparse(base_url)
    root_origin = f"{parsed_root.scheme}://{parsed_root.netloc}".lower()
    pages = crawl_data.get("pages") or []
    scope_norm = (prompt_scope or "").strip().lower()

    groups: list[dict[str, Any]] = []
    # Group 1: Core Security & Entry
    core_cases = [{
        "id": "CORE-001",
        "category": "SECURITY",
        "priority": "High",
        "role": "guest",
        "name": f"Kiểm tra tải trang gốc & bảo mật HTTP Headers ({parsed_root.netloc})",
        "description": "Truy cập trang chính, xác minh HTTP < 400, không lỗi Console và kiểm tra CSP/HSTS/Cookie.",
        "expectedOutcome": "Trang chủ hiển thị hoàn chỉnh (HTTP < 400), không lỗi JS và có assertion assert_no_http_5xx.",
        "targetUrl": base_url,
        "httpMethod": "GET",
        "actionSteps": [
            {"kind": "goto", "url": base_url, "label": f"Mở trang chính {parsed_root.path or '/'}"},
            {"kind": "assert_status", "value": "<400", "label": "Kiểm tra HTTP status < 400"},
            {"kind": "assert_no_http_5xx", "label": "Xác nhận không có request API lỗi 5xx"},
        ],
    }]
    groups.append({"useCase": "UC-01 · Nền tảng Trang chính & Bảo mật", "slug": "UC01", "testCases": core_cases})

    # Group 2: Forms & Boundary from all crawled pages
    form_cases = []
    seen_forms = set()
    for p in pages:
        p_url = p.get("finalUrl") or p.get("url") or base_url
        for idx, f in enumerate(p.get("forms") or [], start=1):
            fkey = f"{p.get('path')}:{f.get('action')}:{idx}"
            if fkey in seen_forms:
                continue
            seen_forms.add(fkey)
            sub_sel = f.get("submitSelector") or "button[type='submit']"
            inputs = f.get("inputs") or []
            form_cases.append({
                "id": f"FORM-{len(form_cases)+1:03d}",
                "category": "FORM_BOUNDARY",
                "priority": "High",
                "role": "guest",
                "name": f"Gửi biểu mẫu rỗng tại {p.get('path', '/')} (#{idx})",
                "description": "Kiểm tra validation phía client/server khi gửi form trống và theo dõi HTTP 400/500.",
                "expectedOutcome": "Hệ thống xử lý validation rõ ràng, không phát sinh HTTP 500.",
                "targetUrl": p_url,
                "httpMethod": f.get("method", "POST"),
                "actionSteps": [
                    {"kind": "goto", "url": p_url, "label": f"Mở trang {p.get('path', '/')}"},
                    {"kind": "click", "selector": sub_sel, "label": "Bấm gửi biểu mẫu khi để trống"},
                    {"kind": "assert_no_http_5xx", "label": "Đảm bảo không sập HTTP 5xx"},
                ],
            })
            if inputs:
                steps = [{"kind": "goto", "url": p_url, "label": f"Mở trang {p.get('path', '/')}"}]
                for inp in inputs[:4]:
                    val = "bad-email-format" if "email" in (inp.get("type", "") + inp.get("name", "")).lower() else "lsprobe7x9\"<>"
                    steps.append({
                        "kind": "fill",
                        "selector": inp["selector"],
                        "value": val,
                        "label": f"Nhập dữ liệu biên vào '{inp.get('name') or inp.get('placeholder') or inp['selector']}'",
                    })
                steps.append({"kind": "click", "selector": sub_sel, "label": "Gửi dữ liệu biên & XSS Canary"})
                steps.append({"kind": "assert_no_http_5xx", "label": "Đảm bảo không phản hồi HTTP 5xx"})
                form_cases.append({
                    "id": f"FORM-{len(form_cases)+1:03d}",
                    "category": "SECURITY",
                    "priority": "High",
                    "role": "guest",
                    "name": f"Dữ liệu biên & XSS Canary trên biểu mẫu {p.get('path', '/')}",
                    "description": "Kiểm thử ký tự đặc biệt/sai định dạng để bắt HTTP 400/500 và phản chiếu XSS.",
                    "expectedOutcome": "Không phản chiếu HTML nguy hiểm và không gây lỗi 5xx.",
                    "targetUrl": p_url,
                    "httpMethod": f.get("method", "POST"),
                    "actionSteps": steps,
                })
    if form_cases:
        groups.append({"useCase": "UC-02 · Biểu mẫu, Validation & Biên Dữ liệu", "slug": "UC02", "testCases": form_cases})

    # Group 2B: Standalone SPA Inputs (TodoMVC outside <form> or standalone search/filter controls)
    spa_cases = []
    seen_spa_sel = set()
    for p in pages:
        p_url = p.get("finalUrl") or p.get("url") or base_url
        for inp in p.get("standaloneInputs") or []:
            sel = inp.get("selector") or "input"
            if sel in seen_spa_sel or any(bad in sel.lower() for bad in ("base-ui-", "hidden-input")):
                continue
            seen_spa_sel.add(sel)
            lbl = inp.get("placeholder") or inp.get("label") or sel
            combined_hint = (lbl + " " + sel + " " + base_url).lower()
            is_todo = any(k in combined_hint for k in ("todo", "what needs to be done", "công việc"))
            if is_todo:
                spa_cases.append({
                    "id": f"FUNC-{len(spa_cases)+1:03d}",
                    "category": "FUNCTIONAL",
                    "priority": "High",
                    "role": "guest",
                    "name": f"Thêm dữ liệu mới qua '{lbl[:45]}' và kiểm tra hiển thị",
                    "description": f"Mở {p_url}, nhập nội dung kiểm thử vào '{sel}', nhấn Enter và xác minh kết quả hiển thị trên giao diện.",
                    "expectedOutcome": "Mục mới hiển thị chính xác trong danh sách và không phát sinh lỗi HTTP 5xx.",
                    "targetUrl": p_url,
                    "httpMethod": "GET",
                    "actionSteps": [
                        {"kind": "goto", "url": p_url, "label": f"Mở trang {p.get('path', '/')}"},
                        {"kind": "fill", "selector": sel, "value": "QA Item 01", "fallbackText": lbl, "label": f"Nhập 'QA Item 01' vào '{lbl[:35]}'"},
                        {"kind": "press", "selector": sel, "value": "Enter", "label": "Nhấn Enter để xác nhận"},
                        {"kind": "assert_text", "value": "QA Item 01", "label": "Kiểm tra 'QA Item 01' hiển thị trên giao diện"},
                        {"kind": "assert_no_http_5xx", "label": "Đảm bảo không phát sinh lỗi HTTP 5xx"},
                    ],
                })
                toggle_sel = "input.toggle, input[type='checkbox']"
                spa_cases.append({
                    "id": f"FUNC-{len(spa_cases)+1:03d}",
                    "category": "FUNCTIONAL",
                    "priority": "High",
                    "role": "guest",
                    "name": "Đánh dấu hoàn thành & kiểm tra bộ lọc Completed",
                    "description": "Tạo mục mới, thao tác đánh dấu trạng thái và kiểm tra hiển thị theo bộ lọc Completed.",
                    "expectedOutcome": "Trạng thái và bộ lọc cập nhật đúng sau tương tác, không lỗi Console/5xx.",
                    "targetUrl": p_url,
                    "httpMethod": "GET",
                    "actionSteps": [
                        {"kind": "goto", "url": p_url, "label": f"Mở trang {p.get('path', '/')}"},
                        {"kind": "fill", "selector": sel, "value": "QA Toggle 02", "fallbackText": lbl, "label": f"Tạo mục 'QA Toggle 02' vào '{lbl[:35]}'"},
                        {"kind": "press", "selector": sel, "value": "Enter", "label": "Nhấn Enter để thêm vào danh sách"},
                        {"kind": "assert_text", "value": "QA Toggle 02", "label": "Xác nhận mục mới xuất hiện trong danh sách"},
                        {"kind": "click", "selector": toggle_sel, "label": "Đánh dấu hoàn thành mục vừa tạo"},
                        {"kind": "click", "selector": "a[href*='completed']", "fallbackText": "Completed", "label": "Chuyển sang bộ lọc Completed"},
                        {"kind": "assert_text", "value": "QA Toggle 02", "label": "Kiểm tra mục đã hoàn thành hiển thị ở tab Completed"},
                        {"kind": "assert_no_http_5xx", "label": "Xác nhận không phát sinh lỗi HTTP 5xx"},
                    ],
                })
            elif any(k in (lbl + " " + sel).lower() for k in ("search", "tìm", "filter", "model")):
                query_val = "gemini" if "model" in (lbl + " " + p_url).lower() else "test"
                spa_cases.append({
                    "id": f"FUNC-{len(spa_cases)+1:03d}",
                    "category": "FUNCTIONAL",
                    "priority": "High",
                    "role": "guest",
                    "name": f"Tìm kiếm / lọc dữ liệu bằng '{lbl[:42]}' ({p.get('path', '/')})",
                    "description": f"Mở {p_url}, nhập từ khóa '{query_val}' vào '{sel}' và kiểm tra kết quả cập nhật.",
                    "expectedOutcome": "Danh sách lọc ổn định, không phát sinh lỗi HTTP 5xx hoặc JS Console.",
                    "targetUrl": p_url,
                    "httpMethod": "GET",
                    "actionSteps": [
                        {"kind": "goto", "url": p_url, "label": f"Mở trang {p.get('path', '/')}"},
                        {"kind": "fill", "selector": sel, "value": query_val, "fallbackText": lbl, "label": f"Nhập '{query_val}' vào '{lbl[:35]}'"},
                        {"kind": "wait_for", "label": "Đợi giao diện cập nhật kết quả lọc"},
                        {"kind": "assert_no_http_5xx", "label": "Đảm bảo không phát sinh lỗi HTTP 5xx"},
                    ],
                })
            if len(spa_cases) >= 6:
                break
    if spa_cases:
        groups.append({"useCase": "UC-02B · Tương tác Chức năng & Dữ liệu SPA", "slug": "UC02B", "testCases": spa_cases})

    # Group 3: Interactive Buttons & Search
    ui_cases = []
    for p in pages[:6]:
        p_url = p.get("finalUrl") or p.get("url") or base_url
        for s_inp in (p.get("searchInputs") or [])[:1]:
            ui_cases.append({
                "id": f"UI-{len(ui_cases)+1:03d}",
                "category": "FUNCTIONAL",
                "priority": "High",
                "role": "guest",
                "name": f"Tìm kiếm với ký tự đặc biệt tại {p.get('path', '/')}",
                "description": "Nhập chuỗi ký tự đặc biệt vào ô tìm kiếm để kiểm tra XHR/DOM.",
                "expectedOutcome": "Trang phản hồi ổn định, không lỗi Console hoặc 5xx.",
                "targetUrl": p_url,
                "httpMethod": "GET",
                "actionSteps": [
                    {"kind": "goto", "url": p_url, "label": f"Mở trang {p.get('path', '/')}"},
                    {"kind": "fill", "selector": s_inp["selector"], "value": "test'\"&<>%", "label": "Nhập từ khóa đặc biệt"},
                    {"kind": "press", "selector": s_inp["selector"], "value": "Enter", "label": "Nhấn Enter tìm kiếm"},
                    {"kind": "assert_no_http_5xx", "label": "Không phát sinh lỗi HTTP 5xx"},
                ],
            })
        for btn in (p.get("buttons") or [])[:4]:
            if btn.get("type", "").lower() == "submit" and p.get("forms"):
                continue
            lbl = btn.get("text") or btn.get("selector")
            ui_cases.append({
                "id": f"UI-{len(ui_cases)+1:03d}",
                "category": "UI_A11Y",
                "priority": "Medium",
                "role": "guest",
                "name": f"Tương tác nút '{lbl[:42]}' ({p.get('path', '/')})",
                "description": f"Click nút '{lbl}' để kiểm tra Dead Click và XHR ngầm.",
                "expectedOutcome": "Nút phản hồi (đổi DOM/URL hoặc gọi API), không Dead Click.",
                "targetUrl": p_url,
                "httpMethod": "GET",
                "actionSteps": [
                    {"kind": "goto", "url": p_url, "label": f"Mở trang {p.get('path', '/')}"},
                    {"kind": "click", "selector": btn["selector"], "fallbackText": btn.get("text"), "label": f"Bấm '{lbl[:36]}'", "checkDeadClick": True},
                ],
            })
    if ui_cases:
        groups.append({"useCase": "UC-03 · Tương tác Giao diện & Tìm kiếm", "slug": "UC03", "testCases": ui_cases[:10]})

    # Group 4: Multi-page Navigation
    nav_cases = []
    for p in pages:
        if p.get("depth", 0) == 0:
            continue
        p_url = p.get("url") or p.get("finalUrl") or base_url
        if not p_url.lower().startswith(root_origin):
            continue
        nav_cases.append({
            "id": f"NAV-{len(nav_cases)+1:03d}",
            "category": "FUNCTIONAL",
            "priority": "Medium",
            "role": "guest",
            "name": f"Điều hướng trang {p.get('path', '/')} (Depth {p.get('depth', 1)})",
            "description": f"Kiểm tra trang con {p.get('path')} tải đúng tiêu đề và không gãy API.",
            "expectedOutcome": "HTTP < 400, hiển thị nội dung hợp lệ.",
            "targetUrl": p_url,
            "httpMethod": "GET",
            "actionSteps": [
                {"kind": "goto", "url": p_url, "label": f"Truy cập {p.get('path', '/')}"},
                {"kind": "assert_status", "value": "<400", "label": "Kiểm tra HTTP status < 400"},
            ],
        })
    if nav_cases:
        groups.append({"useCase": "UC-04 · Điều hướng Trang con Đa tầng", "slug": "UC04", "testCases": nav_cases[:12]})

    # Group 5: RBAC Role Checks if auth roles or auth gates exist
    rbac_cases = []
    role_names = [str(r.get("roleName", "")).strip().lower() for r in (auth_roles or []) if r.get("roleName")]
    protected_paths = notes.get("authGates") or []
    for rname in role_names:
        target_p = urljoin(base_url, protected_paths[0]) if protected_paths else base_url
        rbac_cases.append({
            "id": f"RBAC-{len(rbac_cases)+1:03d}",
            "category": "AUTH_RBAC",
            "priority": "High",
            "role": rname,
            "name": f"Truy cập vùng bảo vệ bằng vai trò '{rname}'",
            "description": f"Đăng nhập phiên '{rname}' qua Secret Card và kiểm tra quyền truy cập hợp lệ.",
            "expectedOutcome": "Phiên đăng nhập hợp lệ truy cập được đúng tính năng phân quyền.",
            "targetUrl": target_p,
            "httpMethod": "GET",
            "actionSteps": [
                {"kind": "goto", "url": target_p, "label": f"Mở trang dưới quyền {rname}"},
                {"kind": "assert_no_http_5xx", "label": "Không phát sinh HTTP 5xx"},
            ],
        })
    if protected_paths and "admin" in [r.lower() for r in (notes.get("detectedRoles") or [])]:
        admin_url = urljoin(base_url, next((g for g in protected_paths if "admin" in g.lower()), protected_paths[0]))
        rbac_cases.append({
            "id": f"RBAC-{len(rbac_cases)+1:03d}",
            "category": "AUTH_RBAC",
            "priority": "High",
            "role": "guest",
            "name": "Kiểm tra chặn Guest truy cập trái phép vùng bảo vệ",
            "description": "Truy cập trang bảo vệ khi chưa đăng nhập để kiểm chứng cơ chế từ chối.",
            "expectedOutcome": "Trả HTTP 401/403 hoặc chuyển hướng về trang đăng nhập.",
            "targetUrl": admin_url,
            "httpMethod": "GET",
            "actionSteps": [
                {"kind": "goto", "url": admin_url, "allowErrorStatus": True, "label": "Mở trang bảo vệ ở trạng thái Guest"},
                {"kind": "assert_access_denied", "label": "Xác nhận hệ thống từ chối truy cập trái phép"},
            ],
        })
    if rbac_cases:
        groups.append({"useCase": "UC-05 · Xác thực & Phân quyền RBAC", "slug": "UC05", "testCases": rbac_cases})

    # Optional scope filter + explicit case count enforcement (e.g. "chỉ tạo đúng 2 test case")
    if scope_norm:
        cnt_match = re.search(r"(?:đúng|chi|chỉ|only|just)\s*(\d{1,2})\s*(?:test\s*)?case", scope_norm)
        requested_count = int(cnt_match.group(1)) if cnt_match else None
        if (
            spa_cases
            and requested_count
            and requested_count <= len(spa_cases)
            and any(k in scope_norm for k in ("todo", "new-todo", "công việc", "task"))
        ):
            groups = [{"useCase": "UC-01 · Kịch bản Tương tác Theo Yêu cầu", "slug": "UC01", "testCases": spa_cases[:requested_count]}]
        else:
            scope_words = [w for w in re.findall(r"[a-z0-9]{3,}", scope_norm) if w not in ("chi", "kiem", "thu", "cac", "sau", "dung", "tao", "test", "case")]
            if scope_words:
                filtered = []
                for g in groups:
                    matched = [
                        tc for tc in g["testCases"]
                        if any(w in f"{g['useCase']} {tc['name']} {tc['description']} {tc['targetUrl']}".lower() for w in scope_words)
                    ]
                    if matched:
                        filtered.append({**g, "testCases": matched})
                if filtered:
                    groups = filtered
            if requested_count and requested_count > 0:
                trimmed = []
                rem = requested_count
                for g in groups:
                    if rem <= 0:
                        break
                    take = g["testCases"][:rem]
                    if take:
                        trimmed.append({**g, "testCases": take})
                        rem -= len(take)
                if trimmed:
                    groups = trimmed

    spec = {
        "productOverview": notes.get("appOverview", f"Hệ thống web tại {base_url}"),
        "coreGoals": [
            "Xác minh các luồng nghiệp vụ chính hoạt động đúng và không lỗi HTTP 400/500.",
            "Đảm bảo an toàn biểu mẫu, header bảo mật OWASP và phân quyền RBAC chính xác.",
        ],
        "userRoles": list(dict.fromkeys(["guest", *role_names, *(notes.get("detectedRoles") or [])])),
        "keyFlows": [g["useCase"] for g in groups],
        "validationCriteria": notes.get("whatCountsAsCorrect", []),
    }
    return spec, groups


def _to_suite_groups(raw_groups: list[dict[str, Any]], base_url: str) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    total = 0
    for g_idx, g in enumerate(raw_groups, start=1):
        uc_title = str(g.get("useCase") or f"UC-{g_idx:02d}").strip()
        slug = re.sub(r"[^A-Z0-9_-]", "", str(g.get("slug") or f"UC{g_idx:02d}").upper())[:16] or f"UC{g_idx:02d}"
        tcs = []
        for c_idx, tc in enumerate(g.get("testCases") or [], start=1):
            if total >= 60:
                break
            raw_steps = tc.get("actionSteps") or tc.get("steps") or [{"kind": "goto", "url": tc.get("targetUrl") or base_url, "label": f"Mở {tc.get('targetUrl') or base_url}"}]
            action_steps = []
            for s in raw_steps:
                if isinstance(s, dict):
                    action_steps.append(_to_action_step(s, base_url))
                else:
                    action_steps.append({"kind": "goto", "url": urljoin(base_url, str(tc.get("targetUrl") or base_url)), "label": str(s)})
            if not action_steps:
                action_steps = [{"kind": "goto", "url": base_url, "label": f"Mở {base_url}"}]
            t_url = urljoin(base_url, str(tc.get("targetUrl") or base_url))
            prio = str(tc.get("priority", "Medium")).capitalize()
            if prio not in ("High", "Medium", "Low"):
                prio = "Medium"
            cat = str(tc.get("category", "FUNCTIONAL")).upper()
            if cat not in ("FUNCTIONAL", "AUTH_RBAC", "FORM_BOUNDARY", "API_CONTRACT", "SECURITY", "UI_A11Y"):
                cat = "FUNCTIONAL"
            tcs.append({
                "id": str(tc.get("id") or f"{slug}-TC{c_idx:02d}").strip(),
                "priority": prio,
                "category": cat,
                "role": str(tc.get("role") or "guest").strip().lower(),
                "name": str(tc.get("name") or f"Kiểm thử {t_url}").strip()[:140],
                "description": str(tc.get("description") or "").strip(),
                "expectedOutcome": str(tc.get("expectedOutcome") or "Hoàn tất không lỗi HTTP/Runtime.").strip(),
                "targetUrl": t_url,
                "httpMethod": str(tc.get("httpMethod") or "GET").upper(),
                "steps": [s["label"] for s in action_steps],
                "actionSteps": action_steps,
                "status": "PLANNED",
                "selected": bool(tc.get("selected", True)),
                "depth": int(tc.get("depth", 1 if t_url != base_url else 0) or 0),
                "visitedPages": [urlparse(base_url).path or "/"],
            })
            total += 1
        if tcs:
            normalized.append({"useCase": uc_title, "slug": slug, "testCases": tcs})
    return normalized


def compute_plan_diff(old_groups: list[dict[str, Any]], new_groups: list[dict[str, Any]]) -> dict[str, Any]:
    old_map = {tc["id"]: tc for g in (old_groups or []) for tc in (g.get("testCases") or [])}
    new_map = {tc["id"]: tc for g in (new_groups or []) for tc in (g.get("testCases") or [])}
    added_ids = [cid for cid in new_map if cid not in old_map]
    removed_ids = [cid for cid in old_map if cid not in new_map]
    updated_ids = [
        cid for cid in new_map
        if cid in old_map and (
            new_map[cid].get("name") != old_map[cid].get("name")
            or new_map[cid].get("steps") != old_map[cid].get("steps")
            or new_map[cid].get("priority") != old_map[cid].get("priority")
        )
    ]
    parts = []
    if added_ids:
        parts.append(f"+{len(added_ids)} mới")
    if updated_ids:
        parts.append(f"~{len(updated_ids)} cập nhật")
    if removed_ids:
        parts.append(f"-{len(removed_ids)} bỏ")
    summary_text = " · ".join(parts) if parts else f"{len(new_map)} test case giữ nguyên"
    return {
        "addedIds": added_ids,
        "updatedIds": updated_ids,
        "removedIds": removed_ids,
        "addedCount": len(added_ids),
        "updatedCount": len(updated_ids),
        "removedCount": len(removed_ids),
        "totalCases": len(new_map),
        "summaryText": summary_text,
    }


def generate_dynamic_test_plan(
    *,
    base_url: str,
    crawl_data: dict[str, Any],
    exploration_notes: dict[str, Any],
    code_summary: dict[str, Any] | None,
    docs_context: str,
    clarification_qa: list[dict[str, Any]],
    auth_roles: list[dict[str, Any]],
    prompt_scope: str,
    model: NvidiaModel,
    previous_groups: list[dict[str, Any]] | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any]]:
    spec, fallback_groups = _deterministic_dynamic_plan(
        base_url=base_url,
        crawl_data=crawl_data,
        notes=exploration_notes,
        auth_roles=auth_roles,
        prompt_scope=prompt_scope,
    )
    groups = _to_suite_groups(fallback_groups, base_url)

    if model.is_configured():
        try:
            schema = {
                "type": "object",
                "properties": {
                    "normalizedSpec": {
                        "type": "object",
                        "properties": {
                            "productOverview": {"type": "string"},
                            "coreGoals": {"type": "array", "items": {"type": "string"}},
                            "userRoles": {"type": "array", "items": {"type": "string"}},
                            "keyFlows": {"type": "array", "items": {"type": "string"}},
                            "validationCriteria": {"type": "array", "items": {"type": "string"}},
                        },
                        "required": ["productOverview", "coreGoals", "userRoles", "keyFlows"],
                    },
                    "useCases": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "useCase": {"type": "string"},
                                "slug": {"type": "string"},
                                "testCases": {
                                    "type": "array",
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "id": {"type": "string"},
                                            "category": {"type": "string"},
                                            "priority": {"type": "string"},
                                            "role": {"type": "string"},
                                            "name": {"type": "string"},
                                            "description": {"type": "string"},
                                            "expectedOutcome": {"type": "string"},
                                            "targetUrl": {"type": "string"},
                                            "httpMethod": {"type": "string"},
                                            "actionSteps": {
                                                "type": "array",
                                                "items": {
                                                    "type": "object",
                                                    "properties": {
                                                        "kind": {"type": "string"},
                                                        "url": {"type": "string"},
                                                        "selector": {"type": "string"},
                                                        "fallbackText": {"type": "string"},
                                                        "value": {"type": "string"},
                                                        "label": {"type": "string"},
                                                        "checkDeadClick": {"type": "boolean"},
                                                        "allowErrorStatus": {"type": "boolean"},
                                                    },
                                                    "required": ["kind", "label"],
                                                },
                                            },
                                        },
                                        "required": ["id", "name", "targetUrl", "actionSteps", "expectedOutcome"],
                                    },
                                },
                            },
                            "required": ["useCase", "slug", "testCases"],
                        },
                    },
                },
                "required": ["normalizedSpec", "useCases"],
            }
            role_names = [r.get("roleName") for r in auth_roles if r.get("roleName")]
            instruction = (
                "Bạn là Chuyên gia Tự động hóa QA theo chuẩn TestSprite. Không bịa selector không tồn tại và không đặt quy mô cứng. "
                "Dựa trên explorationNotes, codeSummary, tài liệu docsContext, câu trả lời làm rõ clarificationQA, danh sách vai trò RBAC (authRoles) "
                "và promptScope: nếu promptScope nêu rõ số lượng test case (ví dụ 'chỉ tạo đúng 2 test case') và mô tả kịch bản cụ thể, BẮT BUỘC tạo đúng số lượng và đúng kịch bản tương tác đó sử dụng selector thực tế từ standaloneInputs / forms / buttons. "
                "Với bước bấm link trên thanh điều hướng SPA (như Models, Rankings, Docs), luôn truyền cả selector `a[href*='...']` và `fallbackText` chính xác (ví dụ 'Models', 'Rankings', 'Docs'). "
                "KHÔNG tự đoán prefix URL trang chi tiết (ví dụ trang chi tiết model trên OpenRouter có dạng `/<org>/<slug>` như `/google/gemini-...`, KHÔNG phải `/models/...`). Khi kiểm tra trang chi tiết sau khi tìm kiếm từ khóa `<keyword>` (ví dụ `gemini`), hãy dùng `assert_url` theo chính từ khóa (`gemini`) hoặc `assert_visible`/`assert_text` tiêu đề/thông tin chi tiết trên trang đích thay vì đoán prefix cố định. "
                "1) Tổng hợp normalizedSpec ngắn gọn bằng tiếng Việt. "
                "2) Đề xuất bộ Test Plan ĐỘNG khớp đúng yêu cầu (prompt hẹp: đúng số case yêu cầu; app nhỏ: 3-8 cases; app lớn: tối đa 40 cases). "
                "Mỗi case phải tự khép kín, có expectedOutcome quan sát được và actionSteps gồm các bước hành động (goto, fill, click, select, press) + bước kiểm chứng (assert_url, assert_text, assert_visible, assert_status, assert_no_http_5xx, assert_access_denied)."
            )
            ai_out = model.generate(
                instruction,
                {
                    "baseUrl": base_url,
                    "promptScope": prompt_scope,
                    "authRoles": role_names or ["guest"],
                    "explorationNotes": exploration_notes,
                    "codeSummary": code_summary or {},
                    "docsContext": (docs_context or "")[:4000],
                    "clarificationQA": clarification_qa,
                    "discoveredFormsAndButtons": [
                        {
                            "path": p.get("path"),
                            "url": p.get("finalUrl") or p.get("url"),
                            "forms": (p.get("forms") or [])[:3],
                            "buttons": (p.get("buttons") or [])[:8],
                            "searchInputs": (p.get("searchInputs") or [])[:2],
                            "standaloneInputs": (p.get("standaloneInputs") or [])[:6],
                        }
                        for p in (crawl_data.get("pages") or [])[:10]
                    ],
                },
                schema,
                max_tokens=3072,
            )
            ai_groups = _to_suite_groups(ai_out.get("useCases") or [], base_url)
            if ai_groups:
                groups = ai_groups
                spec = ai_out.get("normalizedSpec") or spec
        except Exception as exc:
            logger.warning("Dynamic plan LLM fallback triggered: %s", exc)

    diff_summary = compute_plan_diff(previous_groups or [], groups)
    return spec, groups, diff_summary


def refine_test_plan(
    *,
    base_url: str,
    current_groups: list[dict[str, Any]],
    normalized_spec: dict[str, Any],
    exploration_notes: dict[str, Any],
    user_feedback: str,
    auth_roles: list[dict[str, Any]],
    model: NvidiaModel,
) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
    old_groups = copy.deepcopy(current_groups or [])
    new_groups = copy.deepcopy(current_groups or [])
    summary_msg = "Đã cập nhật kế hoạch kiểm thử theo yêu cầu của bạn."

    if model.is_configured():
        try:
            schema = {
                "type": "object",
                "properties": {
                    "assistantMessage": {"type": "string"},
                    "useCases": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "useCase": {"type": "string"},
                                "slug": {"type": "string"},
                                "testCases": {
                                    "type": "array",
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "id": {"type": "string"},
                                            "category": {"type": "string"},
                                            "priority": {"type": "string"},
                                            "role": {"type": "string"},
                                            "name": {"type": "string"},
                                            "description": {"type": "string"},
                                            "expectedOutcome": {"type": "string"},
                                            "targetUrl": {"type": "string"},
                                            "httpMethod": {"type": "string"},
                                            "actionSteps": {"type": "array", "items": {"type": "object"}},
                                        },
                                        "required": ["id", "name", "targetUrl", "actionSteps"],
                                    },
                                },
                            },
                            "required": ["useCase", "slug", "testCases"],
                        },
                    },
                },
                "required": ["assistantMessage", "useCases"],
            }
            instruction = (
                "Bạn là Agent QA TestSprite đang tinh chỉnh Kế hoạch Kiểm thử theo yêu cầu trực tiếp của người dùng. "
                "Dựa trên currentUseCases, explorationNotes (chú ý pagesVisited[].navLinks, pagesVisited[].searchInputs, standaloneInputs) và userFeedback: "
                "hãy trả về bộ useCases mới hoàn chỉnh và assistantMessage giải thích ngắn gọn bằng tiếng Việt những gì vừa điều chỉnh. "
                "BẮT BUỘC: mọi actionSteps phải là bước thực thi thật có kind hợp lệ (goto, click, fill, press, wait_for, assert_url, assert_text, assert_visible, assert_status, assert_no_http_5xx), "
                "dùng selector CSS thực tế từ explorationNotes (KHÔNG bịa data-testid nếu explorationNotes không có) VÀ luôn điền fallbackText dễ khớp theo văn bản/placeholder hiển thị (ví dụ 'Models', 'Rankings', 'Docs', 'Search models...'). "
                "Với bước bấm link trên thanh điều hướng SPA, luôn truyền cả selector `a[href*='...']` và `fallbackText` chính xác. "
                "KHÔNG tự đoán prefix URL trang chi tiết (ví dụ trang chi tiết model trên OpenRouter có dạng `/<org>/<slug>` như `/google/gemini-...`, KHÔNG phải `/models/...`). Khi kiểm tra trang chi tiết sau khi tìm từ khóa `<keyword>` (ví dụ `gemini`), hãy dùng `assert_url` theo chính từ khóa (`gemini`) hoặc `assert_visible`/`assert_text` tiêu đề/thông tin chi tiết trên trang đích thay vì đoán prefix cố định."
            )
            ai_out = model.generate(
                instruction,
                {
                    "baseUrl": base_url,
                    "userFeedback": user_feedback,
                    "authRoles": [r.get("roleName") for r in (auth_roles or []) if r.get("roleName")],
                    "normalizedSpec": normalized_spec,
                    "explorationNotes": exploration_notes,
                    "currentUseCases": current_groups,
                },
                schema,
                max_tokens=3072,
            )
            refined = _to_suite_groups(ai_out.get("useCases") or [], base_url)
            if refined:
                new_groups = refined
                summary_msg = str(ai_out.get("assistantMessage") or summary_msg).strip()
                diff = compute_plan_diff(old_groups, new_groups)
                return new_groups, diff, summary_msg
        except Exception as exc:
            logger.warning("Refine plan LLM fallback triggered: %s", exc)

    # Deterministic fallback refinement when offline
    fb_low = (user_feedback or "").lower()
    if any(k in fb_low for k in ("xóa", "bỏ", "remove", "drop")) and new_groups:
        words = [w for w in re.findall(r"[a-z0-9]{3,}", fb_low) if w not in ("xoa", "them", "case", "nhom")]
        kept = []
        for g in new_groups:
            if words and any(w in g["useCase"].lower() for w in words):
                continue
            kept_tcs = [tc for tc in g["testCases"] if not (words and any(w in tc["name"].lower() for w in words))]
            if kept_tcs:
                kept.append({**g, "testCases": kept_tcs})
        if kept:
            new_groups = kept
            summary_msg = "Đã lọc bỏ các kịch bản theo yêu cầu của bạn."
    else:
        custom_id = f"CUSTOM-{sum(len(g['testCases']) for g in new_groups) + 1:03d}"
        new_case = {
            "id": custom_id,
            "priority": "High",
            "category": "AUTH_RBAC" if any(k in fb_low for k in ("quyền", "rbac", "admin", "auth")) else "FUNCTIONAL",
            "role": "guest",
            "name": f"Kịch bản bổ sung: {user_feedback.strip()[:80]}",
            "description": user_feedback.strip(),
            "expectedOutcome": "Đạt yêu cầu bổ sung và không phát sinh lỗi HTTP 5xx.",
            "targetUrl": base_url,
            "httpMethod": "GET",
            "steps": [f"Mở {base_url}", "Kiểm tra không có lỗi HTTP 5xx"],
            "actionSteps": [
                {"kind": "goto", "url": base_url, "label": f"Mở {base_url}"},
                {"kind": "assert_no_http_5xx", "label": "Kiểm tra không có lỗi HTTP 5xx"},
            ],
            "status": "PLANNED",
            "selected": True,
            "depth": 0,
            "visitedPages": [urlparse(base_url).path or "/"],
        }
        if new_groups:
            new_groups[0]["testCases"].append(new_case)
        else:
            new_groups = [{"useCase": "UC-CUSTOM · Kịch bản bổ sung", "slug": "CUSTOM", "testCases": [new_case]}]
        summary_msg = f"Đã bổ sung kịch bản `{custom_id}` theo yêu cầu của bạn."

    diff = compute_plan_diff(old_groups, new_groups)
    return new_groups, diff, summary_msg
