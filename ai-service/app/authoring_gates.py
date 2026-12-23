"""Authoring Keep-Gates (inspired by vostride/agent-qa packages/agent/src/authoring).

Three deterministic pre-commit gates + recommendation for Gate 4 (draft stability run):
1. Stated-Values Gate: ensures quoted literals, prices, emails, paths, and requested
   case counts stated in ``prompt_scope`` are not silently dropped by the planner.
2. Assertion-Strength Gate: flags test cases with missing or vacuous assertions
   (e.g. only ``assert_no_http_5xx`` on an interactive functional test).
3. Dedup & Grounding Gate: removes duplicate cases and warns on selectors not observed
   during site reconnaissance.
"""
from __future__ import annotations

import json
import re
from typing import Any

from .dsl_schema import INTERACTIVE_KINDS, STRONG_ASSERTION_KINDS

INTERACTIVE_ACTION_KINDS = INTERACTIVE_KINDS

VACUOUS_OUTCOME_PATTERNS = (
    re.compile(r"^(?:it works|no errors?(?: occurred)?|page (?:loads?|loaded|appears|is displayed|works))$", re.IGNORECASE),
    re.compile(r"^(?:hoạt động bình thường|không lỗi|trang tải xong|trang hiển thị)$", re.IGNORECASE),
)

_QUOTED_RE = re.compile(r'"([^"\n]{2,80})"|\'([^\'\n]{2,80})\'')
_PRICE_RE = re.compile(r"(?:\$\s?\d+(?:[.,]\d{1,2})?|\b\d+(?:[.,]\d{1,3})*\s?(?:usd|vnd|đ|eur|€)\b)", re.IGNORECASE)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PATH_RE = re.compile(r"(?<![A-Za-z0-9:/])(/[a-zA-Z0-9][a-zA-Z0-9_/-]{1,40})\b")
_COUNT_RE = re.compile(r"(?:đúng|chi|chỉ|only|just)\s*(\d{1,2})\s*(?:test\s*)?case", re.IGNORECASE)


def extract_stated_values(prompt_scope: str) -> tuple[list[str], int | None]:
    raw = str(prompt_scope or "").strip()
    if not raw:
        return [], None
    values: list[str] = []
    seen_low: set[str] = set()

    def _add(val: str) -> None:
        cleaned = val.strip()
        low = cleaned.lower()
        if len(cleaned) >= 2 and low not in seen_low:
            seen_low.add(low)
            values.append(cleaned)

    for m in _QUOTED_RE.finditer(raw):
        _add(m.group(1) or m.group(2))
    for m in _PRICE_RE.finditer(raw):
        _add(m.group(0))
    for m in _EMAIL_RE.finditer(raw):
        _add(m.group(0))
    for m in _PATH_RE.finditer(raw):
        p = m.group(1)
        if p.lower() not in ("/plan", "/run", "/explore", "/setup", "/triage", "/failures"):
            _add(p)

    cnt_match = _COUNT_RE.search(raw)
    expected_count = int(cnt_match.group(1)) if cnt_match else None
    return values, expected_count


def check_stated_values(prompt_scope: str, use_cases: list[dict[str, Any]]) -> dict[str, Any]:
    """Gate 1: verify requested literal values and exact case count survived planning."""
    stated, expected_count = extract_stated_values(prompt_scope)
    all_tcs = [tc for g in (use_cases or []) for tc in (g.get("testCases") or [])]
    haystack = json.dumps(all_tcs, ensure_ascii=False).lower()
    missing = [val for val in stated if val.lower() not in haystack]

    warnings: list[str] = []
    if missing:
        warnings.append(f"Kế hoạch làm rơi giá trị đã nêu trong prompt: {', '.join(missing)}")
    count_ok = expected_count is None or len(all_tcs) == expected_count
    if not count_ok:
        warnings.append(f"Số lượng test case ({len(all_tcs)}) không khớp yêu cầu ({expected_count}).")

    return {
        "passed": not missing and count_ok,
        "statedValues": stated,
        "missingValues": missing,
        "expectedCount": expected_count,
        "actualCount": len(all_tcs),
        "warnings": warnings,
    }


def _evaluate_case_assertion_strength(tc: dict[str, Any]) -> tuple[str, str | None]:
    steps = tc.get("actionSteps") or []
    assert_steps = [s for s in steps if isinstance(s, dict) and str(s.get("kind") or "").lower().startswith("assert_")]
    if not assert_steps:
        return "MISSING", f"{tc.get('id')}: thiếu bước kiểm chứng (assert_*)."

    kinds = {str(s.get("kind") or "").lower() for s in assert_steps}
    has_strong = bool(kinds & STRONG_ASSERTION_KINDS) or any(
        str(s.get("kind") or "").lower() == "assert_status" and str(s.get("value") or "") not in ("", "<400")
        for s in assert_steps
    )
    has_interactive = any(
        isinstance(s, dict) and str(s.get("kind") or "").lower() in INTERACTIVE_ACTION_KINDS
        for s in steps
    )
    cat = str(tc.get("category") or "FUNCTIONAL").upper()
    outcome = str(tc.get("expectedOutcome") or "").strip()
    vacuous_outcome = any(p.match(outcome) for p in VACUOUS_OUTCOME_PATTERNS) if outcome else False

    if vacuous_outcome and not has_strong:
        return "WEAK", f"{tc.get('id')}: mô tả expectedOutcome quá chung chung ('{outcome}')."
    if not has_strong and has_interactive and cat == "FUNCTIONAL":
        return "WEAK", f"{tc.get('id')}: test chức năng có tương tác nhưng chỉ có assertion thụ động ({', '.join(sorted(kinds))})."
    return "STRONG", None


