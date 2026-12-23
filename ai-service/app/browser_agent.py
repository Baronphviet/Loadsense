"""Real Headless Browser Agent (Playwright Chromium Pool) + Prompt-Scoped & Plan-Driven Runner."""
from __future__ import annotations

import json
import os
import queue
import re
import subprocess
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlparse

from .action_cache import ActionLocatorCache
from .dsl_schema import is_mutating_step, is_strong_assertion_step
from .healing_engine import HealingBudget, can_heal_step, reground_step_with_llm
from .model import NvidiaModel, TokenTracker
from .product_memory import curate_post_run_memory, select_relevant_memory
from .pw_bridge import PlaywrightBridgeError, PlaywrightSessionBridge
from .report_synthesizer import compute_regression_diff, synthesize_ai_run_report
from .safety import SecretRedactor
from .semantic_verifier import verify_semantic_condition
from .verdict_classifier import classify_case_verdict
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
    """Word-boundary keyword match so short words like 'loc' never match 'location'."""
    norm = _strip_accents(text)
    score = 0
    for kw in keywords:
        kw_norm = _strip_accents(str(kw or "")).strip()
        if not kw_norm:
            continue
        if re.search(rf"(?<![a-z0-9_]){re.escape(kw_norm)}(?![a-z0-9_])", norm):
            score += 1
    return score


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
    has_api = any(s.get("kind") == "api_request" for s in (tc.get("steps") or []))
    test_title = f"{cid}: {tc.get('name', 'Test case')}"
    fixtures = "{ page, request }" if has_api else "{ page }"
    pw_lines = [
        "import { test, expect } from '@playwright/test';",
        "",
        f"test({json.dumps(test_title, ensure_ascii=False)}, async ({fixtures}) => {{",
    ]
    if has_goto:
        pw_lines.append("  let response;")

    def _pw_locator(step: dict[str, Any]) -> str:
        desc = step.get("descriptor") if isinstance(step.get("descriptor"), dict) else {}
        if desc.get("testId"):
            return f"page.getByTestId({json.dumps(str(desc['testId']))})"
        if desc.get("role") and (desc.get("name") or desc.get("label")):
            rname = str(desc.get("name") or desc.get("label"))
            return f"page.getByRole({json.dumps(str(desc['role']))}, {{ name: {json.dumps(rname, ensure_ascii=False)} }})"
        if desc.get("label"):
            return f"page.getByLabel({json.dumps(str(desc['label']), ensure_ascii=False)})"
        if desc.get("placeholder"):
            return f"page.getByPlaceholder({json.dumps(str(desc['placeholder']), ensure_ascii=False)})"
        sel = str(step.get("selector") or "")
        fb = str(step.get("fallbackText") or "")
        if sel:
            return f"page.locator({json.dumps(sel)})"
        return f"page.getByText({json.dumps(fb or 'body', ensure_ascii=False)})"

    for s in tc.get("steps") or []:
        kind = s.get("kind")
        if kind == "goto":
            pw_lines.append(f"  response = await page.goto({json.dumps(str(s.get('url', '')))});")
        elif kind == "reload":
            pw_lines.append("  response = await page.reload();")
        elif kind == "fill":
            pw_lines.append(f"  await {_pw_locator(s)}.first().fill({json.dumps(str(s.get('value', '')), ensure_ascii=False)});")
        elif kind == "clear":
            pw_lines.append(f"  await {_pw_locator(s)}.first().clear();")
        elif kind == "select":
            pw_lines.append(f"  await {_pw_locator(s)}.first().selectOption({json.dumps(str(s.get('value', '')), ensure_ascii=False)});")
        elif kind == "check":
            pw_lines.append(f"  await {_pw_locator(s)}.first().check();")
        elif kind == "uncheck":
            pw_lines.append(f"  await {_pw_locator(s)}.first().uncheck();")
        elif kind == "hover":
            pw_lines.append(f"  await {_pw_locator(s)}.first().hover();")
        elif kind == "click":
            pw_lines.append(f"  await {_pw_locator(s)}.first().click();")
        elif kind == "press":
            loc_expr = _pw_locator(s) if (s.get("selector") or s.get("descriptor") or s.get("fallbackText")) else "page.locator('body')"
            pw_lines.append(f"  await {loc_expr}.first().press({json.dumps(str(s.get('value', 'Enter')))});")
        elif kind == "wait_for":
            ms = min(4000, int(s.get("timeoutMs") or 600))
            pw_lines.append(f"  await page.waitForTimeout({ms});")
        elif kind == "wait_for_response":
            pat = str(s.get("urlPattern") or s.get("value") or "")
            pw_lines.append(f"  await page.waitForResponse(r => r.url().includes({json.dumps(pat)}));")
        elif kind == "api_request":
            method = str(s.get("method") or "GET").lower()
            pw_lines.append(f"  const apiRes = await request.{method}({json.dumps(str(s.get('url', '')))});")
            if s.get("expectedStatus") is not None:
                pw_lines.append(f"  expect(apiRes.status()).toBe({json.dumps(s['expectedStatus'])});")
        elif kind == "assert_url":
            pw_lines.append(f"  await expect(page).toHaveURL(new RegExp({json.dumps(re.escape(str(s.get('value', ''))))}, 'i'));")
        elif kind == "assert_text":
            pw_lines.append(f"  await expect(page.locator('body')).toContainText({json.dumps(str(s.get('value', '')), ensure_ascii=False)});")
        elif kind == "assert_not_text":
            pw_lines.append(f"  await expect(page.locator('body')).not.toContainText({json.dumps(str(s.get('value', '')), ensure_ascii=False)});")
        elif kind == "assert_visible":
            pw_lines.append(f"  await expect({_pw_locator(s)}.first()).toBeVisible();")
        elif kind == "assert_hidden":
            pw_lines.append(f"  await expect({_pw_locator(s)}.first()).toBeHidden();")
        elif kind == "assert_value":
            pw_lines.append(f"  await expect({_pw_locator(s)}.first()).toHaveValue({json.dumps(str(s.get('value', '')), ensure_ascii=False)});")
        elif kind == "assert_count":
            pw_lines.append(f"  await expect({_pw_locator(s)}).toHaveCount({json.dumps(s.get('expectedCount', s.get('value', 0)))});")
        elif kind == "assert_api_response":
            pw_lines.append(f"  // API response assertion: {s.get('urlPattern') or ''} status={s.get('expectedStatus')}")
        elif kind == "assert_semantic":
            cond = str(s.get("value") or s.get("label") or "expected condition")
            pw_lines.append(f"  // Semantic assertion verified by LoadSense AI Verifier: {cond}")
        elif kind == "assert_status":
            val = str(s.get("value", "<400"))
            if val == "<400":
                pw_lines.append("  expect(response?.status() ?? 200).toBeLessThan(400);")
            else:
                pw_lines.append(f"  expect(response?.status() ?? 200).toBe({val});")
        elif kind == "assert_no_http_5xx":
            pw_lines.append("  // Verified zero HTTP 5xx network responses during execution")
        elif s.get("invalid"):
            pw_lines.append(f"  // INVALID STEP ({kind}): {s.get('validationError', 'unsupported')}")
    pw_lines.append("});")
    return "\n".join(pw_lines)


