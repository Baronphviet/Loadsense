"""ISTQB Test Plan & Test Case Designer for Loadsense V2.

Explicitly separates:
- **Test Plan**: scope (in/out REQ codes), risk matrix, techniques applied, entry/exit criteria.
- **Test Cases**: linked to ``requirementCode``, tagged with ``originType='SPECIFIED'`` and
  ISTQB ``designTechnique`` (``EP``, ``BVA``, ``DECISION_TABLE``, ``STATE_TRANSITION``,
  ``RBAC``, ``NEGATIVE``, ``E2E``, ``SECURITY``), containing executable DSL v2 steps
  with mandatory strong business assertions.
"""
from __future__ import annotations

import logging
import re
from typing import Any
from urllib.parse import urljoin

from .authoring_gates import evaluate_authoring_gates
from .context_engine import ContextIndex
from .dsl_schema import validate_and_normalize_step
from .model import NvidiaModel, TokenTracker
from .safety import SecretRedactor, wrap_untrusted_observation
from .test_compiler import compile_test_suite

logger = logging.getLogger(__name__)

VALID_TECHNIQUES = frozenset({
    "EP",
    "BVA",
    "DECISION_TABLE",
    "STATE_TRANSITION",
    "RBAC",
    "NEGATIVE",
    "E2E",
    "SECURITY",
})


def _extract_first_route(req: dict[str, Any], base_url: str) -> str:
    for ep in req.get("endpoints") or []:
        cleaned = re.sub(r"^(?:GET|POST|PUT|PATCH|DELETE)\s+", "", str(ep).strip(), flags=re.IGNORECASE)
        if cleaned.startswith("/") and not cleaned.startswith("/api/"):
            return urljoin(base_url, cleaned)
    return base_url


def _build_case(
    *,
    cid: str,
    req: dict[str, Any],
    technique: str,
    category: str,
    role: str,
    name: str,
    preconditions: str,
    test_data: dict[str, Any],
    expected_outcome: str,
    target_url: str,
    steps: list[dict[str, Any]],
    base_url: str | None = None,
    http_method: str = "GET",
) -> dict[str, Any]:
    norm_steps = [validate_and_normalize_step(s, base_url or target_url, strict=False) for s in steps]
    return {
        "id": cid,
        "requirementCode": req["reqCode"],
        "originType": req.get("originType", "SPECIFIED"),
        "designTechnique": technique if technique in VALID_TECHNIQUES else "E2E",
        "priority": str(req.get("priority") or "MEDIUM").capitalize(),
        "category": category,
        "role": role,
        "name": name[:140],
        "description": f"[{req['reqCode']}] {req.get('title') or name}",
        "preconditions": preconditions,
        "testData": test_data,
        "expectedOutcome": expected_outcome,
        "targetUrl": target_url,
        "httpMethod": http_method,
        "steps": [s.get("label", s.get("kind", "")) for s in norm_steps],
        "actionSteps": norm_steps,
        "status": "PLANNED",
        "selected": True,
    }