def check_assertion_strength(use_cases: list[dict[str, Any]]) -> dict[str, Any]:
    """Gate 2: score each test case's assertion strength (STRONG / WEAK / MISSING)."""
    strong = 0
    weak = 0
    missing = 0
    warnings: list[str] = []

    for g in use_cases or []:
        for tc in g.get("testCases") or []:
            strength, warn = _evaluate_case_assertion_strength(tc)
            tc["assertionStrength"] = strength
            if strength == "STRONG":
                strong += 1
            elif strength == "WEAK":
                weak += 1
            else:
                missing += 1
            if warn:
                warnings.append(warn)

    return {
        "passed": missing == 0,
        "strongCount": strong,
        "weakCount": weak,
        "missingCount": missing,
        "warnings": warnings[:12],
    }


def _collect_known_selectors(exploration_notes: dict[str, Any] | None) -> set[str]:
    known: set[str] = set()
    if not isinstance(exploration_notes, dict):
        return known

    def _add(sel: Any) -> None:
        if isinstance(sel, str) and sel.strip():
            known.add(sel.strip().lower())

    for p in exploration_notes.get("pagesVisited") or []:
        if not isinstance(p, dict):
            continue
        for key in ("navLinks", "links", "buttons", "searchInputs", "standaloneInputs", "checkboxes"):
            for item in p.get(key) or []:
                if isinstance(item, dict):
                    _add(item.get("selector"))
                    _add(item.get("cssHint"))
        for f in p.get("forms") or []:
            if isinstance(f, dict):
                _add(f.get("submitSelector"))
                for inp in f.get("inputs") or []:
                    if isinstance(inp, dict):
                        _add(inp.get("selector"))

    for inp in exploration_notes.get("standaloneInputs") or []:
        if isinstance(inp, dict):
            _add(inp.get("selector"))
    for el in exploration_notes.get("elements") or []:
        if isinstance(el, dict):
            _add(el.get("cssHint"))
    return known


