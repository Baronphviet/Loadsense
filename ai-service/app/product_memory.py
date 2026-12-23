"""Product Memory Curator ("LoadSense Memidex") — inspired by vostride/agent-qa/packages/knowledge-local.

Provides:
- Budget-aware selection of ACTIVE, high-trust product knowledge scoped to target routes.
- Code-derived post-run curation with strict blast-radius capping (max 5 new candidates/run),
  deduplication, trust reinforcement, CANDIDATE -> ACTIVE promotion, and contradiction decay
  (STALE -> RETIRED).
"""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlparse

MAX_NEW_CANDIDATES_PER_RUN = 5
VALID_KINDS = ("PRODUCT_FACT", "PROCEDURE", "AUTH_PATTERN", "OVERLAY_RULE", "BUSINESS_RULE")
VALID_STATUSES = ("CANDIDATE", "ACTIVE", "STALE", "RETIRED")


def _norm_path(raw: str | None) -> str:
    val = str(raw or "/").strip()
    if not val:
        return "/"
    if val.startswith(("http://", "https://")):
        try:
            val = urlparse(val).path or "/"
        except Exception:
            return "/"
    if not val.startswith("/"):
        val = "/" + val
    return val.rstrip("/") or "/"


def _norm_key(text: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(text or "").lower()).strip()


def _tokenize(text: str | None) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9_]{2,}", str(text or "").lower()) if t}


def _scope_matches(scope_path: str, target_paths: set[str]) -> bool:
    norm_scope = _norm_path(scope_path)
    if norm_scope == "/":
        return True
    for tp in target_paths:
        if tp == norm_scope or tp.startswith(norm_scope + "/") or norm_scope.startswith(tp + "/"):
            return True
    return False


def _format_item_line(item: dict[str, Any]) -> str:
    kind = str(item.get("kind") or "PRODUCT_FACT").upper()
    scope = _norm_path(item.get("scopePath") or item.get("scope_path"))
    title = str(item.get("title") or "").strip()[:120]
    content = item.get("content") if isinstance(item.get("content"), dict) else {}
    summary = str(content.get("summary") or content.get("detail") or content.get("hint") or "").strip()[:180]
    trust = float(item.get("trustScore") if item.get("trustScore") is not None else item.get("trust_score", 0.6))
    suffix = f" — {summary}" if summary else ""
    return f"- [{kind} · {scope} · trust={trust:.2f}] {title}{suffix}"


def select_relevant_memory(
    knowledge_items: list[dict[str, Any]] | None,
    target_routes: list[str] | None = None,
    prompt_scope: str = "",
    budget_chars: int = 3000,
) -> dict[str, Any]:
    """Select ACTIVE, trusted knowledge items matching target routes & prompt within ``budget_chars``."""
    target_paths = {_norm_path(r) for r in (target_routes or []) if r}
    if not target_paths:
        target_paths = {"/"}
    prompt_tokens = _tokenize(prompt_scope)

    scored: list[tuple[tuple[int, float, int], dict[str, Any]]] = []
    for raw in knowledge_items or []:
        if not isinstance(raw, dict):
            continue
        status = str(raw.get("status") or "").upper()
        if status != "ACTIVE":
            continue
        trust = float(raw.get("trustScore") if raw.get("trustScore") is not None else raw.get("trust_score", 0.0))
        if trust < 0.5:
            continue
        scope = _norm_path(raw.get("scopePath") or raw.get("scope_path"))
        route_hit = 1 if _scope_matches(scope, target_paths) else 0
        if not route_hit and target_paths != {"/"}:
            continue
        blob = f"{raw.get('title', '')} {raw.get('content', '')}"
        overlap = len(prompt_tokens & _tokenize(blob)) if prompt_tokens else 0
        verified = int(raw.get("verifiedCount") if raw.get("verifiedCount") is not None else raw.get("verified_count", 0))
        rank_key = (2 if (scope != "/" and route_hit) else route_hit, trust + min(0.5, overlap * 0.1), verified)
        scored.append((rank_key, raw))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    selected: list[dict[str, Any]] = []
    served_ids: list[str] = []
    lines: list[str] = []
    used = 0
    for _, item in scored:
        line = _format_item_line(item)
        if used + len(line) + 1 > budget_chars and selected:
            break
        selected.append(item)
        item_id = item.get("id")
        if item_id is not None:
            served_ids.append(str(item_id))
        lines.append(line)
        used += len(line) + 1

    return {
        "items": selected,
        "servedIds": served_ids,
        "brief": "\n".join(lines),
    }


