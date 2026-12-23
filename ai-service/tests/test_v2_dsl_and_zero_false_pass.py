"""Tests for Loadsense V2 Phase 1: DSL v2 strictness, Zero False PASS, Production Guard, and Locked Readiness."""
from __future__ import annotations

import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.authoring_gates import evaluate_authoring_gates
from app.browser_agent import _match_score, stream_autonomous_browser_run
from app.dsl_schema import InvalidStepError, is_mutating_step, is_strong_assertion_step, validate_and_normalize_step
from app.model import NvidiaModel
from app.project_planner import _to_action_step, generate_dynamic_test_plan
from app.report_synthesizer import synthesize_ai_run_report
from app.verdict_classifier import classify_case_verdict


class _SimplePageHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_GET(self):
        html = """<!doctype html>
<html>
<head><title>V2 Guard Test</title></head>
<body>
  <h1>Shop Page</h1>
  <form id="f"><input id="qty" type="number" value="1" /><button id="submit-btn" type="submit">Đặt hàng</button></form>
  <p id="result">OK</p>
</body>
</html>"""
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class V2DslAndZeroFalsePassTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), _SimplePageHandler)
        cls.port = cls.server.server_address[1]
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_unknown_step_kind_never_rewritten_to_goto(self):
        with self.assertRaises(InvalidStepError):
            validate_and_normalize_step({"kind": "bogus_action", "label": "Mystery"}, self.base_url, strict=True)

        quarantined = _to_action_step({"kind": "bogus_action", "label": "Mystery"}, self.base_url)
        self.assertEqual(quarantined["kind"], "bogus_action")
        self.assertNotEqual(quarantined["kind"], "goto")
        self.assertTrue(quarantined.get("invalid"))

        _, gate_report = evaluate_authoring_gates(
            "",
            [{"useCase": "UC1", "slug": "UC1", "testCases": [{"id": "TC-1", "category": "FUNCTIONAL", "targetUrl": self.base_url, "actionSteps": [quarantined]}]}],
        )
        self.assertFalse(gate_report["passed"])
        self.assertEqual(gate_report["gates"]["dslValidity"]["invalidCount"], 1)

    def test_dsl_v2_required_fields_and_strong_assertions(self):
        with self.assertRaises(InvalidStepError):
            validate_and_normalize_step({"kind": "assert_text", "value": ""}, self.base_url)
        with self.assertRaises(InvalidStepError):
            validate_and_normalize_step({"kind": "fill", "value": "123"}, self.base_url)

        ok_api = validate_and_normalize_step(
            {"kind": "assert_api_response", "urlPattern": "/api/orders", "expectedStatus": 201},
            self.base_url,
        )
        self.assertTrue(is_strong_assertion_step(ok_api))
        self.assertFalse(is_strong_assertion_step({"kind": "assert_no_http_5xx"}))
        self.assertFalse(is_strong_assertion_step({"kind": "assert_status", "value": "<400"}))
        self.assertTrue(is_strong_assertion_step({"kind": "assert_status", "value": "403"}))

        self.assertTrue(is_mutating_step({"kind": "fill", "selector": "#x", "value": "1"}))
        self.assertTrue(is_mutating_step({"kind": "api_request", "url": f"{self.base_url}/api/orders", "method": "POST"}))
        self.assertFalse(is_mutating_step({"kind": "api_request", "url": f"{self.base_url}/api/products", "method": "GET"}))
        self.assertTrue(is_mutating_step({"kind": "click", "selector": "#submit-btn", "label": "Đặt hàng"}))

    def test_match_score_uses_word_boundaries(self):
        # Short Vietnamese keywords must NOT match substrings of English words
        self.assertEqual(_match_score("Location details", ["loc"]), 0)
        self.assertEqual(_match_score("Response time report", ["tim"]), 0)
        self.assertEqual(_match_score("Bộ lọc sản phẩm", ["loc"]), 1)
        self.assertEqual(_match_score("Tìm kiếm nhanh", ["tim"]), 1)

    def test_zero_false_pass_missing_strong_assertion_returns_inconclusive(self):
        verdict = classify_case_verdict(
            test_case={"id": "TC-ORD-1", "category": "FUNCTIONAL", "role": "user", "targetUrl": self.base_url},
            case_ok=True,
            main_status=200,
            final_url=self.base_url,
            step_logs=[{"stepNumber": 1, "kind": "goto", "status": "PASSED", "detail": "HTTP 200"}],
            strong_assertions_passed=0,
            requires_strong_assertion=True,
        )
        self.assertEqual(verdict["status"], "INCONCLUSIVE")
        self.assertEqual(verdict["blockReasonType"], "MISSING_BUSINESS_ASSERTION")

        # Live Playwright check: functional case with only goto + assert_no_http_5xx -> INCONCLUSIVE (NEVER PASSED!)
        planned = [{
            "useCase": "UC-ZFP",
            "slug": "ZFP",
            "testCases": [
                {
                    "id": "ZFP-001",
                    "priority": "High",
                    "category": "FUNCTIONAL",
                    "role": "guest",
                    "name": "Kiểm tra đặt hàng nhưng thiếu assertion nghiệp vụ",
                    "expectedOutcome": "Đơn hàng được lưu với tổng tiền chính xác",
                    "targetUrl": self.base_url,
                    "actionSteps": [
                        {"kind": "goto", "url": self.base_url, "label": "Mở trang"},
                        {"kind": "assert_no_http_5xx", "label": "Không có 5xx"},
                    ],
                },
                {
                    "id": "ZFP-002",
                    "priority": "High",
                    "category": "FUNCTIONAL",
                    "role": "guest",
                    "name": "Có assertion nghiệp vụ hợp lệ",
                    "expectedOutcome": "Hiển thị tiêu đề Shop Page",
                    "targetUrl": self.base_url,
                    "actionSteps": [
                        {"kind": "goto", "url": self.base_url, "label": "Mở trang"},
                        {"kind": "assert_text", "value": "Shop Page", "label": "Kiểm tra tiêu đề Shop Page"},
                    ],
                },
                {
                    "id": "ZFP-003",
                    "priority": "High",
                    "category": "FUNCTIONAL",
                    "role": "guest",
                    "name": "Bước DSL không hợp lệ phải trả TEST_ERROR",
                    "targetUrl": self.base_url,
                    "actionSteps": [
                        {"kind": "goto", "url": self.base_url, "label": "Mở trang"},
                        {"kind": "unknown_magic_step", "label": "Bước lạ"},
                    ],
                },
            ],
        }]
        summary = None
        for evt in stream_autonomous_browser_run(
            target_url=self.base_url,
            max_cases=5,
            allowed_hosts=["127.0.0.1", "localhost"],
            model=NvidiaModel(),
            planned_cases=planned,
            concurrency=1,
        ):
            if evt.get("type") == "RUN_SUMMARY":
                summary = evt
        self.assertIsNotNone(summary)
        by_id = {tc["id"]: tc for g in summary["useCases"] for tc in g["testCases"]}
        self.assertEqual(by_id["ZFP-001"]["status"], "INCONCLUSIVE")
        self.assertEqual(by_id["ZFP-002"]["status"], "PASSED")
        self.assertEqual(by_id["ZFP-003"]["status"], "TEST_ERROR")

    def test_production_read_only_guard_blocks_mutations(self):
        planned = [{
            "useCase": "UC-PROD",
            "slug": "PROD",
            "testCases": [{
                "id": "PROD-001",
                "priority": "High",
                "category": "FUNCTIONAL",
                "role": "guest",
                "name": "Chặn fill và submit trên Production",
                "targetUrl": self.base_url,
                "actionSteps": [
                    {"kind": "goto", "url": self.base_url, "label": "Mở trang"},
                    {"kind": "fill", "selector": "#qty", "value": "5", "label": "Điền số lượng"},
                    {"kind": "click", "selector": "#submit-btn", "label": "Đặt hàng"},
                ],
            }],
        }]
        summary = None
        for evt in stream_autonomous_browser_run(
            target_url=self.base_url,
            max_cases=2,
            allowed_hosts=["127.0.0.1", "localhost"],
            model=NvidiaModel(),
            planned_cases=planned,
            environment_type="PRODUCTION",
            allow_mutations=False,
            concurrency=1,
        ):
            if evt.get("type") == "RUN_SUMMARY":
                summary = evt
        self.assertIsNotNone(summary)
        tc = summary["useCases"][0]["testCases"][0]
        self.assertEqual(tc["status"], "BLOCKED")
        self.assertEqual(tc["blockReasonType"], "MUTATION_BLOCKED_IN_PRODUCTION")
        self.assertEqual(tc["runLog"][1]["status"], "BLOCKED")
        self.assertEqual(tc["runLog"][2]["status"], "SKIPPED")

    def test_readiness_cannot_be_overridden_by_llm(self):
        fake_model = NvidiaModel()
        with patch.object(fake_model, "is_configured", return_value=True), patch.object(
            fake_model,
            "generate",
            return_value={
                "executiveSummary": "Everything looks awesome!",
                "releaseReadiness": "READY",
                "clusterInsights": [],
                "masterFixPrompt": "",
                "nextRecommendations": ["Ship it"],
            },
        ):
            rep_fail = synthesize_ai_run_report(
                target_url=self.base_url,
                use_cases=[{"useCase": "UC1", "testCases": [{"id": "T1", "status": "FAILED", "failureSummary": "Broken"}]}],
                findings=[{"findingId": "F1", "severity": "CRITICAL", "title": "RBAC bypass"}],
                model=fake_model,
            )
            self.assertEqual(rep_fail["releaseReadiness"], "BLOCKED")
            self.assertEqual(rep_fail["llmSuggestedReadiness"], "READY")

            rep_inc = synthesize_ai_run_report(
                target_url=self.base_url,
                use_cases=[{"useCase": "UC1", "testCases": [{"id": "T1", "status": "INCONCLUSIVE"}]}],
                findings=[],
                model=fake_model,
            )
            self.assertEqual(rep_inc["releaseReadiness"], "INCOMPLETE")
            self.assertEqual(rep_inc["inconclusiveCases"], 1)

            rep_blocked = synthesize_ai_run_report(
                target_url=self.base_url,
                use_cases=[{"useCase": "UC1", "testCases": [{"id": "T1", "status": "BLOCKED"}]}],
                findings=[],
                model=fake_model,
            )
            self.assertEqual(rep_blocked["releaseReadiness"], "INCOMPLETE")
            # No unsolicited load probe recommendation in functional QA report
            self.assertFalse(any("đo thông lượng" in r.lower() for r in rep_blocked["nextRecommendations"]))

    def test_planner_exposes_fallback_reason_instead_of_silent_fallback(self):
        fake_model = NvidiaModel()
        with patch.object(fake_model, "is_configured", return_value=True), patch.object(
            fake_model, "generate", side_effect=RuntimeError("model quota exceeded")
        ):
            _, _, diff = generate_dynamic_test_plan(
                base_url=self.base_url,
                crawl_data={"ok": True, "pages": [{"path": "/", "url": self.base_url, "forms": [], "buttons": []}]},
                exploration_notes={"pagesVisited": []},
                code_summary=None,
                docs_context="",
                clarification_qa=[],
                auth_roles=[],
                prompt_scope="",
                model=fake_model,
            )
            self.assertEqual(diff["planSource"], "DETERMINISTIC_FALLBACK")
            self.assertIn("quota exceeded", diff["fallbackReason"])


if __name__ == "__main__":
    unittest.main()