def check_dedup_and_grounding(
    use_cases: list[dict[str, Any]],
    exploration_notes: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Gate 3: deduplicate identical test cases and warn on ungrounded selectors."""
    seen_fingerprints: set[tuple[Any, ...]] = set()
    deduped_groups: list[dict[str, Any]] = []
    removed = 0
    known_selectors = _collect_known_selectors(exploration_notes)
    ungrounded: list[str] = []

    for g in use_cases or []:
        kept_tcs: list[dict[str, Any]] = []
        for tc in g.get("testCases") or []:
            steps = tc.get("actionSteps") or []
            fp_steps = tuple(
                (
                    str(s.get("kind") or "").lower(),
                    str(s.get("selector") or s.get("url") or "").strip().lower(),
                    str(s.get("value") or "").strip().lower(),
                )
                for s in steps
                if isinstance(s, dict)
            )
            fp = (
                str(tc.get("role") or "guest").lower(),
                str(tc.get("targetUrl") or "").strip().lower(),
                fp_steps,
            )
            if fp in seen_fingerprints:
                removed += 1
                continue
            seen_fingerprints.add(fp)
            if known_selectors:
                for s in steps:
                    if not isinstance(s, dict):
                        continue
                    sel = str(s.get("selector") or "").strip()
                    if not sel or sel.lower() in known_selectors:
                        continue
                    # Ignore generic fallback CSS expressions like a[href*='...'] or checkbox helpers
                    low_sel = sel.lower()
                    if any(tok in low_sel for tok in ("a[href*=", "input[type=", "button[type='submit']", "form:nth-of-type", "input.toggle")):
                        continue
                    if len(ungrounded) < 12 and f"{tc.get('id')}:{sel}" not in ungrounded:
                        ungrounded.append(f"{tc.get('id')}:{sel}")
            kept_tcs.append(tc)
        if kept_tcs:
            deduped_groups.append({**g, "testCases": kept_tcs})

    warnings: list[str] = []
    if removed > 0:
        warnings.append(f"Đã tự động loại bỏ {removed} test case trùng lặp.")
    if ungrounded:
        warnings.append(f"Có {len(ungrounded)} selector chưa thấy trực tiếp trong lần crawl (có thể nằm sau điều hướng): {', '.join(ungrounded[:4])}")

    return deduped_groups, {
        "passed": True,
        "dedupRemoved": removed,
        "ungroundedSelectors": ungrounded,
        "warnings": warnings,
    }


MIN_FUNCTIONAL_STEPS = 3
MAX_CASE_STEPS = 17


def check_step_depth(use_cases: list[dict[str, Any]]) -> dict[str, Any]:
    """Gate 4: enforce 3-17 realistic steps per functional case and flag shallow/empty-form cases."""
    warnings: list[str] = []
    shallow_count = 0
    trimmed_count = 0
    for g in use_cases or []:
        for tc in g.get("testCases") or []:
            steps = tc.get("actionSteps") or []
            if len(steps) > MAX_CASE_STEPS:
                tc["actionSteps"] = steps[:MAX_CASE_STEPS]
                if isinstance(tc.get("steps"), list):
                    tc["steps"] = tc["steps"][:MAX_CASE_STEPS]
                trimmed_count += 1
                steps = tc["actionSteps"]
            cat = str(tc.get("category") or "FUNCTIONAL").upper()
            if cat == "FUNCTIONAL" and len(steps) < MIN_FUNCTIONAL_STEPS:
                shallow_count += 1
                warnings.append(f"{tc.get('id')}: chỉ có {len(steps)} bước (khuyến nghị {MIN_FUNCTIONAL_STEPS}–{MAX_CASE_STEPS} bước sâu).")
            name_low = str(tc.get("name") or "").lower()
            if "rỗng" in name_low and "biểu mẫu" in name_low and not any(s.get("kind") == "fill" for s in steps if isinstance(s, dict)):
                warnings.append(f"{tc.get('id')}: cảnh báo kịch bản gửi form rỗng thiếu giá trị kiểm thử thực tế.")
    return {
        "passed": shallow_count == 0,
        "minSteps": MIN_FUNCTIONAL_STEPS,
        "maxSteps": MAX_CASE_STEPS,
        "shallowCount": shallow_count,
        "trimmedCount": trimmed_count,
        "warnings": warnings[:10],
    }


def check_dsl_validity(use_cases: list[dict[str, Any]]) -> dict[str, Any]:
    """Gate 0: fail immediately if any test case contains an unsupported or invalid DSL v2 step."""
    invalid_items: list[str] = []
    warnings: list[str] = []
    for g in use_cases or []:
        for tc in g.get("testCases") or []:
            for idx, s in enumerate(tc.get("actionSteps") or [], start=1):
                if isinstance(s, dict) and s.get("invalid"):
                    reason = str(s.get("validationError") or f"Unsupported step '{s.get('kind')}'")
                    invalid_items.append(f"{tc.get('id')}#{idx}:{s.get('kind')}")
                    warnings.append(f"{tc.get('id')} bước #{idx} không hợp lệ: {reason}")
    return {
        "passed": len(invalid_items) == 0,
        "invalidCount": len(invalid_items),
        "invalidSteps": invalid_items[:15],
        "warnings": warnings[:12],
    }


def evaluate_authoring_gates(
    prompt_scope: str,
    use_cases: list[dict[str, Any]],
    exploration_notes: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run all deterministic authoring keep-gates and return ``(cleaned_groups, gate_report)``."""
    dsl_res = check_dsl_validity(use_cases)
    deduped_groups, dedup_res = check_dedup_and_grounding(use_cases, exploration_notes)
    assertion_res = check_assertion_strength(deduped_groups)
    stated_res = check_stated_values(prompt_scope, deduped_groups)
    depth_res = check_step_depth(deduped_groups)

    all_warnings = [
        *dsl_res["warnings"],
        *stated_res["warnings"],
        *assertion_res["warnings"],
        *depth_res["warnings"],
        *dedup_res["warnings"],
    ]
    score = 100
    score -= dsl_res["invalidCount"] * 25
    score -= len(stated_res["missingValues"]) * 15
    if stated_res["expectedCount"] is not None and stated_res["actualCount"] != stated_res["expectedCount"]:
        score -= 15
    score -= assertion_res["missingCount"] * 20
    score -= assertion_res["weakCount"] * 8
    score -= depth_res["shallowCount"] * 6
    score -= min(15, len(dedup_res["ungroundedSelectors"]) * 3)
    score = max(0, min(100, score))

    passed = dsl_res["passed"] and stated_res["passed"] and assertion_res["passed"] and depth_res["passed"]
    report = {
        "passed": passed,
        "score": score,
        "dedupRemoved": dedup_res["dedupRemoved"],
        "gateRunRecommended": not passed or assertion_res["weakCount"] > 0 or bool(dedup_res["ungroundedSelectors"]),
        "gates": {
            "dslValidity": dsl_res,
            "statedValues": stated_res,
            "assertionStrength": assertion_res,
            "stepDepth": depth_res,
            "dedupAndGrounding": dedup_res,
        },
        "warnings": all_warnings[:15],
    }
    return deduped_groups, report