def _extract_code_derived_candidates(run_summary: dict[str, Any]) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    use_cases = run_summary.get("useCases") or []
    all_cases = [tc for g in use_cases for tc in (g.get("testCases") or []) if isinstance(tc, dict)]
    case_by_id = {str(tc.get("id")): tc for tc in all_cases if tc.get("id")}

    # 1. Verified self-heal procedures
    for hp in run_summary.get("healProposals") or []:
        if not isinstance(hp, dict):
            continue
        cid = str(hp.get("caseId") or "")
        tc = case_by_id.get(cid) or {}
        scope = _norm_path(tc.get("targetUrl") or "/")
        proposed = hp.get("proposedStep") if isinstance(hp.get("proposedStep"), dict) else {}
        desc = proposed.get("descriptor") if isinstance(proposed.get("descriptor"), dict) else {}
        label = str(proposed.get("label") or desc.get("name") or f"Step {hp.get('stepNumber', 1)}").strip()
        candidates.append({
            "kind": "PROCEDURE",
            "scopePath": scope,
            "title": f"Locator đã xác minh cho '{label[:80]}'"[:180],
            "content": {
                "summary": str(hp.get("reason") or "Cập nhật locator từ ARIA snapshot")[:240],
                "caseId": cid,
                "stepNumber": hp.get("stepNumber"),
                "descriptor": desc,
                "selector": proposed.get("selector"),
            },
            "initialStatus": "CANDIDATE",
            "initialTrust": 0.65,
        })

    # 2. Observed auth redirects & RBAC patterns
    auth_scopes: set[str] = set()
    for tc in all_cases:
        final_url = str((tc.get("preview") or {}).get("finalUrl") or "")
        target_url = str(tc.get("targetUrl") or "")
        if final_url and target_url:
            t_path = _norm_path(target_url)
            f_path = _norm_path(final_url)
            if t_path != f_path and any(k in f_path.lower() for k in ("login", "signin", "auth")):
                auth_scopes.add(t_path)
    for finding in run_summary.get("findings") or []:
        if not isinstance(finding, dict):
            continue
        if finding.get("ruleId") in ("HTTP_401_403_AUTH_BLOCK", "SEC_RBAC_BYPASS_SUSPECT"):
            ep = str(finding.get("endpointOrSelector") or "/")
            if " " in ep:
                ep = ep.split(" ", 1)[1]
            auth_scopes.add(_norm_path(ep))
    for ascope in sorted(auth_scopes)[:2]:
        candidates.append({
            "kind": "AUTH_PATTERN",
            "scopePath": ascope,
            "title": f"Cổng xác thực / phân quyền tại {ascope}"[:180],
            "content": {
                "summary": f"Truy cập {ascope} có chuyển hướng đăng nhập hoặc kiểm tra quyền (401/403/RBAC).",
                "scopePath": ascope,
            },
            "initialStatus": "CANDIDATE",
            "initialTrust": 0.7,
        })

    # 3. Same-site XHR/Fetch API endpoints
    seen_eps: set[str] = set()
    for ep in run_summary.get("capturedEndpoints") or []:
        if not isinstance(ep, dict):
            continue
        if str(ep.get("resourceType") or "").lower() not in ("xhr", "fetch"):
            continue
        method = str(ep.get("method") or "GET").upper()
        path = _norm_path(ep.get("url") or "/")
        ep_key = f"{method} {path}"
        if ep_key in seen_eps:
            continue
        seen_eps.add(ep_key)
        candidates.append({
            "kind": "PRODUCT_FACT",
            "scopePath": path,
            "title": f"API quan sát: {ep_key}"[:180],
            "content": {
                "summary": f"Endpoint {ep_key} phản hồi HTTP {ep.get('status', 'N/A')} (~{int(float(ep.get('baselineLatencyMs') or 0))} ms).",
                "method": method,
                "url": str(ep.get("url") or "")[:300],
                "status": ep.get("status"),
            },
            "initialStatus": "CANDIDATE",
            "initialTrust": 0.65,
        })

    # 4. Recurring blocking defects across >= 2 cases
    cases_by_rule: dict[str, list[str]] = {}
    sample_finding: dict[str, dict[str, Any]] = {}
    for f in run_summary.get("findings") or []:
        if not isinstance(f, dict):
            continue
        if str(f.get("severity") or "").upper() not in ("CRITICAL", "HIGH"):
            continue
        rid = str(f.get("ruleId") or "DEFECT")
        cid = str(f.get("caseId") or "")
        lst = cases_by_rule.setdefault(rid, [])
        if cid and cid not in lst:
            lst.append(cid)
        sample_finding.setdefault(rid, f)
    for rid, cids in cases_by_rule.items():
        if len(cids) >= 2:
            sf = sample_finding[rid]
            ep_raw = str(sf.get("endpointOrSelector") or "/")
            if " " in ep_raw:
                ep_raw = ep_raw.split(" ", 1)[1]
            candidates.append({
                "kind": "PRODUCT_FACT",
                "scopePath": _norm_path(ep_raw),
                "title": f"Lỗi lặp lại [{rid}] ({len(cids)} cases)"[:180],
                "content": {
                    "summary": str(sf.get("title") or rid)[:240],
                    "ruleId": rid,
                    "affectedCaseIds": cids[:10],
                },
                "initialStatus": "CANDIDATE",
                "initialTrust": 0.72,
            })

    return candidates