def classify_triage_category(
    case_findings: list[dict[str, Any]],
    step_events: list[dict[str, Any]],
    done_payload: dict[str, Any],
) -> str:
    """Classify a failed case into the 8 standard triage categories (inspired by agent-qa)."""
    failed_steps = [s for s in (step_events or []) if s.get("status") == "FAILED"]
    combined_detail = " ".join(str(s.get("detail") or "") for s in failed_steps).lower()
    if any(k in combined_detail for k in ("quá thời gian", "timeout", "vượt quá giới hạn")):
        return "TIMEOUT"
    if any(k in combined_detail for k in ("browser closed", "target closed", "bridge closed", "disconnected")):
        return "BROWSER_DISCONNECT"
    if any(f.get("httpStatus") in (401, 403) or f.get("ruleId") == "SEC_RBAC_BYPASS_SUSPECT" for f in (case_findings or [])):
        return "AUTH_BLOCKED"
    if any(k in combined_detail for k in ("không tìm thấy phần tử", "nhiều phần tử trùng khớp", "không thể bấm phần tử")):
        return "ELEMENT_NOT_FOUND"
    if any(f.get("domain") in ("HTTP_CONTRACT", "SPA_RUNTIME") and f.get("severity") in ("CRITICAL", "HIGH") for f in (case_findings or [])):
        return "APP_BUG"
    if any(k in combined_detail for k in ("không khớp kỳ vọng", "không thấy nội dung", "không chứa", "không hiển thị", "assert_semantic", "fill-verify", "rbac")):
        return "ASSERTION_FAILURE"
    if not done_payload.get("ok", True):
        return "INFRASTRUCTURE"
    return "UNKNOWN_FAILURE"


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
                "requirementCode": tc.get("requirementCode") or tc.get("reqCode"),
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
    cached_locators: list[dict[str, Any]] | None = None,
    gate_run: bool = False,
    knowledge_items: list[dict[str, Any]] | None = None,
    previous_use_cases: list[dict[str, Any]] | None = None,
    environment_type: str = "STAGING",
    allow_mutations: bool = False,
    record_traces: bool = False,
    trace_dir: str | None = None,
    retry_flaky: bool = False,
) -> Iterator[dict[str, Any]]:
    """Executes real Playwright exploration + hybrid cached/self-healing execution, yielding NDJSON events."""
    env_type = str(environment_type or "STAGING").strip().upper()
    prod_read_only = env_type == "PRODUCTION" and not allow_mutations
    model = model or NvidiaModel()
    max_cases = max(1, min(60, int(max_cases or 24)))
    parsed = urlparse(target_url)
    hosts = list(dict.fromkeys([*(allowed_hosts or []), *([parsed.hostname] if parsed.hostname else [])]))
    redactor = SecretRedactor.from_context(auth_roles=auth_profiles)
    tracker = TokenTracker(max_calls=max(16, max_cases * 2))
    locator_cache = ActionLocatorCache(cached_locators)
    selected_memory = select_relevant_memory(knowledge_items, [target_url], prompt_scope)
    served_knowledge_ids = selected_memory["servedIds"]
    heal_proposals: list[dict[str, Any]] = []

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

    def _run_interactive_batch(event_queue: queue.Queue[dict[str, Any] | None]) -> None:
        max_workers = max(1, min(4, int(concurrency or 3), max(1, len(batch_cases))))
        bridge = PlaywrightSessionBridge()
        failed_roles: set[str] = set()
        try:
            bridge.start()
            if auth_profiles:
                boot = bridge.call("bootstrap_roles", {"authProfiles": auth_profiles, "allowedHosts": hosts}, timeout_s=60.0)
                failed_roles = {str(r).lower() for r in (boot.get("failedRoles") or [])}

            def _is_eligible_for_flake_retry(attempt: dict[str, Any]) -> bool:
                if not retry_flaky:
                    return False
                if attempt.get("ok") and not any(s.get("status") in ("FAILED", "BLOCKED") for s in (attempt.get("stepLogs") or [])):
                    return False
                if attempt.get("mutationBlocked") or attempt.get("authBootstrapFailed"):
                    return False
                if any(str(s.get("errorCode") or "").upper() in ("UNSUPPORTED_STEP_KIND", "MUTATION_BLOCKED_IN_PRODUCTION") for s in (attempt.get("stepLogs") or [])):
                    return False
                if int(attempt.get("status") or 0) >= 500:
                    return False
                for ex in (attempt.get("exchanges") or []):
                    if int(ex.get("status") or 0) >= 500:
                        return False
                return True

            def _execute_attempt(bc: dict[str, Any], attempt_num: int, emit_steps: bool) -> dict[str, Any]:
                cid = bc["id"]
                role = bc.get("role", "guest")
                steps = bc.get("steps") or []
                ctx_id = f"ctx-{cid}-a{attempt_num}"
                budget = HealingBudget(max_per_step=2, max_per_case=5)
                step_logs: list[dict[str, Any]] = []
                interaction_defects: list[dict[str, Any]] = []
                case_started = datetime.now(timezone.utc)
                prior_failed = False
                last_url = bc.get("targetUrl") or target_url
                main_status = 200
                last_shot = ""
                case_ok = True
                mutation_blocked = False
                trace_path_for_case = (
                    str(Path(trace_dir) / f"{cid}.zip")
                    if (record_traces and trace_dir)
                    else ""
                )
                try:
                    bridge.call(
                        "open_context",
                        {"contextId": ctx_id, "role": role, "allowedHosts": hosts, "recordTrace": bool(record_traces)},
                        timeout_s=20.0,
                    )
                    for s_idx, raw_step in enumerate(steps, start=1):
                        step = dict(raw_step) if isinstance(raw_step, dict) else {"kind": "unknown", "label": str(raw_step), "invalid": True, "validationError": "Step must be an object"}
                        kind = str(step.get("kind") or "").lower()

                        # Stop dependent steps immediately after a precondition/action failure
                        if prior_failed:
                            skip_log = {
                                "stepNumber": s_idx,
                                "kind": kind,
                                "action": step.get("label") or kind,
                                "status": "SKIPPED",
                                "durationMs": 0,
                                "detail": "Bỏ qua vì bước tiền đề trước đó đã thất bại hoặc bị chặn.",
                                "screenshot": last_shot,
                                "highlightBox": None,
                                "currentUrl": last_url,
                            }
                            step_logs.append(skip_log)
                            if emit_steps:
                                event_queue.put({"event": "step", "caseId": cid, "step": skip_log})
                            continue

                        # Fail-fast on quarantined invalid DSL step
                        if step.get("invalid"):
                            case_ok = False
                            prior_failed = True
                            inv_log = {
                                "stepNumber": s_idx,
                                "kind": kind,
                                "action": step.get("label") or kind,
                                "status": "FAILED",
                                "errorCode": "UNSUPPORTED_STEP_KIND",
                                "durationMs": 0,
                                "detail": str(step.get("validationError") or f"Bước DSL không hợp lệ: {kind}"),
                                "screenshot": last_shot,
                                "highlightBox": None,
                                "currentUrl": last_url,
                            }
                            step_logs.append(inv_log)
                            if emit_steps:
                                event_queue.put({"event": "step", "caseId": cid, "step": inv_log})
                            continue

                        # Production Read-Only Guardrail
                        if prod_read_only and is_mutating_step(step):
                            case_ok = False
                            mutation_blocked = True
                            prior_failed = True
                            blk_log = {
                                "stepNumber": s_idx,
                                "kind": kind,
                                "action": step.get("label") or kind,
                                "status": "BLOCKED",
                                "errorCode": "MUTATION_BLOCKED_IN_PRODUCTION",
                                "durationMs": 0,
                                "detail": f"Chặn thao tác ghi '{kind}' trên môi trường PRODUCTION (bật allowMutations nếu được phép).",
                                "screenshot": last_shot,
                                "highlightBox": None,
                                "currentUrl": last_url,
                            }
                            step_logs.append(blk_log)
                            if emit_steps:
                                event_queue.put({"event": "step", "caseId": cid, "step": blk_log})
                            continue

                        elapsed_s = (datetime.now(timezone.utc) - case_started).total_seconds()
                        if elapsed_s > 60.0:
                            timeout_log = {
                                "stepNumber": s_idx,
                                "kind": kind,
                                "action": step.get("label") or f"{step.get('kind')} timeout",
                                "status": "FAILED",
                                "durationMs": int(elapsed_s * 1000),
                                "detail": "Quá thời gian thực thi tối đa cho phép của kịch bản (60s)",
                                "screenshot": last_shot,
                                "highlightBox": None,
                                "currentUrl": last_url,
                            }
                            step_logs.append(timeout_log)
                            if emit_steps:
                                event_queue.put({"event": "step", "caseId": cid, "step": timeout_log})
                            break

                        if kind == "assert_semantic":
                            obs = bridge.call("observe_aria", {"contextId": ctx_id, "includeScreenshot": True}, timeout_s=15.0)
                            ver = verify_semantic_condition(
                                condition=str(step.get("value") or step.get("label") or ""),
                                aria_snapshot=str(obs.get("ariaSnapshot") or ""),
                                page_url=str(obs.get("url") or last_url),
                                page_title=str(obs.get("title") or ""),
                                http_status=int(obs.get("mainStatus") or main_status),
                                console_errors=[],
                                recent_exchanges=obs.get("recentExchanges") or [],
                                model=model,
                                redactor=redactor,
                                tracker=tracker,
                            )
                            shot = obs.get("screenshot") or ""
                            if shot:
                                last_shot = shot
                            cite_note = f" | Bằng chứng: {'; '.join(ver['citedEvidence'][:2])}" if ver["citedEvidence"] else ""
                            sem_log = {
                                "stepNumber": s_idx,
                                "kind": kind,
                                "action": step.get("label") or f"assert_semantic: {step.get('value', '')}",
                                "status": "PASSED" if ver["passed"] else "FAILED",
                                "durationMs": 0,
                                "detail": f"[{ver['verdict']}] {ver['reasoning']}{cite_note}".strip()[:300],
                                "screenshot": shot,
                                "highlightBox": None,
                                "currentUrl": str(obs.get("url") or last_url),
                            }
                            if not ver["passed"]:
                                case_ok = False
                            step_logs.append(sem_log)
                            if emit_steps:
                                event_queue.put({"event": "step", "caseId": cid, "step": sem_log})
                            continue

                        # Hybrid cache lookup (0-token deterministic replay for cacheable interactive steps)
                        used_cache = False
                        cached_desc = locator_cache.lookup(last_url, role, step)
                        if cached_desc is not None:
                            step["descriptor"] = cached_desc
                            used_cache = True
                            tracker.cache_hits += 1
                        elif kind in ("click", "fill", "select", "press"):
                            tracker.cache_misses += 1

                        res = bridge.call(
                            "execute_step",
                            {"contextId": ctx_id, "step": step, "stepNumber": s_idx, "markPriorFailed": prior_failed},
                            timeout_s=30.0,
                        )
                        if not res.get("ok"):
                            case_ok = False
                            err_log = {
                                "stepNumber": s_idx,
                                "action": step.get("label") or kind,
                                "status": "FAILED",
                                "durationMs": 0,
                                "detail": str(res.get("error") or "Lỗi giao tiếp với Playwright worker"),
                                "screenshot": last_shot,
                                "highlightBox": None,
                                "currentUrl": last_url,
                            }
                            step_logs.append(err_log)
                            if emit_steps:
                                event_queue.put({"event": "step", "caseId": cid, "step": err_log})
                            prior_failed = True
                            continue

                        step_log = res["stepLog"]
                        step_log.setdefault("kind", kind)
                        grounding = res.get("grounding") or {}
                        last_url = res.get("currentUrl") or last_url
                        main_status = int(res.get("mainStatus") or main_status)
                        if res.get("screenshot"):
                            last_shot = res["screenshot"]

                        # Bounded Staging-Gated Self-Healing (ONLY for interactive action steps, NEVER assertions!)
                        healed_info = None
                        while (
                            step_log.get("status") == "FAILED"
                            and grounding.get("kind") in ("NOT_FOUND", "AMBIGUOUS")
                            and can_heal_step(step)
                            and budget.can_heal(s_idx)
                            and model.is_configured()
                        ):
                            if used_cache:
                                locator_cache.record_miss(last_url, role, step)
                            budget.consume(s_idx)
                            heal_res = reground_step_with_llm(
                                case_id=cid,
                                step_number=s_idx,
                                step=step,
                                failure_kind=str(grounding.get("kind") or "NOT_FOUND"),
                                candidates=grounding.get("candidates") or [],
                                aria_snapshot=str(res.get("ariaSnapshot") or ""),
                                elements=res.get("elements") or [],
                                page_url=last_url,
                                model=model,
                                redactor=redactor,
                                tracker=tracker,
                            )
                            if not heal_res:
                                break
                            retry_res = bridge.call(
                                "execute_step",
                                {"contextId": ctx_id, "step": heal_res["healedStep"], "stepNumber": s_idx, "markPriorFailed": prior_failed},
                                timeout_s=30.0,
                            )
                            if not retry_res.get("ok"):
                                break
                            res = retry_res
                            step_log = retry_res["stepLog"]
                            grounding = retry_res.get("grounding") or {}
                            last_url = retry_res.get("currentUrl") or last_url
                            main_status = int(retry_res.get("mainStatus") or main_status)
                            if retry_res.get("screenshot"):
                                last_shot = retry_res["screenshot"]
                            if step_log.get("status") == "PASSED":
                                healed_info = heal_res
                                tracker.healed_steps += 1
                                step_log["detail"] = f"[Self-Healed · {heal_res['reason']}] {step_log.get('detail', '')}".strip()[:260]
                                locator_cache.record_verified(last_url, role, step, heal_res["newDescriptor"])
                                break
                            step = heal_res["healedStep"]

                        if healed_info is not None:
                            event_queue.put({
                                "event": "step_healed",
                                "caseId": cid,
                                "stepNumber": s_idx,
                                "reason": healed_info["reason"],
                                "confidence": healed_info["confidence"],
                            })
                            event_queue.put({"event": "heal_proposed", "proposal": healed_info["proposal"]})
                        elif step_log.get("status") == "PASSED" and kind in ("click", "fill", "select", "press"):
                            el_desc = step.get("descriptor") or grounding.get("resolvedDescriptor")
                            if isinstance(el_desc, dict) and el_desc and not used_cache:
                                locator_cache.record_verified(last_url, role, step, el_desc)

                        interaction_defects.extend(res.get("interactionDefects") or [])
                        if step_log.get("status") == "FAILED":
                            if kind in ("goto", "reload", "fill", "clear", "click", "select", "check", "uncheck", "press", "api_request") or step_log.get("errorCode") == "UNSUPPORTED_STEP_KIND":
                                prior_failed = True
                                bridge.call("set_prior_failed", {"contextId": ctx_id, "value": True}, timeout_s=5.0)
                        step_logs.append(step_log)
                        if emit_steps:
                            event_queue.put({"event": "step", "caseId": cid, "step": step_log})
                except PlaywrightBridgeError as exc:
                    case_ok = False
                    step_logs.append({
                        "stepNumber": len(step_logs) + 1,
                        "action": bc.get("targetUrl") or "Browser step",
                        "status": "FAILED",
                        "durationMs": 0,
                        "detail": str(exc)[:220],
                        "screenshot": last_shot,
                        "highlightBox": None,
                        "currentUrl": last_url,
                    })
                finally:
                    flushed = {}
                    try:
                        flush_params: dict[str, Any] = {"contextId": ctx_id}
                        if trace_path_for_case:
                            flush_params["saveTracePath"] = trace_path_for_case
                        flushed = bridge.call("flush_and_close_context", flush_params, timeout_s=15.0)
                    except Exception:
                        flushed = {}
                    elapsed_ms = int((datetime.now(timezone.utc) - case_started).total_seconds() * 1000)
                return {
                    "ok": case_ok and flushed.get("ok", False),
                    "status": int(flushed.get("mainStatus") or main_status or 200),
                    "latencyMs": elapsed_ms,
                    "finalUrl": flushed.get("finalUrl") or last_url,
                    "screenshot": flushed.get("screenshot") or last_shot,
                    "tracePath": flushed.get("tracePath") or "",
                    "stepLogs": step_logs,
                    "interactionDefects": interaction_defects,
                    "dom": flushed.get("dom") or {},
                    "exchanges": flushed.get("exchanges") or [],
                    "consoleErrors": flushed.get("consoleErrors") or [],
                    "pageErrors": flushed.get("pageErrors") or [],
                    "failedRequests": flushed.get("failedRequests") or [],
                    "requestCounts": flushed.get("requestCounts") or {},
                    "authBootstrapFailed": str(role or "guest").lower() in failed_roles,
                    "mutationBlocked": mutation_blocked,
                    "flakyConfirmed": False,
                    "retryAttempted": False,
                }

            def _exec_one_case(bc: dict[str, Any]) -> None:
                cid = bc["id"]
                event_queue.put({"event": "case_started", "caseId": cid})
                done_result = _execute_attempt(bc, 1, emit_steps=True)
                if _is_eligible_for_flake_retry(done_result):
                    attempt2 = _execute_attempt(bc, 2, emit_steps=False)
                    a2_has_fail = any(s.get("status") in ("FAILED", "BLOCKED") for s in (attempt2.get("stepLogs") or []))
                    a2_has_5xx = int(attempt2.get("status") or 0) >= 500 or any(
                        int(ex.get("status") or 0) >= 500 for ex in (attempt2.get("exchanges") or [])
                    )
                    if attempt2.get("ok") and not a2_has_fail and not a2_has_5xx:
                        attempt2["flakyConfirmed"] = True
                        attempt2["retryAttempted"] = True
                        done_result = attempt2
                    else:
                        done_result["retryAttempted"] = True
                event_queue.put({"event": "case_done", "caseId": cid, "result": done_result})

            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                futures = [pool.submit(_exec_one_case, bc) for bc in batch_cases]
                for fut in futures:
                    fut.result()
        except Exception as exc:
            event_queue.put({"event": "worker_error", "error": str(exc)})
        finally:
            bridge.close()
            event_queue.put(None)

    def _iter_batch_events() -> Iterator[dict[str, Any]]:
        ev_q: queue.Queue[dict[str, Any] | None] = queue.Queue()
        import threading
        t = threading.Thread(target=_run_interactive_batch, args=(ev_q,), daemon=True)
        t.start()
        while True:
            item = ev_q.get()
            if item is None:
                break
            yield item
        t.join(timeout=5)

    for evt in _iter_batch_events():
        ev_type = evt.get("event")
        cid = evt.get("caseId")
        if ev_type == "worker_error":
            yield {"type": "RUN_ERROR", "error": evt.get("error", "Playwright interactive session error")}
            return
        elif ev_type == "step_healed" and cid in case_lookup:
            yield {
                "type": "STEP_HEALED",
                "caseId": cid,
                "stepNumber": evt.get("stepNumber"),
                "reason": evt.get("reason"),
                "confidence": evt.get("confidence"),
            }
        elif ev_type == "heal_proposed":
            prop = evt.get("proposal")
            if isinstance(prop, dict):
                heal_proposals.append(prop)
                yield {"type": "HEAL_PROPOSED", "proposal": prop}
        elif ev_type == "case_started" and cid in case_lookup:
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
            step_events = done_payload.get("stepLogs") if done_payload.get("flakyConfirmed") else steps_by_case.get(cid, [])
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

            has_step_fail = any(s["status"] in ("FAILED", "BLOCKED") for s in step_events)
            has_blocking_finding = any(
                f["domain"] in ("HTTP_CONTRACT", "SPA_RUNTIME") and f["severity"] in ("CRITICAL", "HIGH")
                for f in case_findings
            )
            has_test_error = any(
                s.get("errorCode") == "UNSUPPORTED_STEP_KIND" for s in step_events
            ) or any(isinstance(s, dict) and s.get("invalid") for s in (tc.get("steps") or []))
            strong_asserts_passed = 0
            for s_idx, s_ev in enumerate(step_events):
                if s_ev.get("status") != "PASSED":
                    continue
                src_step = tc["steps"][s_idx] if s_idx < len(tc["steps"]) and isinstance(tc["steps"][s_idx], dict) else {}
                probe_step = src_step if src_step.get("kind") else {"kind": s_ev.get("kind", "")}
                if is_strong_assertion_step(probe_step):
                    strong_asserts_passed += 1
            tc_cat = str(tc.get("category") or "FUNCTIONAL").upper()
            has_interactive = any(
                isinstance(s, dict) and str(s.get("kind") or "").lower() in ("fill", "clear", "select", "check", "uncheck", "click", "press", "api_request")
                for s in (tc.get("steps") or [])
            )
            requires_strong = tc_cat in ("FUNCTIONAL", "AUTH_RBAC", "FORM_BOUNDARY", "API_CONTRACT") and (
                planned_cases is not None or has_interactive
            )

            case_passed = not has_step_fail and not has_blocking_finding and not has_test_error
            main_status = int(done_payload.get("status", 200) or 200)
            latency_ms = int(done_payload.get("latencyMs", 0) or 0)
            final_url = done_payload.get("finalUrl", tc["targetUrl"])

            verdict_info = classify_case_verdict(
                test_case=tc,
                case_ok=case_passed,
                main_status=main_status,
                final_url=final_url,
                step_logs=step_events,
                findings=case_findings,
                exchanges=done_payload.get("exchanges") or [],
                console_errors=done_payload.get("consoleErrors") or [],
                auth_bootstrap_failed=bool(done_payload.get("authBootstrapFailed", False)),
                strong_assertions_passed=strong_asserts_passed,
                requires_strong_assertion=requires_strong,
                has_test_error=has_test_error,
                mutation_blocked=bool(done_payload.get("mutationBlocked", False)),
                flaky_confirmed=bool(done_payload.get("flakyConfirmed", False)),
                model=model,
                redactor=redactor,
                tracker=tracker,
            )
            final_status = verdict_info["status"]
            block_reason_type = verdict_info.get("blockReasonType")

            failure_summary = None
            if final_status != "PASSED":
                if final_status in ("BLOCKED", "TEST_ERROR", "INCONCLUSIVE", "FLAKY"):
                    failure_summary = verdict_info.get("reason") or f"Trạng thái: {final_status}"
                elif case_findings:
                    failure_summary = case_findings[0]["title"]
                else:
                    failed_step = next((s for s in step_events if s["status"] in ("FAILED", "BLOCKED")), None)
                    failure_summary = failed_step["detail"] if failed_step else f"HTTP {main_status}"

            pw_code = _render_playwright_code(cid, tc)

            first_f = case_findings[0] if case_findings else None
            blocking_f = next(
                (f for f in case_findings if f["domain"] in ("HTTP_CONTRACT", "SPA_RUNTIME") and f["severity"] in ("CRITICAL", "HIGH")),
                None,
            )
            if final_status == "PASSED":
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
            elif final_status == "INCONCLUSIVE":
                diag = {
                    "previewSummary": f"{tc['name']} — {final_url} (HTTP {main_status}, {latency_ms} ms). Chưa đủ bằng chứng kiểm chứng nghiệp vụ.",
                    "error": failure_summary or "Thiếu strong assertion kiểm chứng kết quả nghiệp vụ.",
                    "cause": "Kịch bản chạy không lỗi kỹ thuật nhưng không có assertion nghiệp vụ thực sự (Zero False PASS).",
                    "fix": "Bổ sung assertion cụ thể (assert_text, assert_value, assert_api_response, assert_access_denied hoặc assert_semantic).",
                    "fixPrompt": "",
                    "aiGenerated": False,
                }
            elif final_status == "FLAKY":
                diag = {
                    "previewSummary": f"{tc['name']} — {final_url} (HTTP {main_status}, {latency_ms} ms). Thất bại lần 1 nhưng ĐẠT ở lần chạy lại.",
                    "error": failure_summary or "Kết quả không ổn định giữa hai lần chạy độc lập.",
                    "cause": "Kịch bản gặp điều kiện chập chờn (timing/race condition/state UI chưa ổn định).",
                    "fix": "Bổ sung chờ wait_for_response hoặc selector ổn định trước khi thao tác/kiểm chứng.",
                    "fixPrompt": "",
                    "aiGenerated": False,
                }
            elif final_status == "TEST_ERROR":
                diag = {
                    "previewSummary": f"{tc['name']} — Lỗi định nghĩa kịch bản kiểm thử (DSL v2).",
                    "error": failure_summary or "Bước kiểm thử không hợp lệ.",
                    "cause": "Kịch bản chứa bước DSL chưa hỗ trợ hoặc thiếu tham số bắt buộc.",
                    "fix": "Kiểm tra lại danh sách actionSteps theo chuẩn DSL v2.",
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
            triage_category = (
                None if final_status == "PASSED"
                else ("TEST_ERROR" if final_status == "TEST_ERROR"
                      else ("INCONCLUSIVE" if final_status == "INCONCLUSIVE"
                            else ("FLAKY" if final_status == "FLAKY"
                                  else ("AUTH_OR_ENV_BLOCKED" if final_status == "BLOCKED"
                                        else classify_triage_category(case_findings, step_events, done_payload)))))
            )

            completed_case = {
                "id": cid,
                "priority": tc["priority"],
                "name": tc["name"],
                "description": tc["description"],
                "targetUrl": tc["targetUrl"],
                "httpMethod": tc["httpMethod"],
                "steps": [s.get("label", "") for s in tc["steps"]],
                "status": final_status,
                "verdictType": verdict_info.get("verdictType", final_status),
                "requirementCode": tc.get("requirementCode"),
                "strongAssertionsPassed": strong_asserts_passed,
                "tracePath": done_payload.get("tracePath") or "",
                "retryAttempted": bool(done_payload.get("retryAttempted", False)),
                "blockReasonType": block_reason_type,
                "triageCategory": triage_category,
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
                        "screenshot": s.get("screenshot", ""),
                        "highlightBox": s.get("highlightBox"),
                        "currentUrl": s.get("currentUrl", ""),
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
    regression_diff = compute_regression_diff(updated_groups, previous_use_cases)
    telemetry = {
        **tracker.to_dict(),
        "cache": locator_cache.stats(),
        "modelTiers": model.tier_summary() if model.is_configured() else {"planner": None, "fast": None, "vision": None},
        "gateRun": bool(gate_run),
        "healProposalsCount": len(heal_proposals),
        "servedKnowledgeCount": len(served_knowledge_ids),
    }
    summary_payload = {
        "type": "RUN_SUMMARY",
        "useCases": updated_groups,
        "findings": all_findings,
        "capturedEndpoints": list(captured_endpoints.values()),
        "scopeSummary": scope_summary,
        "telemetry": telemetry,
        "healProposals": heal_proposals,
        "cacheUpdates": locator_cache.export_updates(),
        "gateRun": bool(gate_run),
        "regressionDiff": regression_diff,
        "servedKnowledgeIds": served_knowledge_ids,
    }
    memory_curations = (
        {"newItems": [], "updates": [], "summary": "Gate run (nháp) không cập nhật Bộ nhớ Tri thức."}
        if gate_run
        else curate_post_run_memory(run_summary=summary_payload, existing_items=knowledge_items)
    )
    summary_payload["memoryCurations"] = memory_curations
    yield {"type": "RUN_TELEMETRY", "telemetry": telemetry}
    yield summary_payload

    ai_report = synthesize_ai_run_report(
        target_url=target_url,
        use_cases=updated_groups,
        findings=all_findings,
        bottleneck_report=None,
        normalized_spec=normalized_spec,
        model=model,
        previous_use_cases=previous_use_cases,
        heal_proposals=heal_proposals,
        telemetry=telemetry,
        served_knowledge_ids=served_knowledge_ids,
    )
    yield {"type": "AI_REPORT_READY", "aiReport": ai_report}
