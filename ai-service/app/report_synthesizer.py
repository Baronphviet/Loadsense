"""AI Executive Run Report Synthesizer (Root-Cause Clustering, Coverage Matrix & Master Fix Prompt)."""
from __future__ import annotations

import logging
from typing import Any
from .model import NvidiaModel

logger = logging.getLogger(__name__)


def _triage_for_domain(domain: str, http_status: int | None) -> str:
    if http_status in (401, 403):
        return "AUTH_OR_ENV_BLOCKED"
    if domain == "SECURITY":
        return "SECURITY_RISK"
    if domain == "PERFORMANCE":
        return "PERF_BOTTLENECK"
    return "APP_BUG"


def compute_regression_diff(
    current_use_cases: list[dict[str, Any]],
    previous_use_cases: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Compare current suite verdicts against the previous non-gate run baseline."""
    prev_cases = [tc for g in (previous_use_cases or []) for tc in (g.get("testCases") or []) if isinstance(tc, dict)]
    if not prev_cases:
        return {
            "hasBaseline": False,
            "newFailures": [],
            "fixedCases": [],
            "persistentFailures": [],
            "stablePasses": [],
            "caseDiffMap": {},
            "summaryText": "Chưa có phiên chạy trước để so sánh hồi quy.",
        }

    prev_by_id: dict[str, str] = {}
    prev_by_name: dict[str, str] = {}
    for tc in prev_cases:
        st = str(tc.get("status") or "").upper()
        if st not in ("PASSED", "FAILED", "BLOCKED"):
            continue
        if tc.get("id"):
            prev_by_id[str(tc["id"])] = st
        if tc.get("name"):
            prev_by_name[str(tc["name"]).strip().lower()] = st

    new_failures: list[dict[str, Any]] = []
    fixed_cases: list[dict[str, Any]] = []
    persistent_failures: list[dict[str, Any]] = []
    stable_passes: list[str] = []
    case_diff_map: dict[str, str] = {}

    for g in current_use_cases or []:
        for tc in g.get("testCases") or []:
            if not isinstance(tc, dict):
                continue
            cid = str(tc.get("id") or "")
            cname = str(tc.get("name") or cid)
            cur_st = str(tc.get("status") or "").upper()
            prev_st = prev_by_id.get(cid) or prev_by_name.get(cname.strip().lower())
            if prev_st is None:
                case_diff_map[cid] = "NEW_CASE"
                continue
            item = {"id": cid, "name": cname, "triageCategory": tc.get("triageCategory")}
            if cur_st == "FAILED" and prev_st == "PASSED":
                new_failures.append(item)
                case_diff_map[cid] = "NEW_FAILURE"
            elif cur_st == "PASSED" and prev_st == "FAILED":
                fixed_cases.append(item)
                case_diff_map[cid] = "FIXED"
            elif cur_st == "FAILED" and prev_st == "FAILED":
                persistent_failures.append(item)
                case_diff_map[cid] = "PERSISTENT_FAILURE"
            elif cur_st == "PASSED" and prev_st == "PASSED":
                stable_passes.append(cid)
                case_diff_map[cid] = "STABLE_PASS"

    parts = []
    if new_failures:
        parts.append(f"+{len(new_failures)} lỗi mới (Regression)")
    if fixed_cases:
        parts.append(f"{len(fixed_cases)} đã khắc phục")
    if persistent_failures:
        parts.append(f"{len(persistent_failures)} lỗi lặp lại")
    summary_text = " · ".join(parts) if parts else f"Ổn định ({len(stable_passes)} ca giữ nguyên trạng thái đạt)"
    return {
        "hasBaseline": True,
        "newFailures": new_failures,
        "fixedCases": fixed_cases,
        "persistentFailures": persistent_failures,
        "stablePasses": stable_passes,
        "caseDiffMap": case_diff_map,
        "summaryText": summary_text,
    }


def _build_deterministic_report(
    *,
    target_url: str,
    use_cases: list[dict[str, Any]],
    findings: list[dict[str, Any]],
    bottleneck_report: dict[str, Any] | None,
    regression_diff: dict[str, Any] | None = None,
) -> dict[str, Any]:
    all_cases = [tc for g in (use_cases or []) for tc in (g.get("testCases") or [])]
    total_cases = len(all_cases)
    passed = sum(1 for tc in all_cases if tc.get("status") == "PASSED")
    failed = sum(1 for tc in all_cases if tc.get("status") in ("FAILED", "APP_BUG"))
    blocked = sum(1 for tc in all_cases if tc.get("status") in ("BLOCKED", "STOPPED"))
    inconclusive = sum(1 for tc in all_cases if tc.get("status") == "INCONCLUSIVE")
    test_errors = sum(1 for tc in all_cases if tc.get("status") == "TEST_ERROR")
    flaky = sum(1 for tc in all_cases if tc.get("status") == "FLAKY")

    pass_rate = round((passed / total_cases) * 100.0, 1) if total_cases > 0 else 0.0
    crit = sum(1 for f in findings if f.get("severity") == "CRITICAL")
    high = sum(1 for f in findings if f.get("severity") == "HIGH")
    med = sum(1 for f in findings if f.get("severity") == "MEDIUM")

    score = max(0, min(100, int(round(pass_rate - crit * 18 - high * 9 - med * 3))))
    if total_cases == 0 or crit > 0 or (failed > 0 and pass_rate < 60):
        readiness = "BLOCKED"
    elif failed > 0 or high > 0:
        readiness = "NEEDS_FIX"
    elif blocked > 0 or inconclusive > 0 or test_errors > 0 or flaky > 0:
        readiness = "INCOMPLETE"
    else:
        readiness = "READY"

    # Cluster findings by (ruleId, path/endpoint prefix) so duplicate occurrences collapse into one Root-Cause Cluster
    clusters_map: dict[tuple[str, str], dict[str, Any]] = {}
    for f in findings:
        rule_id = str(f.get("ruleId") or "DEFECT")
        endpoint = str(f.get("endpointOrSelector") or "/")
        group_key = (rule_id, endpoint[:100])
        if group_key not in clusters_map:
            clusters_map[group_key] = {
                "clusterId": f"CLU-{len(clusters_map) + 1:03d}",
                "title": f.get("title") or rule_id,
                "severity": f.get("severity") or "MEDIUM",
                "triageLabel": _triage_for_domain(str(f.get("domain") or ""), f.get("httpStatus")),
                "endpoint": endpoint,
                "affectedCaseIds": [f.get("caseId")] if f.get("caseId") else [],
                "findingIds": [f.get("findingId")] if f.get("findingId") else [],
                "rootCause": f.get("impact") or f.get("hardEvidence") or "",
                "concreteFix": f.get("concreteFix") or "",
                "fixPrompt": f.get("agentFixPrompt") or "",
            }
        else:
            c = clusters_map[group_key]
            if f.get("caseId") and f["caseId"] not in c["affectedCaseIds"]:
                c["affectedCaseIds"].append(f["caseId"])
            if f.get("findingId") and f["findingId"] not in c["findingIds"]:
                c["findingIds"].append(f["findingId"])

    # Also capture failed test cases without explicit findings
    finding_case_ids = {f.get("caseId") for f in findings if f.get("caseId")}
    for tc in all_cases:
        if tc.get("status") == "FAILED" and tc.get("id") not in finding_case_ids:
            clusters_map[("CASE_ASSERTION", tc["id"])] = {
                "clusterId": f"CLU-{len(clusters_map) + 1:03d}",
                "title": tc.get("failureSummary") or f"Thất bại tại {tc.get('name')}",
                "severity": "HIGH",
                "triageLabel": "TEST_ADJUSTMENT" if "không thể bấm" in str(tc.get("failureSummary", "")).lower() else "APP_BUG",
                "endpoint": tc.get("targetUrl") or target_url,
                "affectedCaseIds": [tc["id"]],
                "findingIds": [],
                "rootCause": (tc.get("diagnosis") or {}).get("cause") or tc.get("failureSummary") or "Assertion không đạt kỳ vọng.",
                "concreteFix": (tc.get("diagnosis") or {}).get("fix") or "Kiểm tra lại logic phản hồi và trạng thái UI của luồng này.",
                "fixPrompt": (tc.get("diagnosis") or {}).get("fixPrompt") or "",
            }

    issue_clusters = list(clusters_map.values())
    sev_order = {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3}
    issue_clusters.sort(key=lambda c: (sev_order.get(c["severity"], 4), -len(c["affectedCaseIds"])))

    coverage = []
    for g in (use_cases or []):
        tcs = g.get("testCases") or []
        g_pass = sum(1 for tc in tcs if tc.get("status") == "PASSED")
        g_fail = sum(1 for tc in tcs if tc.get("status") == "FAILED")
        status_lbl = "COVERED_PASS" if g_fail == 0 and g_pass > 0 else ("FAILED" if g_fail == len(tcs) else "PARTIAL_GAP")
        coverage.append({
            "useCase": g.get("useCase", ""),
            "total": len(tcs),
            "passed": g_pass,
            "failed": g_fail,
            "status": status_lbl,
            "note": f"{g_pass}/{len(tcs)} kịch bản đạt.",
        })

    exec_summary = (
        f"Phiên kiểm thử trên {target_url} hoàn tất {total_cases} test cases "
        f"({passed} đạt, {blocked} bị chặn, {failed} thất bại"
        + (f", {flaky} chập chờn" if flaky > 0 else "")
        + f", tỷ lệ đạt {pass_rate}%). "
        f"Ghi nhận {len(findings)} phát hiện kỹ thuật được gom thành {len(issue_clusters)} cụm nguyên nhân gốc "
        f"({crit} Nghiêm trọng, {high} Cao)."
    )
    if bottleneck_report and bottleneck_report.get("verdictHeadline"):
        exec_summary += f" Kết quả đo thông lượng: {bottleneck_report['verdictHeadline']}"
    new_fail_ids = {nf["id"] for nf in (regression_diff or {}).get("newFailures") or [] if nf.get("id")}
    if regression_diff and regression_diff.get("hasBaseline"):
        exec_summary += f" So sánh hồi quy: {regression_diff.get('summaryText', '')}."

    top_fixes = []
    if new_fail_ids:
        top_fixes.append("### Ưu tiên #1 — Lỗi Hồi quy Mới (NEW_FAILURE)")
        for nf in (regression_diff or {}).get("newFailures") or []:
            top_fixes.append(f"- [REGRESSION] {nf.get('id')}: {nf.get('name')} ({nf.get('triageCategory') or 'APP_BUG'})")
    ordered_clusters = sorted(
        issue_clusters,
        key=lambda c: (0 if any(cid in new_fail_ids for cid in (c.get("affectedCaseIds") or [])) else 1),
    )
    for c in ordered_clusters[:5]:
        fix_text = c.get("fixPrompt") or c.get("concreteFix") or ""
        if c.get("concreteFix") and c.get("fixPrompt") and c["concreteFix"] not in c["fixPrompt"]:
            fix_text = f"{c['concreteFix']} ({c['fixPrompt']})"
        tag = "REGRESSION · " if any(cid in new_fail_ids for cid in (c.get("affectedCaseIds") or [])) else ""
        top_fixes.append(f"- [{tag}{c['severity']}] {c['title']} ({c['endpoint']}): {fix_text}")
    master_prompt = (
        f"Hãy sửa các lỗi ưu tiên sau được LoadSense phát hiện trên {target_url}:\n"
        + ("\n".join(top_fixes) if top_fixes else "- Không phát hiện lỗi nghiêm trọng nào; tiếp tục rà soát các security headers khuyến nghị.")
    )

    recs = []
    if crit + high > 0:
        recs.append("Xử lý triệt để các cụm lỗi mức Nghiêm trọng/Cao trước khi phát hành.")
    if inconclusive > 0 or test_errors > 0:
        recs.append(f"Rà soát {inconclusive} kịch bản chưa đủ bằng chứng (INCONCLUSIVE) và {test_errors} lỗi kịch bản (TEST_ERROR) để đảm bảo độ tin cậy kiểm thử.")
    if flaky > 0:
        recs.append(f"Ổn định hóa {flaky} kịch bản chập chờn (FLAKY) — đã trượt lần đầu nhưng đạt khi chạy lại.")
    if blocked > 0:
        recs.append(f"Khắc phục điều kiện tiên quyết/tài khoản kiểm thử cho {blocked} kịch bản đang bị chặn (BLOCKED).")
    if any(c["triageLabel"] == "SECURITY_RISK" for c in issue_clusters):
        recs.append("Bổ sung các header bảo mật (CSP, HSTS, X-Frame-Options) và cờ HttpOnly/Secure cho cookie phiên.")
    if not recs:
        recs.append("Duy trì bộ kiểm thử hồi quy định kỳ sau mỗi lần cập nhật mã nguồn.")

    return {
        "executiveSummary": exec_summary,
        "qualityScore": score,
        "releaseReadiness": readiness,
        "passRate": pass_rate,
        "totalCases": total_cases,
        "passedCases": passed,
        "failedCases": failed,
        "blockedCases": blocked,
        "inconclusiveCases": inconclusive,
        "testErrorCases": test_errors,
        "flakyCases": flaky,
        "verdictCounts": {
            "PASSED": passed,
            "APP_BUG": failed,
            "TEST_ERROR": test_errors,
            "BLOCKED": blocked,
            "INCONCLUSIVE": inconclusive,
            "FLAKY": flaky,
        },
        "issueClusters": issue_clusters,
        "useCaseCoverage": coverage,
        "masterFixPrompt": master_prompt,
        "nextRecommendations": recs,
        "aiGenerated": False,
        "modelName": None,
    }


def synthesize_ai_run_report(
    *,
    target_url: str,
    use_cases: list[dict[str, Any]],
    findings: list[dict[str, Any]],
    bottleneck_report: dict[str, Any] | None = None,
    normalized_spec: dict[str, Any] | None = None,
    model: NvidiaModel | None = None,
    previous_use_cases: list[dict[str, Any]] | None = None,
    heal_proposals: list[dict[str, Any]] | None = None,
    telemetry: dict[str, Any] | None = None,
    served_knowledge_ids: list[str] | None = None,
) -> dict[str, Any]:
    model = model or NvidiaModel()
    regression_diff = compute_regression_diff(use_cases, previous_use_cases)
    base = _build_deterministic_report(
        target_url=target_url,
        use_cases=use_cases,
        findings=findings,
        bottleneck_report=bottleneck_report,
        regression_diff=regression_diff,
    )
    base["regressionDiff"] = regression_diff
    if telemetry is not None:
        base["telemetry"] = telemetry
    if served_knowledge_ids is not None:
        base["servedKnowledgeIds"] = list(served_knowledge_ids)
    if heal_proposals is not None:
        base["healProposalsCount"] = len(heal_proposals)
    if not model.is_configured():
        return base

    try:
        schema = {
            "type": "object",
            "properties": {
                "executiveSummary": {"type": "string"},
                "releaseReadiness": {"type": "string"},
                "clusterInsights": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "clusterId": {"type": "string"},
                            "triageLabel": {"type": "string"},
                            "rootCause": {"type": "string"},
                            "concreteFix": {"type": "string"},
                        },
                        "required": ["clusterId", "triageLabel", "rootCause", "concreteFix"],
                    },
                },
                "masterFixPrompt": {"type": "string"},
                "nextRecommendations": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["executiveSummary", "releaseReadiness", "masterFixPrompt", "nextRecommendations"],
        }
        compact_clusters = [
            {
                "clusterId": c["clusterId"],
                "title": c["title"],
                "severity": c["severity"],
                "endpoint": c["endpoint"],
                "affectedCaseIds": c["affectedCaseIds"],
                "currentEvidence": c["rootCause"][:220],
            }
            for c in base["issueClusters"][:5]
        ]
        compact_failures = [
            {
                "id": tc.get("id"),
                "name": tc.get("name"),
                "role": tc.get("role", "guest"),
                "failureSummary": tc.get("failureSummary"),
            }
            for g in (use_cases or [])
            for tc in (g.get("testCases") or [])
            if tc.get("status") == "FAILED"
        ][:8]
        compact_bottleneck = (
            {
                k: bottleneck_report.get(k)
                for k in ("level", "safeThroughputRps", "breakingPointRps", "primaryBottleneckEndpoint", "bottleneckType", "verdictHeadline")
                if bottleneck_report.get(k) is not None
            }
            if bottleneck_report
            else {}
        )

        instruction = (
            "Bạn là Principal QA Architect viết Báo cáo Điều hành Kiểm thử bằng tiếng Việt SÚC TÍCH, rõ ràng dựa 100% trên bằng chứng thực tế. "
            "Không tự bịa số liệu mới khác với totals/passRate được cung cấp. Giữ toàn bộ JSON thật gọn (tối đa ~700 từ, luôn escape newline \\n trong chuỗi). "
            "Nếu failedCases == 0 và không có cluster mức CRITICAL hoặc HIGH, bắt buộc đặt releaseReadiness là 'READY'. "
            "Hãy: 1) executiveSummary (2-3 câu ngắn nêu mức sẵn sàng, điểm đạt và rủi ro chính); "
            "2) releaseReadiness ('READY', 'NEEDS_FIX', hoặc 'BLOCKED'); "
            "3) clusterInsights cho tối đa 5 clusterId quan trọng nhất: triageLabel ('APP_BUG', 'SECURITY_RISK', 'RBAC_GAP', 'PERF_BOTTLENECK', 'TEST_ADJUSTMENT', 'AUTH_OR_ENV_BLOCKED'), rootCause (1-2 câu) và concreteFix (1 câu); "
            "4) masterFixPrompt ngắn gọn theo gạch đầu dòng kỹ thuật để gửi AI Coding Agent; "
            "5) nextRecommendations (2-3 ý ngắn, tuyệt đối không dùng từ 'công tắc')."
        )
        ai_out = model.generate(
            instruction,
            {
                "targetUrl": target_url,
                "metrics": {
                    "totalCases": base["totalCases"],
                    "passedCases": base["passedCases"],
                    "failedCases": base["failedCases"],
                    "passRate": base["passRate"],
                    "qualityScore": base["qualityScore"],
                },
                "normalizedSpec": normalized_spec or {},
                "failedCases": compact_failures,
                "clusters": compact_clusters,
                "bottleneckSummary": compact_bottleneck,
            },
            schema,
            max_tokens=4096,
        )
        if ai_out.get("executiveSummary"):
            base["executiveSummary"] = str(ai_out["executiveSummary"]).strip()
        # Deterministic readiness lock: LLM is NEVER allowed to overwrite releaseReadiness.
        rr = str(ai_out.get("releaseReadiness", "")).upper().strip()
        if rr in ("READY", "NEEDS_FIX", "BLOCKED", "INCOMPLETE"):
            base["llmSuggestedReadiness"] = rr
        insights_map = {item["clusterId"]: item for item in (ai_out.get("clusterInsights") or []) if item.get("clusterId")}
        for c in base["issueClusters"]:
            ins = insights_map.get(c["clusterId"])
            if ins:
                tl = str(ins.get("triageLabel", "")).upper()
                if tl in ("APP_BUG", "SECURITY_RISK", "RBAC_GAP", "PERF_BOTTLENECK", "TEST_ADJUSTMENT", "AUTH_OR_ENV_BLOCKED"):
                    c["triageLabel"] = tl
                if ins.get("rootCause"):
                    c["rootCause"] = str(ins["rootCause"]).strip()
                if ins.get("concreteFix"):
                    c["concreteFix"] = str(ins["concreteFix"]).strip()
        if ai_out.get("masterFixPrompt"):
            base["masterFixPrompt"] = str(ai_out["masterFixPrompt"]).strip()
        if isinstance(ai_out.get("nextRecommendations"), list) and ai_out["nextRecommendations"]:
            base["nextRecommendations"] = [str(x).strip() for x in ai_out["nextRecommendations"] if str(x).strip()][:5]
        base["aiGenerated"] = True
        base["modelName"] = model.model_name()
    except Exception as exc:
        logger.warning("AI Executive Report LLM fallback triggered: %s", exc)

    return base