def curate_post_run_memory(
    *,
    run_summary: dict[str, Any],
    existing_items: list[dict[str, Any]] | None = None,
    run_id: str | None = None,
) -> dict[str, Any]:
    """Curate product knowledge strictly from run evidence with blast-radius capping."""
    existing = [it for it in (existing_items or []) if isinstance(it, dict)]
    existing_index: dict[tuple[str, str, str], dict[str, Any]] = {}
    for it in existing:
        key = (
            str(it.get("kind") or "PRODUCT_FACT").upper(),
            _norm_path(it.get("scopePath") or it.get("scope_path")),
            _norm_key(it.get("title")),
        )
        existing_index[key] = it

    candidates = _extract_code_derived_candidates(run_summary)
    new_items: list[dict[str, Any]] = []
    updates: list[dict[str, Any]] = []
    seen_new: set[tuple[str, str, str]] = set()
    confirmed_ids: set[str] = set()

    for cand in candidates:
        key = (cand["kind"], cand["scopePath"], _norm_key(cand["title"]))
        match = existing_index.get(key)
        if match is not None:
            mid = str(match.get("id") or "")
            if mid and mid in confirmed_ids:
                continue
            if mid:
                confirmed_ids.add(mid)
            prev_ver = int(match.get("verifiedCount") if match.get("verifiedCount") is not None else match.get("verified_count", 1))
            prev_trust = float(match.get("trustScore") if match.get("trustScore") is not None else match.get("trust_score", 0.6))
            prev_status = str(match.get("status") or "CANDIDATE").upper()
            new_ver = prev_ver + 1
            new_trust = round(min(0.99, prev_trust + 0.08), 2)
            new_status = prev_status
            if prev_status == "CANDIDATE" and new_ver >= 2:
                new_status = "ACTIVE"
            elif prev_status == "STALE":
                new_status = "ACTIVE"
            updates.append({
                "id": match.get("id"),
                "verifiedCount": new_ver,
                "contradictionCount": int(match.get("contradictionCount") if match.get("contradictionCount") is not None else match.get("contradiction_count", 0)),
                "trustScore": new_trust,
                "status": new_status,
                "sourceRunId": run_id,
            })
        elif key not in seen_new and len(new_items) < MAX_NEW_CANDIDATES_PER_RUN:
            seen_new.add(key)
            new_items.append({
                "kind": cand["kind"],
                "scopePath": cand["scopePath"],
                "title": cand["title"],
                "content": cand["content"],
                "status": cand["initialStatus"],
                "trustScore": cand["initialTrust"],
                "verifiedCount": 1,
                "contradictionCount": 0,
                "sourceRunId": run_id,
            })

    # Detect contradictions: ACTIVE procedures whose scopePath failed with ELEMENT_NOT_FOUND
    failed_element_scopes: set[str] = set()
    for g in run_summary.get("useCases") or []:
        for tc in g.get("testCases") or []:
            if tc.get("status") == "FAILED" and str(tc.get("triageCategory") or "").upper() in ("ELEMENT_NOT_FOUND", "ASSERTION_FAILURE"):
                failed_element_scopes.add(_norm_path(tc.get("targetUrl") or "/"))

    for it in existing:
        it_id = str(it.get("id") or "")
        if it_id and it_id in confirmed_ids:
            continue
        status = str(it.get("status") or "").upper()
        kind = str(it.get("kind") or "").upper()
        scope = _norm_path(it.get("scopePath") or it.get("scope_path"))
        if status in ("ACTIVE", "STALE") and kind == "PROCEDURE" and scope in failed_element_scopes:
            prev_contra = int(it.get("contradictionCount") if it.get("contradictionCount") is not None else it.get("contradiction_count", 0))
            prev_trust = float(it.get("trustScore") if it.get("trustScore") is not None else it.get("trust_score", 0.6))
            new_contra = prev_contra + 1
            new_trust = round(max(0.05, prev_trust - 0.18), 2)
            new_status = status
            if new_contra >= 4:
                new_status = "RETIRED"
            elif new_contra >= 2:
                new_status = "STALE"
            updates.append({
                "id": it.get("id"),
                "verifiedCount": int(it.get("verifiedCount") if it.get("verifiedCount") is not None else it.get("verified_count", 1)),
                "contradictionCount": new_contra,
                "trustScore": new_trust,
                "status": new_status,
                "sourceRunId": run_id,
            })

    summary = f"Đã đề xuất {len(new_items)} tri thức mới (trần {MAX_NEW_CANDIDATES_PER_RUN}/run) và cập nhật {len(updates)} mục hiện có."
    return {
        "newItems": new_items,
        "updates": updates,
        "summary": summary,
    }
