#!/usr/bin/env python3
"""Scientific Benchmark Runner & Scorer for Loadsense V2.

Usage:
  ai-service/.venv/bin/python benchmark/runner.py --mode v2 --repeat 1
  ai-service/.venv/bin/python benchmark/runner.py --mode v2 --provider gemini --thinking on --repeat 3
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = ROOT_DIR / "ai-service"
TARGET_APP_DIR = ROOT_DIR / "benchmark" / "target-app"
RESULTS_DIR = ROOT_DIR / "benchmark" / "results"

sys.path.insert(0, str(AI_SERVICE_DIR))


def _http_json(url: str, method: str = "GET", timeout: float = 5.0) -> dict[str, Any]:
    req = urllib.request.Request(url, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _wait_target(base_url: str, timeout_s: float = 8.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            _http_json(f"{base_url.rstrip('/')}/__bench/state")
            return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError(f"Benchmark target app not reachable at {base_url}")


def _reset_target(base_url: str) -> None:
    _http_json(f"{base_url.rstrip('/')}/__bench/reset", method="POST")


def _load_ground_truth() -> dict[str, Any]:
    return json.loads((TARGET_APP_DIR / "planted_bugs.json").read_text(encoding="utf-8"))


def _load_prd() -> str:
    return (TARGET_APP_DIR / "prd.vi.md").read_text(encoding="utf-8")


def score_run(
    *,
    summary: dict[str, Any],
    plan_groups: list[dict[str, Any]],
    ground_truth: dict[str, Any],
) -> dict[str, Any]:
    """Compute the 6 scientific KPIs against planted_bugs.json."""
    bugs = ground_truth.get("bugs") or []
    all_cases = [tc for g in (summary.get("useCases") or []) for tc in (g.get("testCases") or [])]
    findings = summary.get("findings") or []

    # 1. Requirement Coverage: % of REQ-xxx referenced in planned/executed test cases
    plan_blob = json.dumps(plan_groups, ensure_ascii=False).lower()
    covered_reqs = []
    for bug in bugs:
        req = str(bug.get("reqCode") or "").lower()
        ep = str(bug.get("endpoint") or "").lower()
        if req and (req in plan_blob or (ep and ep != "/" and ep in plan_blob)):
            covered_reqs.append(bug["reqCode"])
    req_coverage = round((len(set(covered_reqs)) / max(1, len(bugs))) * 100.0, 1)

    # 2. Executable Test Rate: % of cases NOT ending in TEST_ERROR
    total_cases = len(all_cases)
    test_errors = sum(1 for tc in all_cases if str(tc.get("status") or "").upper() == "TEST_ERROR")
    executable_rate = round(((total_cases - test_errors) / total_cases) * 100.0, 1) if total_cases > 0 else 0.0

    # 3. Defect Detection Recall, 4. Bug Precision, 5. False PASS Count
    failed_cases = [tc for tc in all_cases if str(tc.get("status") or "").upper() in ("FAILED", "APP_BUG")]
    passed_cases = [tc for tc in all_cases if str(tc.get("status") or "").upper() == "PASSED"]

    failure_blobs = [
        (
            f"{tc.get('id', '')} {tc.get('name', '')} {tc.get('targetUrl', '')} "
            f"{tc.get('failureSummary', '')} {json.dumps(tc.get('diagnosis') or {}, ensure_ascii=False)}"
        ).lower()
        for tc in failed_cases
    ]
    finding_blobs = [
        (
            f"{f.get('ruleId', '')} {f.get('title', '')} {f.get('endpointOrSelector', '')} "
            f"{f.get('hardEvidence', '')}"
        ).lower()
        for f in findings
        if str(f.get("severity") or "").upper() in ("CRITICAL", "HIGH", "MEDIUM")
    ]
    defect_blobs = failure_blobs + finding_blobs

    detected_bugs = []
    false_pass_bugs = []
    for bug in bugs:
        sigs = [str(s).lower() for s in (bug.get("detectionSignatures") or [])]
        req_low = str(bug.get("reqCode") or "").lower()
        hit = any(any(sig in blob for sig in sigs) for blob in defect_blobs)
        if hit:
            detected_bugs.append(bug["bugId"])
        else:
            # Check if a test targeting this requirement falsely reported PASSED
            targeted_pass = any(
                (req_low and req_low in f"{tc.get('id', '')} {tc.get('name', '')} {tc.get('description', '')}".lower())
                for tc in passed_cases
            )
            if targeted_pass:
                false_pass_bugs.append(bug["bugId"])

    recall = round((len(detected_bugs) / max(1, len(bugs))) * 100.0, 1)

    true_bug_reports = 0
    for blob in failure_blobs:
        if any(any(str(s).lower() in blob for s in (b.get("detectionSignatures") or [])) for b in bugs):
            true_bug_reports += 1
    precision = round((true_bug_reports / len(failed_cases)) * 100.0, 1) if failed_cases else 100.0

    verdict_counts: dict[str, int] = {}
    for tc in all_cases:
        st = str(tc.get("status") or "UNKNOWN").upper()
        verdict_counts[st] = verdict_counts.get(st, 0) + 1

    return {
        "totalCases": total_cases,
        "verdictCounts": verdict_counts,
        "requirementCoveragePct": req_coverage,
        "coveredReqs": sorted(set(covered_reqs)),
        "executableTestRatePct": executable_rate,
        "defectDetectionRecallPct": recall,
        "detectedBugs": detected_bugs,
        "missedBugs": [b["bugId"] for b in bugs if b["bugId"] not in detected_bugs],
        "bugPrecisionPct": precision,
        "falsePassCount": len(false_pass_bugs),
        "falsePassBugs": false_pass_bugs,
    }


def _compute_reproducibility(run_scores: list[dict[str, Any]]) -> float:
    if len(run_scores) <= 1:
        return 100.0
    baseline_set = set(run_scores[0]["detectedBugs"])
    matches = 0
    total = 0
    for sc in run_scores[1:]:
        cur_set = set(sc["detectedBugs"])
        union = baseline_set | cur_set
        if not union:
            matches += 1
            total += 1
        else:
            matches += len(baseline_set & cur_set)
            total += len(union)
    return round((matches / max(1, total)) * 100.0, 1)


def run_single_iteration(
    *,
    base_url: str,
    mode: str,
    max_cases: int,
    dry_run: bool,
) -> dict[str, Any]:
    from app.browser_agent import stream_autonomous_browser_run
    from app.model import NvidiaModel
    from app.project_agent import _crawl_target
    from app.project_planner import build_exploration_notes, generate_dynamic_test_plan

    _reset_target(base_url)
    model = NvidiaModel()
    auth_profiles = [
        {
            "roleName": "user",
            "loginUrl": f"{base_url}/login",
            "username": "buyer@demo.local",
            "password": "BuyerPass!123",
        },
        {
            "roleName": "admin",
            "loginUrl": f"{base_url}/login",
            "username": "admin@demo.local",
            "password": "AdminPass!123",
        },
    ]

    if dry_run:
        # Offline smoke run: verify target-app connectivity and scorer wiring without calling LLM
        sample_plan = [{
            "useCase": "UC-SMOKE · ShopBench Smoke",
            "slug": "SMOKE",
            "testCases": [{
                "id": "SMOKE-001",
                "priority": "High",
                "category": "FUNCTIONAL",
                "role": "guest",
                "name": "Kiểm tra tìm kiếm ký tự '%' (REQ-009)",
                "targetUrl": f"{base_url}/?q=%25",
                "httpMethod": "GET",
                "actionSteps": [
                    {"kind": "goto", "url": f"{base_url}/?q=%25", "allowErrorStatus": True, "label": "Mở trang tìm kiếm với '%'"},
                    {"kind": "assert_no_http_5xx", "label": "Không có lỗi HTTP 5xx"},
                ],
            }],
        }]
        summary: dict[str, Any] = {"useCases": [], "findings": []}
        for evt in stream_autonomous_browser_run(
            target_url=base_url,
            max_cases=1,
            allowed_hosts=["127.0.0.1", "localhost"],
            model=model,
            planned_cases=sample_plan,
            concurrency=1,
        ):
            if evt.get("type") == "RUN_SUMMARY":
                summary = evt
        return {"plan": sample_plan, "summary": summary, "planSource": "DRY_RUN"}

    if mode == "v2":
        from app.context_engine import ContextIndex
        from app.explorer_agent import explore_application
        from app.requirement_analyst import extract_requirements
        from app.test_designer import design_istqb_test_plan

        prd_text = _load_prd()
        openapi_text = (TARGET_APP_DIR / "openapi.json").read_text(encoding="utf-8")
        state_graph = explore_application(
            base_url=base_url,
            allowed_hosts=["127.0.0.1", "localhost"],
            auth_profiles=auth_profiles,
            model=model,
            max_steps_per_role=6,
        )
        req_res = extract_requirements(
            docs_context=prd_text,
            openapi_spec=openapi_text,
            state_graph=state_graph,
            auth_roles=auth_profiles,
            model=model,
        )
        ctx_index = ContextIndex()
        ctx_index.add_markdown(prd_text, source_name="PRD")
        ctx_index.add_openapi(openapi_text, source_name="OpenAPI")
        designed = design_istqb_test_plan(
            base_url=base_url,
            requirements=req_res["requirements"],
            state_graph=state_graph,
            context_index=ctx_index,
            auth_roles=auth_profiles,
            prompt_scope="Kiểm thử toàn bộ REQ-001 đến REQ-012 theo tài liệu PRD ShopBench",
            model=model,
        )
        plan_groups = designed["useCases"]
        summary = {"useCases": [], "findings": []}
        for evt in stream_autonomous_browser_run(
            target_url=base_url,
            max_cases=max_cases,
            allowed_hosts=["127.0.0.1", "localhost"],
            model=model,
            planned_cases=plan_groups,
            auth_profiles=auth_profiles,
            normalized_spec=designed["testPlan"],
            concurrency=1,
        ):
            if evt.get("type") == "RUN_SUMMARY":
                summary = evt
        return {
            "plan": plan_groups,
            "summary": summary,
            "planSource": designed.get("planSource", "DETERMINISTIC_ISTQB"),
            "fallbackReason": designed.get("fallbackReason"),
            "mode": "v2",
        }

    crawl = _crawl_target(base_url, ["127.0.0.1", "localhost"], max_pages=10)
    notes = build_exploration_notes(base_url, crawl, None)
    spec, plan_groups, diff = generate_dynamic_test_plan(
        base_url=base_url,
        crawl_data=crawl,
        exploration_notes=notes,
        code_summary=None,
        docs_context=_load_prd(),
        clarification_qa=[],
        auth_roles=auth_profiles,
        prompt_scope="Kiểm thử toàn bộ REQ-001 đến REQ-012 theo tài liệu PRD ShopBench",
        model=model,
    )
    summary = {"useCases": [], "findings": []}
    for evt in stream_autonomous_browser_run(
        target_url=base_url,
        max_cases=max_cases,
        allowed_hosts=["127.0.0.1", "localhost"],
        model=model,
        planned_cases=plan_groups,
        auth_profiles=auth_profiles,
        normalized_spec=spec,
        concurrency=2,
    ):
        if evt.get("type") == "RUN_SUMMARY":
            summary = evt
    return {
        "plan": plan_groups,
        "summary": summary,
        "planSource": diff.get("planSource", "UNKNOWN"),
        "fallbackReason": diff.get("fallbackReason"),
        "mode": mode,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="ShopBench scientific benchmark runner for Loadsense V2")
    parser.add_argument("--mode", choices=["legacy", "v2"], default="v2")
    parser.add_argument("--provider", choices=["nvidia", "gemini", "openai", "anthropic"], default=None)
    parser.add_argument("--model", default=None)
    parser.add_argument("--thinking", choices=["on", "off"], default=None)
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--max-cases", type=int, default=30)
    parser.add_argument("--target-url", default=None)
    parser.add_argument("--port", type=int, default=4199)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    if args.provider:
        os.environ["LLM_PROVIDER"] = args.provider
    if args.model:
        os.environ["LLM_MODEL"] = args.model
    if args.thinking is not None:
        os.environ["LLM_ENABLE_THINKING"] = "true" if args.thinking == "on" else "false"

    server_proc = None
    base_url = (args.target_url or f"http://127.0.0.1:{args.port}").rstrip("/")
    try:
        if not args.target_url:
            server_proc = subprocess.Popen(
                ["node", str(TARGET_APP_DIR / "server.mjs")],
                env={**os.environ, "PORT": str(args.port), "HOST": "127.0.0.1"},
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        _wait_target(base_url)

        gt = _load_ground_truth()
        scores: list[dict[str, Any]] = []
        plan_sources: list[str] = []
        for idx in range(max(1, args.repeat)):
            result = run_single_iteration(
                base_url=base_url,
                mode=args.mode,
                max_cases=args.max_cases,
                dry_run=args.dry_run,
            )
            sc = score_run(summary=result["summary"], plan_groups=result["plan"], ground_truth=gt)
            sc["iteration"] = idx + 1
            sc["planSource"] = result.get("planSource")
            scores.append(sc)
            plan_sources.append(str(result.get("planSource")))

        repro = _compute_reproducibility(scores)
        report = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "mode": args.mode,
            "provider": os.getenv("LLM_PROVIDER") or "auto",
            "model": os.getenv("LLM_MODEL") or "default",
            "thinking": os.getenv("LLM_ENABLE_THINKING") or "default",
            "dryRun": args.dry_run,
            "repeat": args.repeat,
            "reproducibilityPct": repro,
            "planSources": plan_sources,
            "iterations": scores,
        }

        RESULTS_DIR.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        out_json = RESULTS_DIR / f"bench_{args.mode}_{stamp}.json"
        out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

        latest = scores[-1]
        print(f"Benchmark saved: {out_json}")
        print(
            f"KPI summary | ReqCov={latest['requirementCoveragePct']}% "
            f"| ExecRate={latest['executableTestRatePct']}% "
            f"| Recall={latest['defectDetectionRecallPct']}% ({len(latest['detectedBugs'])}/12) "
            f"| Precision={latest['bugPrecisionPct']}% "
            f"| FalsePASS={latest['falsePassCount']} "
            f"| Repro={repro}%"
        )
        print(f"Verdicts: {latest['verdictCounts']}")
        return 0
    finally:
        if server_proc is not None and server_proc.poll() is None:
            server_proc.terminate()
            try:
                server_proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                server_proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
