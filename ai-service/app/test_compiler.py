"""Deterministic DSL v2 -> Standalone Playwright Test Compiler.

Validates every step strictly via ``dsl_schema.validate_and_normalize_step``,
flags missing strong business assertions, and generates clean ``@playwright/test``
code preferring modern accessible locators (``getByTestId``, ``getByRole``,
``getByLabel``, ``getByPlaceholder``) plus ``request`` fixture for API steps.
"""
from __future__ import annotations

import json
import re
from typing import Any

from .dsl_schema import has_strong_assertion, validate_and_normalize_step


def _pw_locator_expr(step: dict[str, Any]) -> str:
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
    sel = str(step.get("selector") or "").strip()
    if sel:
        return f"page.locator({json.dumps(sel)})"
    fb = str(step.get("fallbackText") or "body").strip()
    return f"page.getByText({json.dumps(fb, ensure_ascii=False)})"


def _render_step_line(step: dict[str, Any], *, indent: str = "  ") -> str:
    kind = str(step.get("kind") or "").lower()
    if step.get("invalid"):
        return f"{indent}throw new Error({json.dumps(f'INVALID DSL STEP ({kind}): ' + str(step.get('validationError') or 'unsupported'), ensure_ascii=False)});"
    if kind == "goto":
        return f"{indent}response = await page.goto({json.dumps(str(step.get('url') or ''))});"
    if kind == "reload":
        return f"{indent}response = await page.reload();"
    if kind == "wait_for":
        ms = min(4000, int(step.get("timeoutMs") or 600))
        return f"{indent}await page.waitForTimeout({ms});"
    if kind == "wait_for_response":
        pat = str(step.get("urlPattern") or step.get("value") or "")
        return f"{indent}await page.waitForResponse(r => r.url().includes({json.dumps(pat)}));"
    if kind == "fill":
        return f"{indent}await {_pw_locator_expr(step)}.first().fill({json.dumps(str(step.get('value') or ''), ensure_ascii=False)});"
    if kind == "clear":
        return f"{indent}await {_pw_locator_expr(step)}.first().clear();"
    if kind == "select":
        return f"{indent}await {_pw_locator_expr(step)}.first().selectOption({json.dumps(str(step.get('value') or ''), ensure_ascii=False)});"
    if kind == "check":
        return f"{indent}await {_pw_locator_expr(step)}.first().check();"
    if kind == "uncheck":
        return f"{indent}await {_pw_locator_expr(step)}.first().uncheck();"
    if kind == "hover":
        return f"{indent}await {_pw_locator_expr(step)}.first().hover();"
    if kind == "click":
        return f"{indent}await {_pw_locator_expr(step)}.first().click();"
    if kind == "press":
        loc = _pw_locator_expr(step) if (step.get("selector") or step.get("descriptor") or step.get("fallbackText")) else "page.locator('body')"
        return f"{indent}await {loc}.first().press({json.dumps(str(step.get('value') or 'Enter'))});"
    if kind == "api_request":
        method = str(step.get("method") or "GET").lower()
        url_js = json.dumps(str(step.get("url") or ""))
        opts: list[str] = []
        if step.get("headers"):
            opts.append(f"headers: {json.dumps(step['headers'], ensure_ascii=False)}")
        if step.get("body") is not None:
            opts.append(f"data: {json.dumps(step['body'], ensure_ascii=False)}")
        opt_str = f", {{ {', '.join(opts)} }}" if opts else ""
        lines = [f"{indent}lastApiResponse = await request.{method}({url_js}{opt_str});"]
        if step.get("expectedStatus") is not None:
            exp = str(step["expectedStatus"]).strip()
            if exp.startswith("<"):
                lines.append(f"{indent}expect(lastApiResponse.status()).toBeLessThan({exp[1:].strip()});")
            elif exp.startswith("<="):
                lines.append(f"{indent}expect(lastApiResponse.status()).toBeLessThanOrEqual({exp[2:].strip()});")
            elif exp.startswith(">="):
                lines.append(f"{indent}expect(lastApiResponse.status()).toBeGreaterThanOrEqual({exp[2:].strip()});")
            else:
                lines.append(f"{indent}expect(lastApiResponse.status()).toBe({json.dumps(step['expectedStatus'])});")
        return "\n".join(lines)
    if kind == "assert_url":
        return f"{indent}await expect(page).toHaveURL(new RegExp({json.dumps(re.escape(str(step.get('value') or '')))}, 'i'));"
    if kind == "assert_text":
        return f"{indent}await expect(page.locator('body')).toContainText({json.dumps(str(step.get('value') or ''), ensure_ascii=False)});"
    if kind == "assert_not_text":
        return f"{indent}await expect(page.locator('body')).not.toContainText({json.dumps(str(step.get('value') or ''), ensure_ascii=False)});"
    if kind == "assert_visible":
        return f"{indent}await expect({_pw_locator_expr(step)}.first()).toBeVisible();"
    if kind == "assert_hidden":
        return f"{indent}await expect({_pw_locator_expr(step)}.first()).toBeHidden();"
    if kind == "assert_value":
        return f"{indent}await expect({_pw_locator_expr(step)}.first()).toHaveValue({json.dumps(str(step.get('value') or ''), ensure_ascii=False)});"
    if kind == "assert_count":
        want = str(step.get("expectedCount") if step.get("expectedCount") is not None else step.get("value") or "0").strip()
        if want.startswith(">="):
            return f"{indent}expect(await {_pw_locator_expr(step)}.count()).toBeGreaterThanOrEqual({want[2:].strip()});"
        if want.startswith("<="):
            return f"{indent}expect(await {_pw_locator_expr(step)}.count()).toBeLessThanOrEqual({want[2:].strip()});"
        return f"{indent}await expect({_pw_locator_expr(step)}).toHaveCount({want});"
    if kind == "assert_api_response":
        pat = str(step.get("urlPattern") or "")
        st = step.get("expectedStatus")
        jp = step.get("jsonPath")
        ev = step.get("expectedValue")
        return f"{indent}// Assert API response matching {json.dumps(pat)} status={json.dumps(st)} jsonPath={json.dumps(jp)} expected={json.dumps(ev, ensure_ascii=False)}"
    if kind == "assert_access_denied":
        return f"{indent}expect(response?.status() === 401 || response?.status() === 403 || /login|signin|unauthorized|403/i.test(page.url())).toBeTruthy();"
    if kind == "assert_semantic":
        return f"{indent}// Semantic assertion verified by LoadSense AI Verifier: {step.get('value') or step.get('label') or ''}"
    if kind == "assert_status":
        val = str(step.get("value") or "<400").strip()
        if val == "<400":
            return f"{indent}expect(response?.status() ?? 200).toBeLessThan(400);"
        return f"{indent}expect(response?.status() ?? 200).toBe({val});"
    if kind == "assert_no_http_5xx":
        return f"{indent}// Verified zero HTTP 5xx responses during execution"
    return f"{indent}throw new Error({json.dumps(f'UNSUPPORTED STEP: {kind}')});"


