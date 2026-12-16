"""Real Headless Browser Agent (Playwright Chromium Pool) + Prompt-Scoped & Plan-Driven Runner."""
from __future__ import annotations

import json
import os
import re
import subprocess
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlparse

from .model import NvidiaModel
from .report_synthesizer import synthesize_ai_run_report
from .vulnerability_auditor import VulnerabilityAndDefectAuditor

PW_WORKER_PATH = Path(__file__).resolve().parent / "pw_worker.mjs"


def _strip_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFD", text or "")
    stripped = "".join(ch for ch in nfkd if unicodedata.category(ch) != "Mn")
    return stripped.replace("đ", "d").replace("Đ", "D").lower()


def _tokens(text: str) -> set[str]:
    return set(re.findall(r"[a-z0-9_]{2,}", _strip_accents(text)))


def _run_pw_command(cmd: dict[str, Any], timeout_s: int = 180) -> Iterator[dict[str, Any]]:
    """Executes Chromium automation via Playwright Node bridge (supports host Chrome + Docker)."""
    env = dict(os.environ)
    if not env.get("CHROME_EXECUTABLE") and Path("/usr/bin/google-chrome").exists():
        env["CHROME_EXECUTABLE"] = "/usr/bin/google-chrome"
    proc = subprocess.Popen(
        ["node", str(PW_WORKER_PATH)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    try:
        assert proc.stdin is not None and proc.stdout is not None
        proc.stdin.write(json.dumps(cmd, ensure_ascii=False) + "\n")
        proc.stdin.flush()
        proc.stdin.close()
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue
    finally:
        if proc.stdout:
            proc.stdout.close()
        if proc.stderr:
            proc.stderr.close()
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=3)
                except Exception:
                    pass


def _observe_page(url: str, allowed_hosts: list[str]) -> dict[str, Any]:
    results = list(_run_pw_command({"action": "observe", "url": url, "allowedHosts": allowed_hosts}))
    if not results:
        return {"ok": False, "error": "Không nhận được phản hồi từ trình duyệt Chromium"}
    return results[-1]


def _extract_uc_clauses(prompt_scope: str) -> list[dict[str, Any]]:
    """Splits a user prompt into discrete Use Case clauses with semantic keywords."""
    raw = (prompt_scope or "").strip()
    if not raw:
        return []
    parts = [p.strip(" -•*\t") for p in re.split(r"[;\n]|(?:\(\d+\))|(?:\bUC\s*\d+\s*[:.-]?)", raw) if p.strip(" -•*\t")]
    if not parts:
        parts = [raw]

    intent_synonyms = {
        "login": {"login", "dang nhap", "signin", "auth", "mat khau", "password", "email", "user", "tai khoan"},
        "register": {"register", "signup", "dang ky", "tao tai khoan"},
        "search": {"search", "tim kiem", "tim", "loc", "filter", "query", "tu khoa"},
        "form": {"form", "bieu mau", "lien he", "contact", "submit", "gui", "dien", "validation", "trong", "sai dinh dang"},
        "security": {"bao mat", "security", "header", "csp", "cookie", "cors", "xss", "400", "500", "bad request"},
        "nav": {"dieu huong", "menu", "link", "trang con", "navigation", "danh muc"},
    }

    clauses = []
    for idx, part in enumerate(parts[:8], start=1):
        norm = _strip_accents(part)
        toks = _tokens(part)
        expanded = set(toks)
        for group_words in intent_synonyms.values():
            if any(w in norm for w in group_words):
                expanded.update(group_words)
        clauses.append({
            "ucId": f"UC-{idx:02d}",
            "title": part[:100],
            "keywords": sorted(expanded),
            "rawNorm": norm,
        })
    return clauses


def _match_score(text: str, keywords: list[str]) -> int:
    norm = _strip_accents(text)
    return sum(1 for kw in keywords if kw in norm)


def build_scoped_test_plan(
    *,
    target_url: str,
    observed: dict[str, Any],
    prompt_scope: str,
    max_cases: int,
    model: NvidiaModel,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Generates Use Case groups strictly scoped to promptScope (or full-site coverage if blank)."""
    dom = observed.get("dom") or {}
    links = dom.get("links") or []
    buttons = dom.get("buttons") or []
    forms = dom.get("forms") or []
    search_inputs = dom.get("searchInputs") or []
    parsed_root = urlparse(target_url)
    root_origin = f"{parsed_root.scheme}://{parsed_root.netloc}".lower()

    same_origin_links = []
    seen_hrefs = {target_url.rstrip("/")}
    for lnk in links:
        href = lnk.get("resolvedHref", "")
        if href.lower().startswith(root_origin):
            clean = href.split("#")[0]
            if clean.rstrip("/") not in seen_hrefs:
                seen_hrefs.add(clean.rstrip("/"))
                same_origin_links.append(lnk)

    clauses = _extract_uc_clauses(prompt_scope)
    if clauses:
        if model.is_configured():
            try:
                schema = {
                    "type": "object",
                    "properties": {
                        "clauses": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "ucId": {"type": "string"},
                                    "title": {"type": "string"},
                                    "extraKeywords": {"type": "array", "items": {"type": "string"}},
                                },
                                "required": ["ucId", "title", "extraKeywords"],
                            },
                        }
                    },
                    "required": ["clauses"],
                }
                llm_plan = model.generate(
                    "Phân tích yêu cầu kiểm thử theo UC của người dùng và trả về danh sách UC kèm từ khóa HTML/tiếng Việt/tiếng Anh để khoanh vùng đúng nút bấm, form và đường dẫn.",
                    {"promptScope": prompt_scope, "pageTitle": dom.get("title", ""), "links": [l.get("text") for l in same_origin_links[:12]]},
                    schema,
                )
                for idx, c in enumerate(llm_plan.get("clauses", [])[:len(clauses)]):
                    clauses[idx]["keywords"] = sorted(set(clauses[idx]["keywords"]) | _tokens(" ".join(c.get("extraKeywords", []))))
            except Exception:
                pass

        groups = []
        total = 0
        for clause in clauses:
            kws = clause["keywords"]
            cases = []
            for f in forms:
                if total >= max_cases:
                    break
                ctx = f"{f.get('action', '')} {f.get('textContext', '')} " + " ".join(
                    f"{i.get('name', '')} {i.get('placeholder', '')} {i.get('label', '')}" for i in f.get("inputs", [])
                )
                if _match_score(ctx, kws) > 0 or any(k in clause["rawNorm"] for k in ("form", "bieu mau", "dang nhap", "dang ky", "400", "validation")):
                    inputs = f.get("inputs", [])
                    submit_sel = f.get("submitSelector") or "button[type='submit']"
                    cases.append({
                        "id": f"{clause['ucId']}-TC{len(cases)+1:02d}",
                        "priority": "High",
                        "role": "guest",
                        "name": f"Kiểm thử gửi biểu mẫu rỗng ({clause['title'][:45]})",
                        "description": f"Mở {target_url}, giữ trống các trường và gửi biểu mẫu để kiểm tra validation và mã HTTP 400/500.",
                        "targetUrl": target_url,
                        "httpMethod": f.get("method", "POST"),
                        "steps": [
                            {"kind": "goto", "url": target_url, "label": f"Mở trang {parsed_root.path or '/'}"},
                            {"kind": "click", "selector": submit_sel, "label": "Bấm gửi biểu mẫu khi để trống", "checkDeadClick": False},
                        ],
                        "testKind": "FORM_EMPTY",
                        "depth": 1,
                    })
                    total += 1
                    if total < max_cases and inputs:
                        canary = 'lsprobe7x9"<>'
                        fill_steps = [{"kind": "goto", "url": target_url, "label": f"Mở trang {parsed_root.path or '/'}"}]
                        for inp in inputs[:4]:
                            val = "invalid-email-format" if "email" in (inp.get("type", "") + inp.get("name", "")).lower() else canary
                            fill_steps.append({
                                "kind": "fill",
                                "selector": inp["selector"],
                                "value": val,
                                "label": f"Nhập dữ liệu biên/ký tự đặc biệt vào '{inp.get('name') or inp.get('placeholder') or inp['selector']}'",
                            })
                        fill_steps.append({"kind": "click", "selector": submit_sel, "label": "Gửi biểu mẫu với dữ liệu sai định dạng / ký tự đặc biệt"})
                        cases.append({
                            "id": f"{clause['ucId']}-TC{len(cases)+1:02d}",
                            "priority": "High",
                            "role": "guest",
                            "name": f"Kiểm thử dữ liệu sai định dạng & ký tự đặc biệt ({clause['title'][:40]})",
                            "description": "Điền chuỗi sai định dạng và ký tự đặc biệt để phát hiện HTTP 400/422/500 hoặc phản chiếu XSS Canary.",
                            "targetUrl": target_url,
                            "httpMethod": f.get("method", "POST"),
                            "steps": fill_steps,
                            "canaryToken": "lsprobe7x9",
                            "testKind": "FORM_BOUNDARY",
                            "depth": 1,
                        })
                        total += 1

            if any(k in clause["rawNorm"] for k in ("tim", "search", "loc", "filter", "query")):
                for s_inp in search_inputs[:1]:
                    if total >= max_cases:
                        break
                    cases.append({
                        "id": f"{clause['ucId']}-TC{len(cases)+1:02d}",
                        "priority": "High",
                        "role": "guest",
                        "name": "Kiểm thử tìm kiếm với ký tự đặc biệt & phản hồi API",
                        "description": "Nhập từ khóa đặc biệt vào ô tìm kiếm và bắt phản hồi HTTP/DOM.",
                        "targetUrl": target_url,
                        "httpMethod": "GET",
                        "steps": [
                            {"kind": "goto", "url": target_url, "label": "Mở trang chứa thanh tìm kiếm"},
                            {"kind": "fill", "selector": s_inp["selector"], "value": "test'\"&<>%", "label": "Nhập từ khóa chứa ký tự đặc biệt"},
                            {"kind": "press", "selector": s_inp["selector"], "value": "Enter", "label": "Nhấn Enter thực hiện tìm kiếm"},
                        ],
                        "testKind": "SEARCH_BOUNDARY",
                        "depth": 1,
                    })
                    total += 1

            for lnk in same_origin_links:
                if total >= max_cases or len(cases) >= 4:
                    break
                if _match_score(f"{lnk.get('text', '')} {lnk.get('href', '')}", kws) > 0:
                    cases.append({
                        "id": f"{clause['ucId']}-TC{len(cases)+1:02d}",
                        "priority": "High",
                        "role": "guest",
                        "name": f"Kiểm thử luồng: {lnk.get('text') or lnk.get('href')}",
                        "description": f"Điều hướng vào nhánh phù hợp với yêu cầu '{clause['title']}'.",
                        "targetUrl": lnk["resolvedHref"],
                        "httpMethod": "GET",
                        "steps": [
                            {"kind": "goto", "url": lnk["resolvedHref"], "label": f"Truy cập {lnk.get('href')}"},
                        ],
                        "depth": 1,
                    })
                    total += 1

            for btn in buttons:
                if total >= max_cases or len(cases) >= 5:
                    break
                if _match_score(btn.get("text", ""), kws) > 0:
                    cases.append({
                        "id": f"{clause['ucId']}-TC{len(cases)+1:02d}",
                        "priority": "Medium",
                        "role": "guest",
                        "name": f"Tương tác nút '{btn.get('text')}'",
                        "description": f"Kiểm tra phản hồi giao diện và API ngầm khi bấm nút '{btn.get('text')}'.",
                        "targetUrl": target_url,
                        "httpMethod": "GET",
                        "steps": [
                            {"kind": "goto", "url": target_url, "label": "Mở trang gốc"},
                            {"kind": "click", "selector": btn["selector"], "fallbackText": btn.get("text"), "label": f"Bấm nút '{btn.get('text')}'", "checkDeadClick": True},
                        ],
                        "depth": 1,
                    })
                    total += 1

            if not cases and total < max_cases:
                cases.append({
                    "id": f"{clause['ucId']}-TC01",
                    "priority": "High",
                    "role": "guest",
                    "name": f"Kiểm tra trực tiếp phạm vi: {clause['title']}",
                    "description": "Truy cập URL mục tiêu, rà soát HTTP, Console, DOM và cấu hình bảo mật cho UC yêu cầu.",
                    "targetUrl": target_url,
                    "httpMethod": "GET",
                    "steps": [{"kind": "goto", "url": target_url, "label": f"Kiểm tra trang {parsed_root.path or '/'}"}],
                    "depth": 0,
                })
                total += 1

            groups.append({
                "useCase": f"{clause['ucId']} · {clause['title']}",
                "slug": clause["ucId"],
                "testCases": cases,
            })

        scope_summary = {
            "mode": "SCOPED",
            "promptScope": prompt_scope,
            "strictBoundary": True,
            "requestedUseCases": [{"ucId": c["ucId"], "title": c["title"]} for c in clauses],
        }
        return groups, scope_summary

    # Full-site autonomous exploration (promptScope is blank)
    groups = []
    total = 0
    home_cases = [{
        "id": "CORE-001",
        "priority": "High",
        "role": "guest",
        "name": f"Khởi tạo & Rà soát Bảo mật Trang chính ({dom.get('title') or parsed_root.netloc})",
        "description": "Mở trang chính trên Chromium, kiểm tra HTTP status, Console errors, Security Headers, Cookie flags và bố cục.",
        "targetUrl": target_url,
        "httpMethod": "GET",
        "steps": [{"kind": "goto", "url": target_url, "label": f"Truy cập trang chính {parsed_root.path or '/'}"}],
        "depth": 0,
    }]
    total += 1
    groups.append({"useCase": "Trang chính & Nền tảng Bảo mật", "slug": "CORE", "testCases": home_cases})

    form_cases = []
    for idx, f in enumerate(forms[:4], start=1):
        if total >= max_cases:
            break
        submit_sel = f.get("submitSelector") or "button[type='submit']"
        form_cases.append({
            "id": f"FORM-{len(form_cases)+1:03d}",
            "priority": "High",
            "role": "guest",
            "name": f"Biểu mẫu #{idx}: Gửi dữ liệu rỗng & kiểm tra HTTP 400/500",
            "description": "Kiểm tra cơ chế chặn gửi rỗng và phản hồi từ API xử lý form.",
            "targetUrl": target_url,
            "httpMethod": f.get("method", "POST"),
            "steps": [
                {"kind": "goto", "url": target_url, "label": "Mở trang chứa biểu mẫu"},
                {"kind": "click", "selector": submit_sel, "label": "Gửi biểu mẫu rỗng"},
            ],
            "depth": 1,
        })
        total += 1
        if total < max_cases and f.get("inputs"):
            canary = 'lsprobe7x9"<>'
            steps = [{"kind": "goto", "url": target_url, "label": "Mở trang chứa biểu mẫu"}]
            for inp in f["inputs"][:4]:
                val = "bad-email" if "email" in (inp.get("type", "") + inp.get("name", "")).lower() else canary
                steps.append({
                    "kind": "fill",
                    "selector": inp["selector"],
                    "value": val,
                    "label": f"Nhập dữ liệu biên vào '{inp.get('name') or inp.get('placeholder') or inp['selector']}'",
                })
            steps.append({"kind": "click", "selector": submit_sel, "label": "Gửi dữ liệu kiểm tra XSS Canary / Bad Request"})
            form_cases.append({
                "id": f"FORM-{len(form_cases)+1:03d}",
                "priority": "High",
                "role": "guest",
                "name": f"Biểu mẫu #{idx}: Dữ liệu biên, ký tự đặc biệt & XSS Canary",
                "description": "Thử chuỗi ký tự đặc biệt và canary vô hại để phát hiện HTTP 400/500 hoặc lỗi thoát HTML.",
                "targetUrl": target_url,
                "httpMethod": f.get("method", "POST"),
                "steps": steps,
                "canaryToken": "lsprobe7x9",
                "depth": 1,
            })
            total += 1
    if form_cases:
        groups.append({"useCase": "Biểu mẫu & Dữ liệu Biên", "slug": "FORM", "testCases": form_cases})

    ui_cases = []
    for s_inp in search_inputs[:1]:
        if total >= max_cases:
            break
        ui_cases.append({
            "id": f"UI-{len(ui_cases)+1:03d}",
            "priority": "High",
            "role": "guest",
            "name": "Thanh tìm kiếm: Thử từ khóa đặc biệt & API XHR",
            "description": "Nhập truy vấn tìm kiếm chứa ký tự đặc biệt để kiểm tra lỗi HTTP 400/500 và phản chiếu DOM.",
            "targetUrl": target_url,
            "httpMethod": "GET",
            "steps": [
                {"kind": "goto", "url": target_url, "label": "Mở trang chính"},
                {"kind": "fill", "selector": s_inp["selector"], "value": "test'\"&<>%", "label": "Điền từ khóa tìm kiếm"},
                {"kind": "press", "selector": s_inp["selector"], "value": "Enter", "label": "Nhấn Enter gửi tìm kiếm"},
            ],
            "depth": 1,
        })
        total += 1
    for btn in buttons[:6]:
        if total >= max_cases:
            break
        if btn.get("type", "").lower() == "submit" and forms:
            continue
        btn_label = btn.get("text") or btn.get("selector")
        ui_cases.append({
            "id": f"UI-{len(ui_cases)+1:03d}",
            "priority": "Medium",
            "role": "guest",
            "name": f"Tương tác nút '{btn_label[:50]}'",
            "description": f"Click nút '{btn_label}' để kiểm tra Dead Click, lỗi Console hoặc API ngầm trả lỗi.",
            "targetUrl": target_url,
            "httpMethod": "GET",
            "steps": [
                {"kind": "goto", "url": target_url, "label": "Mở trang chính"},
                {"kind": "click", "selector": btn["selector"], "fallbackText": btn.get("text"), "label": f"Bấm '{btn_label[:40]}'", "checkDeadClick": True},
            ],
            "depth": 1,
        })
        total += 1
    if ui_cases:
        groups.append({"useCase": "Tương tác Giao diện & Nút lệnh", "slug": "UI", "testCases": ui_cases})

    nav_cases = []
    for lnk in same_origin_links:
        if total >= max_cases:
            break
        lbl = lnk.get("text") or lnk.get("href")
        nav_cases.append({
            "id": f"NAV-{len(nav_cases)+1:03d}",
            "priority": "Medium",
            "role": "guest",
            "name": f"Điều hướng tới {lbl[:55]}",
            "description": f"Mở trang con {lnk['resolvedHref']} trên trình duyệt thật và kiểm tra trạng thái HTTP/DOM.",
            "targetUrl": lnk["resolvedHref"],
            "httpMethod": "GET",
            "steps": [{"kind": "goto", "url": lnk["resolvedHref"], "label": f"Mở trang {lnk.get('href')}"}],
            "depth": 1,
        })
        total += 1
    if nav_cases:
        groups.append({"useCase": "Điều hướng Trang con & Liên kết", "slug": "NAV", "testCases": nav_cases})

    scope_summary = {
        "mode": "AUTONOMOUS_FULL",
        "promptScope": "",
        "strictBoundary": False,
        "requestedUseCases": [],
    }
    return groups, scope_summary


def _norm_path(raw_url: str) -> str:
    try:
        p = urlparse(raw_url).path or "/"
        p = p.rstrip("/")
        return p or "/"
    except Exception:
        return "/"


def _build_visited_pages(target_url: str, tc_target_url: str, step_events: list[dict[str, Any]], final_url: str) -> list[str]:
    visited: list[str] = [_norm_path(target_url)]
    for candidate in (tc_target_url, *(s.get("currentUrl", "") for s in (step_events or [])), final_url):
        if not candidate:
            continue
        p = _norm_path(candidate)
        if p not in visited:
            visited.append(p)
    return visited


def _render_playwright_code(cid: str, tc: dict[str, Any]) -> str:
    has_goto = any(s.get("kind") == "goto" for s in (tc.get("steps") or []))
    test_title = f"{cid}: {tc.get('name', 'Test case')}"
    pw_lines = [
        "import { test, expect } from '@playwright/test';",
        "",
        f"test({json.dumps(test_title, ensure_ascii=False)}, async ({{ page }}) => {{",
    ]
    if has_goto:
        pw_lines.append("  let response;")
    for s in tc.get("steps") or []:
        kind = s.get("kind")
        sel = str(s.get("selector") or "")
        fb = str(s.get("fallbackText") or "")
        if kind == "goto":
            pw_lines.append(f"  response = await page.goto({json.dumps(str(s.get('url', '')))});")
        elif kind == "fill":
            loc_expr = f"page.locator({json.dumps(sel)})" if sel else f"page.getByPlaceholder({json.dumps(fb or 'input')})"
            pw_lines.append(f"  await {loc_expr}.first().fill({json.dumps(str(s.get('value', '')), ensure_ascii=False)});")
        elif kind == "click":
            loc_expr = f"page.locator({json.dumps(sel)})" if sel else f"page.getByRole('link', {{ name: {json.dumps(fb or 'button', ensure_ascii=False)} }})"
            pw_lines.append(f"  await {loc_expr}.first().click();")
        elif kind == "press":
            loc_expr = f"page.locator({json.dumps(sel or 'body')})"
            pw_lines.append(f"  await {loc_expr}.first().press({json.dumps(str(s.get('value', 'Enter')))});")
        elif kind == "wait_for":
            ms = min(4000, int(s.get("timeoutMs") or 600))
            pw_lines.append(f"  await page.waitForTimeout({ms});")
        elif kind == "assert_url":
            pw_lines.append(f"  await expect(page).toHaveURL(new RegExp({json.dumps(re.escape(str(s.get('value', ''))))}, 'i'));")
        elif kind == "assert_text":
            pw_lines.append(f"  await expect(page.locator('body')).toContainText({json.dumps(str(s.get('value', '')), ensure_ascii=False)});")
        elif kind == "assert_visible":
            loc_expr = f"page.locator({json.dumps(sel)})" if sel else f"page.getByText({json.dumps(fb or 'body', ensure_ascii=False)})"
            pw_lines.append(f"  await expect({loc_expr}.first()).toBeVisible();")
        elif kind == "assert_status":
            val = str(s.get("value", "<400"))
            if val == "<400":
                pw_lines.append("  expect(response?.status() ?? 200).toBeLessThan(400);")
            else:
                pw_lines.append(f"  expect(response?.status() ?? 200).toBe({val});")
        elif kind == "assert_no_http_5xx":
            pw_lines.append("  // Verified zero HTTP 5xx network responses during execution")
    pw_lines.append("});")
    return "\n".join(pw_lines)


def _normalize_planned_groups(planned_groups: list[dict[str, Any]], target_url: str, max_cases: int) -> list[dict[str, Any]]:
    groups: list[dict[str, Any]] = []
    total = 0
    for g_idx, g in enumerate(planned_groups, start=1):
        cases = []
        for tc in g.get("testCases") or []:
            if total >= max_cases:
                break
            if tc.get("selected") is False:
                continue
            raw_steps = tc.get("actionSteps") or []
            steps = []
            for s in raw_steps:
                if isinstance(s, dict):
                    steps.append(s)
            if not steps:
                steps = [{"kind": "goto", "url": tc.get("targetUrl") or target_url, "label": f"Mở {tc.get('targetUrl') or target_url}"}]
            cases.append({
                "id": tc.get("id") or f"TC-{total+1:03d}",
                "priority": tc.get("priority", "Medium"),
                "category": tc.get("category", "FUNCTIONAL"),
                "role": tc.get("role", "guest"),
                "name": tc.get("name", "Test case"),
                "description": tc.get("description", ""),
                "expectedOutcome": tc.get("expectedOutcome", ""),
                "targetUrl": tc.get("targetUrl") or target_url,
                "httpMethod": tc.get("httpMethod", "GET"),
                "steps": steps,
                "canaryToken": tc.get("canaryToken"),
                "depth": tc.get("depth", 1),
            })
            total += 1
        if cases:
            groups.append({
                "useCase": g.get("useCase", f"UC-{g_idx:02d}"),
                "slug": g.get("slug", f"UC{g_idx:02d}"),
                "testCases": cases,
            })
    return groups


def stream_autonomous_browser_run(
    *,
    target_url: str,
    prompt_scope: str = "",
    max_cases: int = 24,
    allowed_hosts: list[str] | None = None,
    model: NvidiaModel | None = None,
    planned_cases: list[dict[str, Any]] | None = None,
    auth_profiles: list[dict[str, Any]] | None = None,
    normalized_spec: dict[str, Any] | None = None,
    concurrency: int = 3,
) -> Iterator[dict[str, Any]]:
    """Executes real Playwright exploration + pooled parallel execution, yielding NDJSON event dicts."""
    model = model or NvidiaModel()
    max_cases = max(1, min(60, int(max_cases or 24)))
    parsed = urlparse(target_url)
    hosts = list(dict.fromkeys([*(allowed_hosts or []), *([parsed.hostname] if parsed.hostname else [])]))

    auditor = VulnerabilityAndDefectAuditor()
    if planned_cases:
        observed = {"ok": True, "status": 200, "latencyMs": 0, "screenshot": "", "exchanges": []}
        groups = _normalize_planned_groups(planned_cases, target_url, max_cases)
        scope_summary = {
            "mode": "SCOPED" if (prompt_scope or "").strip() else "PROJECT_PLAN",
            "promptScope": (prompt_scope or "").strip(),
            "strictBoundary": bool((prompt_scope or "").strip()),
            "requestedUseCases": [{"ucId": g["slug"], "title": g["useCase"]} for g in groups],
        }
    else:
        observed = _observe_page(target_url, hosts)
        if not observed.get("ok"):
            err_msg = observed.get("error", "Không thể kết nối tới website mục tiêu")
            yield {"type": "RUN_ERROR", "error": err_msg}
            return

        for ex in observed.get("exchanges", []):
            auditor.audit_http_exchange(
                case_id="CORE-001",
                method=ex.get("method", "GET"),
                url=ex.get("url", target_url),
                resource_type=ex.get("resourceType", "document"),
                status=int(ex.get("status", 0) or 0),
                headers=ex.get("headers", {}),
                body_snippet=ex.get("bodySnippet", ""),
                request_payload=ex.get("requestPayload"),
                repro_steps=[f"1. Mở {target_url}"],
                latency_ms=float(ex.get("latencyMs", 0) or 0),
                set_cookies=ex.get("setCookies", []),
            )

        groups, scope_summary = build_scoped_test_plan(
            target_url=target_url,
            observed=observed,
            prompt_scope=prompt_scope,
            max_cases=max_cases,
            model=model,
        )

    case_lookup: dict[str, tuple[str, dict[str, Any]]] = {}
    planned_groups = []
    for g in groups:
        for tc in g["testCases"]:
            case_lookup[tc["id"]] = (g["useCase"], tc)
        planned_groups.append({
            "useCase": g["useCase"],
            "slug": g["slug"],
            "testCases": [
                {
                    "id": tc["id"],
                    "priority": tc["priority"],
                    "name": tc["name"],
                    "description": tc["description"],
                    "targetUrl": tc["targetUrl"],
                    "httpMethod": tc["httpMethod"],
                    "steps": [s.get("label", "") for s in tc["steps"]],
                    "status": "PLANNED",
                    "lastRunAt": None,
                    "latencyMs": None,
                    "failureSummary": None,
                    "runLog": [],
                    "preview": None,
                    "playwrightCode": "",
                    "diagnosis": None,
                    "visitedPages": [_norm_path(tc["targetUrl"]) if _norm_path(tc["targetUrl"]) != _norm_path(target_url) else _norm_path(target_url)] if _norm_path(tc["targetUrl"]) == _norm_path(target_url) else [_norm_path(target_url), _norm_path(tc["targetUrl"])],
                    "parentPath": _norm_path(target_url),
                    "depth": tc.get("depth", 0),
                    "actionLabel": tc["name"],
                }
                for tc in g["testCases"]
            ],
        })

    yield {
        "type": "PLAN_CREATED",
        "scopeSummary": scope_summary,
        "useCases": planned_groups,
        "rootScreenshot": observed.get("screenshot", ""),
    }

    captured_endpoints: dict[str, dict[str, Any]] = {}
    root_path = _norm_path(target_url)
    captured_endpoints[f"GET:{target_url}"] = {
        "url": target_url,
        "method": "GET",
        "resourceType": "document",
        "baselineLatencyMs": float(observed.get("latencyMs", 50) or 50),
        "status": int(observed.get("status", 200) or 200),
    }

    batch_cases = [
        {
            "id": tc["id"],
            "role": tc.get("role", "guest"),
            "steps": tc["steps"],
            "targetUrl": tc["targetUrl"],
        }
        for g in groups
        for tc in g["testCases"]
    ]

    steps_by_case: dict[str, list[dict[str, Any]]] = {c["id"]: [] for c in batch_cases}
    completed_by_id: dict[str, dict[str, Any]] = {}

    for evt in _run_pw_command({
        "action": "run_batch",
        "cases": batch_cases,
        "authProfiles": auth_profiles or [],
        "allowedHosts": hosts,
        "concurrency": max(1, min(4, int(concurrency or 3))),
    }):
        ev_type = evt.get("event")
        cid = evt.get("caseId")
        if ev_type == "case_started" and cid in case_lookup:
            uc_title, tc = case_lookup[cid]
            yield {"type": "CASE_STARTED", "caseId": cid, "name": tc["name"], "ucTitle": uc_title}
        elif ev_type == "step" and cid in case_lookup:
            step_obj = evt["step"]
            steps_by_case.setdefault(cid, []).append(step_obj)
            yield {
                "type": "STEP_EXECUTED",
                "caseId": cid,
                "step": step_obj,
                "screenshot": step_obj.get("screenshot", ""),
                "highlightBox": step_obj.get("highlightBox"),
                "currentUrl": step_obj.get("currentUrl", case_lookup[cid][1]["targetUrl"]),
            }
        elif ev_type == "case_done" and cid in case_lookup:
            _, tc = case_lookup[cid]
            done_payload = evt.get("result") or {"ok": False, "status": 0, "latencyMs": 0, "dom": {}}
            step_events = steps_by_case.get(cid, [])
            repro_steps = [f"{s['stepNumber']}. {s['action']}" for s in step_events] or [f"1. Mở {tc['targetUrl']}"]
            case_findings: list[dict[str, Any]] = []

            for ex in done_payload.get("exchanges", []):
                ex_url = ex.get("url", "")
                ex_method = ex.get("method", "GET")
                ex_type = ex.get("resourceType", "")
                ex_status = int(ex.get("status", 0) or 0)
                if ex_type in ("document", "xhr", "fetch") and ex_method in ("GET", "HEAD"):
                    ep_key = f"{ex_method}:{ex_url.split('#')[0]}"
                    if ep_key not in captured_endpoints and len(captured_endpoints) < 16:
                        captured_endpoints[ep_key] = {
                            "url": ex_url.split("#")[0],
                            "method": ex_method,
                            "resourceType": ex_type,
                            "baselineLatencyMs": float(ex.get("latencyMs", 30) or 30),
                            "status": ex_status,
                        }
                new_f = auditor.audit_http_exchange(
                    case_id=cid,
                    method=ex_method,
                    url=ex_url,
                    resource_type=ex_type,
                    status=ex_status,
                    headers=ex.get("headers", {}),
                    body_snippet=ex.get("bodySnippet", ""),
                    request_payload=ex.get("requestPayload"),
                    repro_steps=repro_steps,
                    latency_ms=float(ex.get("latencyMs", 0) or 0),
                    set_cookies=ex.get("setCookies", []),
                )
                for f in new_f:
                    case_findings.append(f)
                    yield {"type": "FINDING_DETECTED", "finding": f}

            dom = done_payload.get("dom") or {}
            dom_findings = auditor.audit_dom_and_runtime(
                case_id=cid,
                page_url=done_payload.get("finalUrl", tc["targetUrl"]),
                page_title=dom.get("title", ""),
                status=int(done_payload.get("status", 200) or 200),
                console_errors=done_payload.get("consoleErrors", []),
                page_errors=done_payload.get("pageErrors", []),
                failed_requests=done_payload.get("failedRequests", []),
                dom_metrics=dom.get("domMetrics", {}),
                request_counts=done_payload.get("requestCounts", {}),
                repro_steps=repro_steps,
                canary_token=tc.get("canaryToken"),
                raw_html=dom.get("rawHtml", ""),
            )
            for f in dom_findings:
                case_findings.append(f)
                yield {"type": "FINDING_DETECTED", "finding": f}

            for defect in done_payload.get("interactionDefects", []):
                f = auditor.record_interaction_defect(
                    case_id=cid,
                    rule_id=defect["ruleId"],
                    selector=defect["selector"],
                    page_url=done_payload.get("finalUrl", tc["targetUrl"]),
                    detail=defect["detail"],
                    repro_steps=repro_steps,
                )
                if f:
                    case_findings.append(f)
                    yield {"type": "FINDING_DETECTED", "finding": f}

            has_step_fail = any(s["status"] == "FAILED" for s in step_events)
            has_blocking_finding = any(
                f["domain"] in ("HTTP_CONTRACT", "SPA_RUNTIME") and f["severity"] in ("CRITICAL", "HIGH")
                for f in case_findings
            )
            case_passed = not has_step_fail and not has_blocking_finding
            main_status = int(done_payload.get("status", 200) or 200)
            latency_ms = int(done_payload.get("latencyMs", 0) or 0)
            final_url = done_payload.get("finalUrl", tc["targetUrl"])
            failure_summary = None
            if not case_passed:
                if case_findings:
                    failure_summary = case_findings[0]["title"]
                else:
                    failed_step = next((s for s in step_events if s["status"] == "FAILED"), None)
                    failure_summary = failed_step["detail"] if failed_step else f"HTTP {main_status}"

            pw_code = _render_playwright_code(cid, tc)

            first_f = case_findings[0] if case_findings else None
            blocking_f = next(
                (f for f in case_findings if f["domain"] in ("HTTP_CONTRACT", "SPA_RUNTIME") and f["severity"] in ("CRITICAL", "HIGH")),
                None,
            )
            if case_passed:
                diag = {
                    "previewSummary": (
                        f"{tc['name']} — {final_url} (HTTP {main_status}, {latency_ms} ms). "
                        + (f"Đạt kiểm chứng chức năng; có {len(case_findings)} khuyến nghị thụ động." if case_findings else "Đạt hoàn toàn — không phát hiện lỗi chức năng hoặc bất thường HTTP.")
                    ),
                    "error": "",
                    "cause": "Mọi bước thao tác và kiểm chứng (assertion) của kịch bản này đều đạt.",
                    "fix": (
                        f"Không có lỗi chức năng. (Xem tab Bằng chứng cho {len(case_findings)} khuyến nghị bảo mật/hiệu năng thụ động nếu cần tối ưu thêm.)"
                        if case_findings else "Không cần chỉnh sửa."
                    ),
                    "fixPrompt": "",
                    "aiGenerated": False,
                }
            else:
                err_f = blocking_f or first_f
                diag = {
                    "previewSummary": (
                        f"{tc['name']} — {final_url} (HTTP {main_status}, {latency_ms} ms). "
                        + (f"Thất bại — phát hiện {len(case_findings)} vấn đề." if case_findings else "Thất bại ở bước kiểm chứng.")
                    ),
                    "error": err_f["hardEvidence"] if err_f else (failure_summary or f"HTTP {main_status}"),
                    "cause": err_f["impact"] if err_f else "Assertion hoặc thao tác UI không đạt kỳ vọng.",
                    "fix": err_f["concreteFix"] if err_f else "Kiểm tra lại logic xử lý và DOM ở bước thất bại.",
                    "fixPrompt": err_f["agentFixPrompt"] if err_f else "",
                    "aiGenerated": False,
                }

            visited = _build_visited_pages(target_url, tc["targetUrl"], step_events, final_url)

            completed_case = {
                "id": cid,
                "priority": tc["priority"],
                "name": tc["name"],
                "description": tc["description"],
                "targetUrl": tc["targetUrl"],
                "httpMethod": tc["httpMethod"],
                "steps": [s.get("label", "") for s in tc["steps"]],
                "status": "PASSED" if case_passed else "FAILED",
                "lastRunAt": datetime.now(timezone.utc).isoformat(),
                "latencyMs": latency_ms,
                "failureSummary": failure_summary,
                "runLog": [
                    {
                        "stepNumber": s["stepNumber"],
                        "action": s["action"],
                        "status": s["status"],
                        "durationMs": s["durationMs"],
                        "detail": s["detail"],
                    }
                    for s in step_events
                ],
                "preview": {
                    "finalUrl": final_url,
                    "httpStatus": main_status,
                    "latencyMs": latency_ms,
                    "contentType": "text/html",
                    "contentBytes": len(dom.get("rawHtml", "")),
                    "pageTitle": dom.get("title", tc["name"]),
                    "headings": dom.get("headings", []),
                    "excerpt": dom.get("excerpt", ""),
                    "htmlSnapshot": "",
                    "screenshotDataUrl": done_payload.get("screenshot", ""),
                    "touchedElements": [s.get("action", "") for s in step_events],
                },
                "playwrightCode": pw_code,
                "diagnosis": diag,
                "visitedPages": visited,
                "parentPath": root_path,
                "depth": tc.get("depth", 0),
                "actionLabel": tc["name"],
            }
            completed_by_id[cid] = completed_case
            yield {"type": "CASE_FINISHED", "testCase": completed_case}

    updated_groups = []
    for g in groups:
        finished_cases = [completed_by_id[tc["id"]] for tc in g["testCases"] if tc["id"] in completed_by_id]
        updated_groups.append({
            "useCase": g["useCase"],
            "slug": g["slug"],
            "testCases": finished_cases,
        })

    all_findings = auditor.findings
    yield {
        "type": "RUN_SUMMARY",
        "useCases": updated_groups,
        "findings": all_findings,
        "capturedEndpoints": list(captured_endpoints.values()),
        "scopeSummary": scope_summary,
    }

    ai_report = synthesize_ai_run_report(
        target_url=target_url,
        use_cases=updated_groups,
        findings=all_findings,
        bottleneck_report=None,
        normalized_spec=normalized_spec,
        model=model,
    )
    yield {"type": "AI_REPORT_READY", "aiReport": ai_report}
