"""Tests for Milestone 2 (Phase 5A): Product Memory (Memidex) & Regression Diff."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.model import NvidiaModel
from app.product_memory import (
    MAX_NEW_CANDIDATES_PER_RUN,
    curate_post_run_memory,
    select_relevant_memory,
)
from app.report_synthesizer import compute_regression_diff, synthesize_ai_run_report


class Milestone2MemoryAndRegressionTest(unittest.TestCase):
    def test_select_relevant_memory_filters_status_trust_route_and_budget(self):
        items = [
            {"id": "k1", "kind": "PROCEDURE", "scopePath": "/checkout", "title": "Close promo modal", "content": {"summary": "Dismiss banner first"}, "status": "ACTIVE", "trustScore": 0.9, "verifiedCount": 4},
            {"id": "k2", "kind": "PRODUCT_FACT", "scopePath": "/", "title": "Global header nav", "content": {"summary": "Uses SPA links"}, "status": "ACTIVE", "trustScore": 0.75, "verifiedCount": 2},
            {"id": "k3", "kind": "PRODUCT_FACT", "scopePath": "/checkout", "title": "Low trust item", "status": "ACTIVE", "trustScore": 0.3, "verifiedCount": 1},
            {"id": "k4", "kind": "PRODUCT_FACT", "scopePath": "/checkout", "title": "Retired item", "status": "RETIRED", "trustScore": 0.9, "verifiedCount": 5},
            {"id": "k5", "kind": "PRODUCT_FACT", "scopePath": "/admin", "title": "Admin only rule", "status": "ACTIVE", "trustScore": 0.95, "verifiedCount": 3},
        ]
        sel = select_relevant_memory(items, ["/checkout"], "checkout modal", budget_chars=180)
        self.assertEqual(sel["servedIds"][0], "k1")
        self.assertNotIn("k3", sel["servedIds"])
        self.assertNotIn("k4", sel["servedIds"])
        self.assertNotIn("k5", sel["servedIds"])
        self.assertLessEqual(len(sel["brief"]), 260)

    def test_curate_post_run_memory_caps_blast_radius_promotes_and_decays(self):
        existing = [
            {
                "id": "mem-cand",
                "kind": "AUTH_PATTERN",
                "scopePath": "/admin",
                "title": "Cổng xác thực / phân quyền tại /admin",
                "status": "CANDIDATE",
                "trustScore": 0.7,
                "verifiedCount": 1,
                "contradictionCount": 0,
            },
            {
                "id": "mem-decay",
                "kind": "PROCEDURE",
                "scopePath": "/orders",
                "title": "Old flaky click",
                "status": "ACTIVE",
                "trustScore": 0.7,
                "verifiedCount": 2,
                "contradictionCount": 1,
            },
        ]
        run_summary = {
            "useCases": [
                {
                    "useCase": "UC",
                    "testCases": [
                        {"id": "TC-1", "targetUrl": "http://localhost:3000/admin", "status": "FAILED", "triageCategory": "AUTH_BLOCKED", "preview": {"finalUrl": "http://localhost:3000/login"}},
                        {"id": "TC-2", "targetUrl": "http://localhost:3000/orders", "status": "FAILED", "triageCategory": "ELEMENT_NOT_FOUND"},
                    ],
                }
            ],
            "healProposals": [
                {"caseId": f"H-{i}", "stepNumber": 2, "proposedStep": {"label": f"Button {i}", "descriptor": {"role": "button", "name": f"Btn {i}"}}, "reason": "ARIA heal"}
                for i in range(8)
            ],
            "capturedEndpoints": [
                {"method": "GET", "url": f"http://localhost:3000/api/items/{i}", "resourceType": "fetch", "status": 200, "baselineLatencyMs": 20}
                for i in range(5)
            ],
            "findings": [
                {"ruleId": "HTTP_401_403_AUTH_BLOCK", "severity": "MEDIUM", "endpointOrSelector": "GET http://localhost:3000/admin"},
            ],
        }
        cur = curate_post_run_memory(run_summary=run_summary, existing_items=existing, run_id="run-1")
        # Blast-radius cap strictly enforced
        self.assertLessEqual(len(cur["newItems"]), MAX_NEW_CANDIDATES_PER_RUN)
        upd_by_id = {u["id"]: u for u in cur["updates"]}
        # Candidate promoted to ACTIVE after 2nd verification
        self.assertEqual(upd_by_id["mem-cand"]["status"], "ACTIVE")
        self.assertEqual(upd_by_id["mem-cand"]["verifiedCount"], 2)
        # Contradicted ACTIVE procedure decayed to STALE at contradictionCount == 2
        self.assertEqual(upd_by_id["mem-decay"]["status"], "STALE")
        self.assertEqual(upd_by_id["mem-decay"]["contradictionCount"], 2)

    def test_regression_diff_and_master_fix_prompt_priority(self):
        prev = [
            {
                "useCase": "UC-1",
                "testCases": [
                    {"id": "TC-1", "name": "Login", "status": "PASSED"},
                    {"id": "TC-2", "name": "Checkout", "status": "FAILED"},
                    {"id": "TC-3", "name": "Search", "status": "FAILED"},
                ],
            }
        ]
        curr = [
            {
                "useCase": "UC-1",
                "testCases": [
                    {"id": "TC-1", "name": "Login", "status": "FAILED", "triageCategory": "APP_BUG", "failureSummary": "HTTP 500"},
                    {"id": "TC-2", "name": "Checkout", "status": "PASSED"},
                    {"id": "TC-3", "name": "Search", "status": "FAILED", "triageCategory": "ASSERTION_FAILURE"},
                ],
            }
        ]
        diff = compute_regression_diff(curr, prev)
        self.assertTrue(diff["hasBaseline"])
        self.assertEqual([x["id"] for x in diff["newFailures"]], ["TC-1"])
        self.assertEqual([x["id"] for x in diff["fixedCases"]], ["TC-2"])
        self.assertEqual([x["id"] for x in diff["persistentFailures"]], ["TC-3"])
        self.assertEqual(diff["caseDiffMap"]["TC-1"], "NEW_FAILURE")

        rep = synthesize_ai_run_report(
            target_url="http://localhost:3000/",
            use_cases=curr,
            findings=[],
            previous_use_cases=prev,
            served_knowledge_ids=["k1"],
            telemetry={"totalTokens": 120},
            model=NvidiaModel(),
        )
        self.assertTrue(rep["regressionDiff"]["hasBaseline"])
        self.assertIn("Ưu tiên #1 — Lỗi Hồi quy Mới", rep["masterFixPrompt"])
        self.assertIn("TC-1", rep["masterFixPrompt"])
        self.assertEqual(rep["servedKnowledgeIds"], ["k1"])


if __name__ == "__main__":
    unittest.main()