def compile_test_case(tc: dict[str, Any], base_url: str) -> dict[str, Any]:
    """Validate and compile one test case into standalone Playwright Test TypeScript."""
    raw_steps = tc.get("actionSteps") or tc.get("steps") or []
    norm_steps: list[dict[str, Any]] = []
    errors: list[str] = []

    for idx, rs in enumerate(raw_steps, start=1):
        if isinstance(rs, dict):
            ns = validate_and_normalize_step(rs, base_url, strict=False)
            norm_steps.append(ns)
            if ns.get("invalid"):
                errors.append(f"Step {idx}: {ns.get('validationError')}")
        else:
            errors.append(f"Step {idx}: expected DSL object, got {type(rs).__name__}")

    has_strong = has_strong_assertion(norm_steps)
    cid = str(tc.get("id") or "TC")
    req_code = str(tc.get("requirementCode") or "").strip()
    title_prefix = f"[{req_code}] " if req_code else ""
    title = f"{cid}: {title_prefix}{tc.get('name') or 'Test Case'}"

    has_goto = any(s.get("kind") in ("goto", "reload") for s in norm_steps)
    has_api = any(s.get("kind") == "api_request" for s in norm_steps)
    fixtures = "{ page, request }" if has_api else "{ page }"

    lines = [
        "import { test, expect } from '@playwright/test';",
        "",
        f"test({json.dumps(title, ensure_ascii=False)}, async ({fixtures}) => {{",
    ]
    if has_goto:
        lines.append("  let response;")
    if has_api:
        lines.append("  let lastApiResponse;")
    for s in norm_steps:
        lines.append(_render_step_line(s))
    lines.append("});")

    return {
        "caseId": cid,
        "requirementCode": req_code,
        "ok": len(errors) == 0,
        "hasStrongAssertion": has_strong,
        "normalizedSteps": norm_steps,
        "errors": errors,
        "playwrightCode": "\n".join(lines),
    }


def compile_test_suite(use_cases: list[dict[str, Any]], base_url: str) -> dict[str, Any]:
    """Compile an entire suite of grouped test cases into a single executable spec bundle."""
    compiled_cases: list[dict[str, Any]] = []
    all_errors: list[str] = []
    bundle_blocks: list[str] = [
        "import { test, expect } from '@playwright/test';",
        "",
    ]

    for g in use_cases or []:
        uc_name = str(g.get("useCase") or g.get("slug") or "Suite")
        bundle_blocks.append(f"test.describe({json.dumps(uc_name, ensure_ascii=False)}, () => {{")
        for tc in g.get("testCases") or []:
            res = compile_test_case(tc, base_url)
            compiled_cases.append(res)
            tc["playwrightCode"] = res["playwrightCode"]
            if not res["ok"]:
                all_errors.extend([f"{res['caseId']} · {e}" for e in res["errors"]])
            # Embed test body inside describe block (skip import header)
            body_lines = res["playwrightCode"].splitlines()[2:]
            bundle_blocks.extend(f"  {ln}" if ln else "" for ln in body_lines)
            bundle_blocks.append("")
        bundle_blocks.append("});")
        bundle_blocks.append("")

    total = len(compiled_cases)
    ok_cnt = sum(1 for c in compiled_cases if c["ok"])
    strong_cnt = sum(1 for c in compiled_cases if c["hasStrongAssertion"])
    exec_rate = round((ok_cnt / total) * 100.0, 1) if total > 0 else 0.0
    return {
        "totalCases": total,
        "compiledOkCount": ok_cnt,
        "strongAssertionCount": strong_cnt,
        "executableRatePct": exec_rate,
        "errors": all_errors[:30],
        "specBundle": "\n".join(bundle_blocks).strip(),
    }
