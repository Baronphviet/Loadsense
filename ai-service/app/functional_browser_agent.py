"""Run read-only browser checks from an explicitly applied project plan."""
from datetime import datetime, timezone
from itertools import islice
from urllib.parse import urljoin, urlsplit

from .playwright_bridge import run_playwright


FUNCTIONAL_CATEGORIES = {"FUNCTIONAL", "NAVIGATION", "SMOKE", "UI_A11Y"}
ASSERTIONS = {
    "assert_status": ("value",),
    "assert_text": ("value",),
    "assert_url": ("value",),
    "assert_visible": ("selector", "testId", "fallbackText"),
    "assert_no_http_5xx": (),
}


def _origin(url):
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"} or not parts.hostname or parts.username is not None:
        return None
    port = parts.port if parts.port is not None else (443 if parts.scheme == "https" else 80)
    return parts.scheme, parts.hostname, port


def _navigation_url(url, base):
    try:
        resolved = urljoin(base, url)
        if _origin(resolved) == _origin(base) and not (urlsplit(resolved).query or urlsplit(resolved).fragment):
            return resolved
    except (ValueError, TypeError):
        pass
    return None


def _functional_steps(case, target_url):
    if (str(case.get("category") or "FUNCTIONAL").upper() not in FUNCTIONAL_CATEGORIES
            or str(case.get("role") or "guest").lower() != "guest"
            or str(case.get("httpMethod") or "GET").upper() != "GET"
            or case.get("canaryToken")):
        return None

    url = _navigation_url(case.get("targetUrl") or target_url, target_url)
    if not url:
        return None
    steps = []
    for raw in case.get("actionSteps") or []:
        if not isinstance(raw, dict):
            return None
        kind = raw.get("kind")
        if kind == "goto":
            destination = _navigation_url(raw.get("url") or url, target_url)
            if not destination:
                return None
            step = {"kind": "goto", "url": destination}
        elif isinstance(kind, str) and kind in ASSERTIONS:
            fields = {key: str(raw[key]) for key in ASSERTIONS[kind] if raw.get(key)}
            if ASSERTIONS[kind] and not fields:
                return None
            step = {"kind": kind, **fields}
        else:
            return None
        steps.append({**step, "label": raw.get("label") or kind})
    if not steps or steps[0]["kind"] != "goto":
        steps.insert(0, {"kind": "goto", "url": url, "label": "Mở trang"})
    return steps


def stream_functional_browser_run(
    *, target_url, allowed_hosts, planned_cases, prompt_scope="", max_cases=24, concurrency=3, cancellation=None,
):
    try:
        origin = _origin(target_url)
    except ValueError:
        origin = None
    if not origin or origin[1] not in {host.lower() for host in allowed_hosts}:
        yield {"type": "RUN_ERROR", "error": "Đích kiểm thử chức năng chưa được cấp quyền."}
        return

    groups, cases, batch = [], {}, []
    selected = (
        (group, case) for group in planned_cases
        for case in (group.get("testCases") or [])
        if isinstance(case, dict) and case.get("selected") is not False
    )
    groups_by_slug = {}
    for index, (group, case) in enumerate(islice(selected, max_cases), start=1):
        slug = group.get("slug") or f"UC-{index:02d}"
        if slug not in groups_by_slug:
            view = {"useCase": group.get("useCase") or slug, "slug": slug, "testCases": []}
            groups_by_slug[slug] = view
            groups.append(view)
        case_id = str(case.get("id") or f"TC-{index:03d}")
        if case_id in cases:
            yield {"type": "RUN_ERROR", "error": "Kế hoạch có mã test case trùng lặp."}
            return
        steps = _functional_steps(case, target_url)
        item = {
            "id": case_id, "priority": case.get("priority", "Medium"),
            "name": case.get("name") or case_id, "description": case.get("description", ""),
            "targetUrl": case.get("targetUrl") or target_url, "httpMethod": case.get("httpMethod", "GET"),
            "steps": [step["label"] for step in steps or []],
            "status": "PLANNED" if steps else "SKIPPED",
            "failureSummary": None if steps else "Phiên chức năng chỉ hỗ trợ điều hướng và xác nhận đọc trên cùng origin, với vai trò khách.",
        }
        cases[case_id] = item
        groups_by_slug[slug]["testCases"].append(item)
        if steps:
            batch.append({"id": case_id, "steps": steps})

    scope = {
        "mode": "FUNCTIONAL", "promptScope": prompt_scope, "strictBoundary": True,
        "requestedUseCases": [{"ucId": group["slug"], "title": group["useCase"]} for group in groups],
    }
    yield {"type": "PLAN_CREATED", "useCases": groups, "scopeSummary": scope}

    endpoints = {}
    pending = {case["id"] for case in batch}
    if batch:
        finished = False
        for event in run_playwright({
            "action": "run_batch", "cases": batch, "allowedHosts": [origin[1]], "concurrency": concurrency,
        }, cancellation=cancellation):
            case_id = event.get("caseId")
            kind = event.get("event")
            if kind == "batch_done":
                finished = event.get("ok") is True
            elif case_id in pending:
                if kind == "case_started":
                    yield {"type": "CASE_STARTED", "caseId": case_id, "name": cases[case_id]["name"]}
                elif kind == "step":
                    step = event["step"]
                    yield {"type": "STEP_EXECUTED", "caseId": case_id, "step": step,
                           "currentUrl": step.get("currentUrl"), "screenshot": step.get("screenshot"),
                           "highlightBox": step.get("highlightBox")}
                elif kind == "case_done":
                    result = event.get("result") or {}
                    logs = result.get("stepLogs") or []
                    failure = next((step for step in logs if step.get("status") != "PASSED"), None)
                    passed = result.get("ok") is True and bool(logs) and failure is None
                    final_url = result.get("finalUrl") and _navigation_url(result["finalUrl"], target_url)
                    http_status = result.get("status") or 0
                    latency = result.get("latencyMs") or 0
                    dom = result.get("dom") or {}
                    item = cases[case_id]
                    item.update({
                        "status": "PASSED" if passed else "FAILED",
                        "latencyMs": latency, "lastRunAt": datetime.now(timezone.utc).isoformat(),
                        "failureSummary": None if passed else (failure or {}).get("detail", "Không nhận được kết quả từ trình duyệt."),
                        "runLog": [{key: step.get(key) for key in ("stepNumber", "action", "status", "durationMs", "detail")} for step in logs],
                        "preview": {"finalUrl": result.get("finalUrl"), "httpStatus": http_status,
                                    "latencyMs": latency, "pageTitle": dom.get("title", ""),
                                    "screenshotDataUrl": result.get("screenshot", "")},
                    })
                    if passed and final_url and 200 <= http_status < 400:
                        endpoints[final_url] = {"url": final_url, "method": "GET", "baselineLatencyMs": latency}
                    pending.remove(case_id)
                    yield {"type": "CASE_FINISHED", "testCase": item}
        if not finished or pending:
            yield {"type": "RUN_ERROR", "error": "Trình duyệt kết thúc khi vẫn còn test case chưa có kết quả."}
            return

    yield {"type": "RUN_SUMMARY", "useCases": groups, "scopeSummary": scope,
           "findings": [], "capturedEndpoints": list(endpoints.values())}