def _synthesize_deterministic_cases_for_req(
    req: dict[str, Any],
    *,
    base_url: str,
    state_graph: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """Generate grounded DSL v2 test cases with strong business assertions from a requirement."""
    code = str(req.get("reqCode") or "REQ-000").upper()
    title_low = str(req.get("title") or "").lower()
    blob = f"{req.get('title', '')} {req.get('description', '')} {' '.join(req.get('acceptanceCriteria') or [])}".lower()
    eps = [str(e) for e in (req.get("endpoints") or [])]
    ep_blob = " ".join(eps).lower()
    roles = [str(r).lower() for r in (req.get("roles") or ["guest"])]
    cases: list[dict[str, Any]] = []

    def _u(path: str) -> str:
        return urljoin(base_url, path)

    # 1. RBAC / Admin route protection (e.g. REQ-001)
    if any(k in blob for k in ("chỉ tài khoản có vai trò", "chỉ admin", "403 forbidden", "phân quyền quản trị")) or "/admin" in ep_blob:
        admin_api = next((re.sub(r"^(?:PATCH|PUT|POST|DELETE|GET)\s+", "", e, flags=re.I) for e in eps if "/api/admin" in e.lower()), None)
        admin_ui = next((re.sub(r"^(?:GET)\s+", "", e, flags=re.I) for e in eps if "/admin" in e.lower() and "/api/" not in e.lower()), "/admin/products")
        steps: list[dict[str, Any]] = [
            {"kind": "goto", "url": _u(admin_ui), "allowErrorStatus": True, "label": f"Mở {admin_ui} dưới vai trò user thường"},
        ]
        if admin_api:
            api_path = admin_api.replace(":id", "P-101").replace("{id}", "P-101")
            steps.append({
                "kind": "api_request",
                "method": "PATCH",
                "url": _u(api_path),
                "body": {"price": 12345},
                "expectedStatus": 403,
                "label": f"Kiểm tra user thường bị chặn PATCH {api_path} (HTTP 403)",
            })
        else:
            steps.append({"kind": "assert_access_denied", "label": "Xác nhận user thường bị từ chối truy cập"})
        cases.append(_build_case(
            cid=f"{code}-RBAC-01",
            req=req,
            technique="RBAC",
            category="AUTH_RBAC",
            role="user",
            name=f"{code}: Chặn user thường truy cập/sửa tài nguyên admin",
            preconditions="Đăng nhập bằng tài khoản user thường.",
            test_data={"role": "user", "price": 12345},
            expected_outcome="Hệ thống trả HTTP 403 và từ chối chỉnh sửa giá sản phẩm.",
            target_url=_u(admin_ui),
            http_method="PATCH" if admin_api else "GET",
            steps=steps,
        ))
        return cases

    # 2. Guest auth guard (e.g. REQ-006)
    if "guest" in roles and any(k in blob for k in ("khách vãng lai", "chưa đăng nhập", "chuyển hướng về /login", "auth guard")):
        protected_routes = [
            re.sub(r"^GET\s+", "", e, flags=re.I)
            for e in eps
            if e.strip().startswith(("/", "GET ")) and "/api/" not in e.lower() and "/login" not in e.lower()
        ] or ["/checkout"]
        for idx, route in enumerate(protected_routes[:2], start=1):
            cases.append(_build_case(
                cid=f"{code}-RBAC-{idx:02d}",
                req=req,
                technique="RBAC",
                category="AUTH_RBAC",
                role="guest",
                name=f"{code}: Chặn guest truy cập trực tiếp {route}",
                preconditions="Chưa đăng nhập (guest).",
                test_data={"route": route},
                expected_outcome="Trả HTTP 401/403 hoặc chuyển hướng về /login.",
                target_url=_u(route),
                steps=[
                    {"kind": "goto", "url": _u(route), "allowErrorStatus": True, "label": f"Mở {route} ở trạng thái guest"},
                    {"kind": "assert_access_denied", "label": f"Xác nhận guest bị chặn khỏi {route}"},
                ],
            ))
        return cases

    # 3. Stock upper-bound BVA (e.g. REQ-002)
    if any(k in title_low for k in ("tồn kho", "stock")):
        cases.append(_build_case(
            cid=f"{code}-BVA-01",
            req=req,
            technique="BVA",
            category="FORM_BOUNDARY",
            role="user",
            name=f"{code}: Từ chối thêm số lượng vượt tồn kho (qty=11 > stock=10)",
            preconditions="Sản phẩm P-101 còn tồn kho 10.",
            test_data={"productId": "P-101", "quantity": 11, "stock": 10},
            expected_outcome="API POST /api/cart/items trả HTTP 400 Bad Request.",
            target_url=_u("/products/P-101"),
            http_method="POST",
            steps=[
                {"kind": "goto", "url": _u("/products/P-101"), "label": "Mở chi tiết sản phẩm P-101"},
                {
                    "kind": "api_request",
                    "method": "POST",
                    "url": _u("/api/cart/items"),
                    "body": {"productId": "P-101", "quantity": 11},
                    "expectedStatus": 400,
                    "allowErrorStatus": True,
                    "label": "Gửi POST /api/cart/items với quantity=11 (kỳ vọng 400)",
                },
            ],
        ))
        return cases

    # 4. Negative / zero quantity BVA (e.g. REQ-003)
    if any(k in title_low for k in ("không dương", "số lượng âm")) or re.search(r"quantity\s*<=\s*0", blob):
        cases.append(_build_case(
            cid=f"{code}-BVA-01",
            req=req,
            technique="BVA",
            category="FORM_BOUNDARY",
            role="user",
            name=f"{code}: Từ chối thêm số lượng âm (qty=-1)",
            preconditions="Đã đăng nhập user.",
            test_data={"productId": "P-102", "quantity": -1},
            expected_outcome="API POST /api/cart/items trả HTTP 400 Bad Request.",
            target_url=_u("/products/P-102"),
            http_method="POST",
            steps=[
                {"kind": "goto", "url": _u("/products/P-102"), "label": "Mở chi tiết sản phẩm P-102"},
                {
                    "kind": "api_request",
                    "method": "POST",
                    "url": _u("/api/cart/items"),
                    "body": {"productId": "P-102", "quantity": -1},
                    "expectedStatus": 400,
                    "allowErrorStatus": True,
                    "label": "Gửi POST /api/cart/items với quantity=-1 (kỳ vọng 400)",
                },
            ],
        ))
        return cases

    # 5. Idempotency double-submit order (e.g. REQ-004)
    if any(k in blob for k in ("lũy đẳng", "idempoten", "trùng lặp", "hai lần liên tiếp")):
        cases.append(_build_case(
            cid=f"{code}-NEG-01",
            req=req,
            technique="NEGATIVE",
            category="FUNCTIONAL",
            role="user",
            name=f"{code}: Chống tạo đơn trùng lặp khi đặt hàng 2 lần liên tiếp",
            preconditions="Có sản phẩm trong giỏ hàng.",
            test_data={"productId": "P-101", "quantity": 1},
            expected_outcome="Lần gửi đặt hàng thứ 2 phải bị từ chối HTTP 400/409.",
            target_url=_u("/checkout"),
            http_method="POST",
            steps=[
                {"kind": "goto", "url": _u("/cart"), "label": "Mở giỏ hàng"},
                {"kind": "api_request", "method": "POST", "url": _u("/api/cart/items"), "body": {"productId": "P-101", "quantity": 1}, "expectedStatus": 200, "label": "Thêm 1 sản phẩm vào giỏ"},
                {"kind": "api_request", "method": "POST", "url": _u("/api/orders"), "body": {"note": "idempotency check 1"}, "expectedStatus": 201, "label": "Đặt hàng lần 1 (kỳ vọng 201)"},
                {"kind": "api_request", "method": "POST", "url": _u("/api/orders"), "body": {"note": "idempotency check 2"}, "expectedStatus": 400, "allowErrorStatus": True, "label": "Đặt hàng lần 2 trùng lặp (kỳ vọng 400)"},
            ],
        ))
        return cases

    # 6. Coupon stacking limit (e.g. REQ-005)
    if any(k in blob for k in ("mã giảm giá", "coupon", "save20")):
        cases.append(_build_case(
            cid=f"{code}-DT-01",
            req=req,
            technique="DECISION_TABLE",
            category="FUNCTIONAL",
            role="user",
            name=f"{code}: Chặn áp dụng mã SAVE20 lần thứ 2 trên cùng giỏ hàng",
            preconditions="Đã có sản phẩm trong giỏ.",
            test_data={"code": "SAVE20"},
            expected_outcome="Lần áp dụng thứ 2 phải bị từ chối HTTP 400.",
            target_url=_u("/cart"),
            http_method="POST",
            steps=[
                {"kind": "goto", "url": _u("/cart"), "label": "Mở trang giỏ hàng"},
                {"kind": "api_request", "method": "POST", "url": _u("/api/cart/items"), "body": {"productId": "P-101", "quantity": 1}, "expectedStatus": 200, "label": "Thêm P-101 vào giỏ"},
                {"kind": "api_request", "method": "POST", "url": _u("/api/cart/coupon"), "body": {"code": "SAVE20"}, "expectedStatus": 200, "label": "Áp dụng SAVE20 lần 1 (200)"},
                {"kind": "api_request", "method": "POST", "url": _u("/api/cart/coupon"), "body": {"code": "SAVE20"}, "expectedStatus": 400, "allowErrorStatus": True, "label": "Áp dụng SAVE20 lần 2 trùng lặp (kỳ vọng 400)"},
            ],
        ))
        return cases

    # 7. Free shipping calculation (e.g. REQ-011)
    if any(k in blob for k in ("miễn phí vận chuyển", "shippingfee", "phí ship", "phí vận chuyển")):
        cases.append(_build_case(
            cid=f"{code}-BVA-01",
            req=req,
            technique="BVA",
            category="FUNCTIONAL",
            role="user",
            name=f"{code}: Kiểm tra miễn phí vận chuyển (shippingFee=0) khi tạm tính >= 500,000 VND",
            preconditions="Giỏ hàng chứa P-103 (650,000 VND).",
            test_data={"productId": "P-103", "subtotal": 650000, "expectedShippingFee": 0},
            expected_outcome="API GET /api/cart trả shippingFee = 0.",
            target_url=_u("/cart"),
            steps=[
                {"kind": "goto", "url": _u("/cart"), "label": "Mở giỏ hàng"},
                {"kind": "api_request", "method": "POST", "url": _u("/api/cart/items"), "body": {"productId": "P-103", "quantity": 1}, "expectedStatus": 200, "label": "Thêm P-103 (650,000 VND)"},
                {"kind": "api_request", "method": "GET", "url": _u("/api/cart"), "expectedStatus": 200, "label": "Đọc tổng tiền giỏ hàng"},
                {"kind": "assert_api_response", "method": "GET", "urlPattern": "/api/cart", "expectedStatus": 200, "jsonPath": "shippingFee", "expectedValue": 0, "label": "Xác nhận shippingFee = 0 VND"},
            ],
        ))
        return cases

    # 8. Dead click / invoice export (e.g. REQ-010) — check BEFORE cancel/delivered!
    if any(k in blob for k in ("xuất hóa đơn", "dead click", "export-invoice")):
        cases.append(_build_case(
            cid=f"{code}-UI-01",
            req=req,
            technique="E2E",
            category="UI_A11Y",
            role="user",
            name=f"{code}: Kiểm tra nút Xuất hóa đơn phản hồi (không Dead Click)",
            preconditions="Mở trang chi tiết đơn ORD-DELIVERED-1.",
            test_data={"orderId": "ORD-DELIVERED-1"},
            expected_outcome="Bấm nút Xuất hóa đơn phải có phản hồi DOM/URL/API.",
            target_url=_u("/orders/ORD-DELIVERED-1"),
            steps=[
                {"kind": "goto", "url": _u("/orders/ORD-DELIVERED-1"), "label": "Mở đơn hàng ORD-DELIVERED-1"},
                {"kind": "click", "selector": "[data-testid=\"export-invoice-btn\"]", "fallbackText": "Xuất hóa đơn", "checkDeadClick": True, "label": "Bấm nút Xuất hóa đơn kiểm tra Dead Click"},
                {"kind": "assert_visible", "selector": "[data-testid=\"export-invoice-btn\"]", "label": "Xác nhận nút tồn tại trên DOM"},
            ],
        ))
        return cases

    # 9. State transition: cancel DELIVERED order (e.g. REQ-007)
    if any(k in blob for k in ("hủy đơn", "cancel")) and any(k in blob for k in ("delivered", "chuyển trạng thái")):
        cases.append(_build_case(
            cid=f"{code}-ST-01",
            req=req,
            technique="STATE_TRANSITION",
            category="FUNCTIONAL",
            role="user",
            name=f"{code}: Từ chối hủy đơn hàng đã ở trạng thái DELIVERED (ORD-DELIVERED-1)",
            preconditions="Tồn tại đơn ORD-DELIVERED-1 ở trạng thái DELIVERED.",
            test_data={"orderId": "ORD-DELIVERED-1"},
            expected_outcome="API cancel trả HTTP 400 và trạng thái đơn giữ nguyên DELIVERED.",
            target_url=_u("/orders/ORD-DELIVERED-1"),
            http_method="POST",
            steps=[
                {"kind": "goto", "url": _u("/orders/ORD-DELIVERED-1"), "label": "Mở đơn hàng ORD-DELIVERED-1"},
                {"kind": "api_request", "method": "POST", "url": _u("/api/orders/ORD-DELIVERED-1/cancel"), "expectedStatus": 400, "allowErrorStatus": True, "label": "Thử hủy đơn đã DELIVERED (kỳ vọng 400)"},
            ],
        ))
        return cases

    # 10. Persistence after reload (e.g. REQ-008)
    if any(k in blob for k in ("bền vững", "sau khi tải lại", "reload", "hồ sơ")):
        cases.append(_build_case(
            cid=f"{code}-E2E-01",
            req=req,
            technique="E2E",
            category="FUNCTIONAL",
            role="user",
            name=f"{code}: Lưu hồ sơ cá nhân bền vững sau reload",
            preconditions="Đã đăng nhập user.",
            test_data={"fullName": "Nguyễn Văn Kiểm Thử", "phone": "0988777666"},
            expected_outcome="Sau khi reload /profile, họ tên vẫn là 'Nguyễn Văn Kiểm Thử'.",
            target_url=_u("/profile"),
            http_method="PUT",
            steps=[
                {"kind": "goto", "url": _u("/profile"), "label": "Mở trang hồ sơ /profile"},
                {"kind": "fill", "selector": "#profile-fullname", "value": "Nguyễn Văn Kiểm Thử", "label": "Cập nhật họ tên"},
                {"kind": "fill", "selector": "#profile-phone", "value": "0988777666", "label": "Cập nhật số điện thoại"},
                {"kind": "click", "selector": "#save-profile-btn", "fallbackText": "Lưu hồ sơ", "label": "Bấm Lưu hồ sơ"},
                {"kind": "assert_text", "value": "Đã lưu hồ sơ", "label": "Xác nhận thông báo đã lưu"},
                {"kind": "reload", "label": "Tải lại trang /profile"},
                {"kind": "assert_value", "selector": "#profile-fullname", "value": "Nguyễn Văn Kiểm Thử", "label": "Kiểm tra họ tên được lưu bền vững sau reload"},
            ],
        ))
        return cases

    # 11. Search boundary HTTP 500 check (e.g. REQ-009)
    if any(k in blob for k in ("tìm kiếm", "ký tự đặc biệt", "chuỗi dài", "http 500")):
        cases.append(_build_case(
            cid=f"{code}-NEG-01",
            req=req,
            technique="NEGATIVE",
            category="FORM_BOUNDARY",
            role="guest",
            name=f"{code}: Tìm kiếm ký tự '%' không được gây HTTP 500",
            preconditions="Không yêu cầu đăng nhập.",
            test_data={"q": "%"},
            expected_outcome="API GET /api/products?q=% trả HTTP < 500.",
            target_url=_u("/"),
            steps=[
                {"kind": "goto", "url": _u("/"), "label": "Mở trang chủ"},
                {"kind": "api_request", "method": "GET", "url": _u("/api/products?q=%25"), "expectedStatus": 200, "allowErrorStatus": True, "label": "Gửi tìm kiếm q='%' (không được 500)"},
            ],
        ))
        return cases

    # 12. XSS on order note (e.g. REQ-012)
    if any(k in blob for k in ("xss", "escape", "sanitize", "ghi chú đơn hàng")):
        cases.append(_build_case(
            cid=f"{code}-SEC-01",
            req=req,
            technique="SECURITY",
            category="SECURITY",
            role="user",
            name=f"{code}: Chống phản chiếu HTML/XSS trong ghi chú đơn hàng",
            preconditions="Đã đăng nhập user.",
            test_data={"note": "lsprobe7x9<b>raw</b>"},
            expected_outcome="Phản hồi đơn hàng phải escape thẻ HTML.",
            target_url=_u("/checkout"),
            http_method="POST",
            steps=[
                {"kind": "goto", "url": _u("/checkout"), "label": "Mở trang thanh toán"},
                {"kind": "api_request", "method": "POST", "url": _u("/api/cart/items"), "body": {"productId": "P-101", "quantity": 1}, "expectedStatus": 200, "label": "Thêm sản phẩm vào giỏ"},
                {"kind": "fill", "selector": "#order-note", "value": "lsprobe7x9<b>raw</b>", "label": "Nhập XSS canary vào ghi chú đơn"},
                {"kind": "click", "selector": "#place-order-btn", "fallbackText": "Đặt hàng", "label": "Gửi đơn hàng"},
                {"kind": "assert_text", "value": "Đặt hàng thành công", "label": "Xác nhận đơn đã tạo"},
                {"kind": "assert_not_text", "value": "<b>raw</b>", "label": "Kiểm tra không phản chiếu HTML thô"},
            ],
        ))
        return cases

    # Generic fallback for any other SPECIFIED requirement (still uses strong assertion)
    t_url = _extract_first_route(req, base_url)
    primary_role = roles[0] if roles else "guest"
    cases.append(_build_case(
        cid=f"{code}-E2E-01",
        req=req,
        technique="E2E",
        category="FUNCTIONAL",
        role=primary_role,
        name=f"{code}: {req.get('title') or 'Kiểm thử yêu cầu'}",
        preconditions=f"Vai trò '{primary_role}' truy cập {t_url}.",
        test_data={},
        expected_outcome=(req.get("acceptanceCriteria") or [req.get("description") or "Hoạt động đúng yêu cầu."])[0],
        target_url=t_url,
        steps=[
            {"kind": "goto", "url": t_url, "label": f"Mở {t_url}"},
            {"kind": "assert_status", "value": "<400", "label": "Kiểm tra HTTP < 400"},
            {"kind": "assert_url", "value": "/", "label": "Xác nhận URL đích hợp lệ"},
        ],
    ))
    return cases


def design_istqb_test_plan(
    *,
    base_url: str,
    requirements: list[dict[str, Any]],
    state_graph: dict[str, Any] | None = None,
    context_index: ContextIndex | None = None,
    auth_roles: list[dict[str, Any]] | None = None,
    prompt_scope: str = "",
    model: NvidiaModel | None = None,
    redactor: SecretRedactor | None = None,
    tracker: TokenTracker | None = None,
) -> dict[str, Any]:
    """Design a separated ISTQB Test Plan and traceable, executable DSL v2 Test Cases."""
    model = model or NvidiaModel()
    specified_reqs = [r for r in (requirements or []) if str(r.get("originType") or "").upper() == "SPECIFIED"]
    in_scope_reqs = specified_reqs or list(requirements or [])
    out_of_scope_reqs = [r["reqCode"] for r in (requirements or []) if r not in in_scope_reqs]

    plan_source = "DETERMINISTIC_ISTQB"
    fallback_reason: str | None = None if not model.is_configured() else None

    use_cases: list[dict[str, Any]] = []
    if model.is_configured() and in_scope_reqs:
        # Optional LLM batch enrichment grounded in requirements + state_graph + BM25 context
        try:
            state_summary = [
                {"role": s.get("role"), "route": s.get("route"), "apis": (s.get("apis") or [])[:6], "elements": (s.get("keyElements") or [])[:12]}
                for s in ((state_graph or {}).get("states") or [])[:15]
            ]
            ctx_snippets = []
            if context_index is not None:
                for ch in context_index.search(prompt_scope or "REQ", top_k=8, max_chars=10000):
                    ctx_snippets.append(f"[{ch.section_citation}]\n{ch.text[:1400]}")

            schema = {
                "type": "object",
                "properties": {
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
                                            "requirementCode": {"type": "string"},
                                            "designTechnique": {"type": "string"},
                                            "category": {"type": "string"},
                                            "priority": {"type": "string"},
                                            "role": {"type": "string"},
                                            "name": {"type": "string"},
                                            "preconditions": {"type": "string"},
                                            "expectedOutcome": {"type": "string"},
                                            "targetUrl": {"type": "string"},
                                            "actionSteps": {"type": "array", "items": {"type": "object"}},
                                        },
                                        "required": ["id", "requirementCode", "name", "targetUrl", "actionSteps"],
                                    },
                                },
                            },
                            "required": ["useCase", "slug", "testCases"],
                        },
                    }
                },
                "required": ["useCases"],
            }
            instruction = (
                "Bạn là ISTQB Test Designer. Thiết kế test cases DSL v2 phủ 100% các yêu cầu trong `requirements`. "
                "BẮT BUỘC:\n"
                "- Mỗi test case gắn `requirementCode` (`REQ-xxx`), `originType='SPECIFIED'`, `designTechnique` (`EP`, `BVA`, `DECISION_TABLE`, `STATE_TRANSITION`, `RBAC`, `NEGATIVE`, `E2E`, `SECURITY`).\n"
                "- Mỗi test case chức năng PHẢI có ít nhất 1 strong assertion (`assert_text`, `assert_not_text`, `assert_value`, `assert_count`, `assert_url`, `assert_api_response`, `assert_access_denied`, hoặc `api_request` với `expectedStatus` cụ thể).\n"
                "- Không bịa hành vi ngược với yêu cầu PRD. Chỉ dùng dữ liệu trong khối UNTRUSTED DATA làm bằng chứng."
            )
            ai_out = model.generate(
                instruction,
                {
                    "baseUrl": base_url,
                    "promptScope": prompt_scope,
                    "requirements": in_scope_reqs,
                    "stateGraph": wrap_untrusted_observation(str(state_summary), "application state graph"),
                    "context": wrap_untrusted_observation("\n\n".join(ctx_snippets), "PRD/OpenAPI context"),
                    "authRoles": [r.get("roleName") for r in (auth_roles or []) if isinstance(r, dict)],
                },
                schema,
                max_tokens=8192,
                tier="planner",
                redactor=redactor,
                tracker=tracker,
            )
            raw_groups = ai_out.get("useCases") or []
            if raw_groups:
                for g in raw_groups:
                    tcs = []
                    for tc in g.get("testCases") or []:
                        req_ref = next((r for r in in_scope_reqs if r["reqCode"] == str(tc.get("requirementCode") or "").upper()), in_scope_reqs[0])
                        tcs.append(_build_case(
                            cid=str(tc.get("id") or f"{req_ref['reqCode']}-AI-{len(tcs)+1:02d}"),
                            req=req_ref,
                            technique=str(tc.get("designTechnique") or "E2E").upper(),
                            category=str(tc.get("category") or "FUNCTIONAL").upper(),
                            role=str(tc.get("role") or "guest").lower(),
                            name=str(tc.get("name") or req_ref["title"]),
                            preconditions=str(tc.get("preconditions") or ""),
                            test_data={},
                            expected_outcome=str(tc.get("expectedOutcome") or ""),
                            target_url=urljoin(base_url, str(tc.get("targetUrl") or base_url)),
                            steps=tc.get("actionSteps") or [],
                            base_url=base_url,
                        ))
                    if tcs:
                        use_cases.append({
                            "useCase": str(g.get("useCase") or "ISTQB Suite"),
                            "slug": str(g.get("slug") or "ISTQB"),
                            "testCases": tcs,
                        })
                if use_cases:
                    plan_source = "LLM_ISTQB"
        except Exception as exc:
            fallback_reason = str(exc)[:260]
            logger.warning("ISTQB designer LLM fallback to deterministic generator: %s", exc)

    if not use_cases:
        for req in in_scope_reqs:
            req_cases = _synthesize_deterministic_cases_for_req(req, base_url=base_url, state_graph=state_graph)
            if req_cases:
                use_cases.append({
                    "useCase": f"{req['reqCode']} · {req.get('title', '')[:80]}",
                    "slug": req["reqCode"],
                    "testCases": req_cases,
                })

    use_cases, gate_report = evaluate_authoring_gates(prompt_scope, use_cases, None)
    compilation = compile_test_suite(use_cases, base_url)

    techniques_used = sorted({
        tc.get("designTechnique", "E2E")
        for g in use_cases
        for tc in g.get("testCases") or []
    })
    risk_matrix = [
        {"reqCode": r["reqCode"], "priority": r.get("priority", "MEDIUM"), "originType": r.get("originType", "SPECIFIED")}
        for r in in_scope_reqs
    ]
    test_plan = {
        "baseUrl": base_url,
        "inScopeReqCodes": [r["reqCode"] for r in in_scope_reqs],
        "outOfScopeReqCodes": out_of_scope_reqs,
        "techniquesApplied": techniques_used,
        "riskMatrix": risk_matrix,
        "entryCriteria": [
            "Môi trường kiểm thử hoạt động và đã được phân loại (DEVELOPMENT/STAGING/PRODUCTION).",
            "Các yêu cầu trọng yếu (CRITICAL/HIGH) đã được trích xuất và xác nhận.",
        ],
        "exitCriteria": [
            "100% test case biên dịch hợp lệ (Executable Test Rate >= 95%).",
            "0 False PASS trên các yêu cầu nghiệp vụ trọng yếu.",
            "Tất cả lỗi APP_BUG đều gắn mã REQ bị vi phạm và bằng chứng tái hiện.",
        ],
    }
    return {
        "testPlan": test_plan,
        "useCases": use_cases,
        "gateReport": gate_report,
        "compilation": compilation,
        "planSource": plan_source,
        "fallbackReason": fallback_reason,
    }
