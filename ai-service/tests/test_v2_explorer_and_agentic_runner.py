"""Tests for V2 Multi-Role Exploration Agent and Agentic Observe->Act->Verify Runner."""
from __future__ import annotations

import subprocess
import sys
import time
import unittest
import urllib.request
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.agentic_runner import run_agentic_test_case
from app.explorer_agent import explore_application
from app.llm.schemas import LLMResponse, ToolCall
from app.model import NvidiaModel
from app.project_agent import _classify_agent_action

ROOT = Path(__file__).resolve().parents[2]
SERVER_PATH = ROOT / "benchmark" / "target-app" / "server.mjs"
PORT = 4241
BASE_URL = f"http://127.0.0.1:{PORT}"


def _wait_server(url: str, timeout_s: float = 5.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/__bench/state", timeout=2) as r:
                if r.status == 200:
                    return
        except Exception:
            time.sleep(0.08)
    raise RuntimeError("ShopBench did not start for agentic test")


class V2ExplorerAndAgenticRunnerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.proc = subprocess.Popen(
            ["node", str(SERVER_PATH)],
            env={"PORT": str(PORT), "HOST": "127.0.0.1"},
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        _wait_server(BASE_URL)

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            cls.proc.kill()

    def test_multi_role_explorer_builds_state_graph(self):
        sg = explore_application(
            base_url=BASE_URL,
            allowed_hosts=["127.0.0.1"],
            auth_profiles=[
                {
                    "roleName": "user",
                    "loginUrl": f"{BASE_URL}/login",
                    "username": "buyer@demo.local",
                    "password": "BuyerPass!123",
                    "verifyApiPath": "/api/auth/me",
                },
            ],
            model=NvidiaModel(),
            max_steps_per_role=4,
        )
        self.assertTrue(sg["ok"])
        self.assertEqual(sg["explorationMode"], "DETERMINISTIC_MULTI_ROLE")
        self.assertIn("guest", sg["rolesExplored"])
        self.assertIn("user", sg["rolesExplored"])
        self.assertGreaterEqual(len(sg["states"]), 4)
        self.assertGreaterEqual(len(sg["transitions"]), 2)
        self.assertTrue(sg["rootScreenshot"].startswith("data:image/jpeg;base64,"))

    def test_agentic_runner_zero_false_pass_downgrades_unverified_pass_to_inconclusive(self):
        model = NvidiaModel()
        scripted_responses = [
            LLMResponse(
                content="",
                provider="gemini",
                model="gemini-2.5-flash",
                tool_calls=[ToolCall(id="c1", name="goto", arguments={"url": f"{BASE_URL}/"})],
            ),
            LLMResponse(
                content="",
                provider="gemini",
                model="gemini-2.5-flash",
                tool_calls=[ToolCall(id="c2", name="finish", arguments={"verdict": "PASSED", "summary": "Looks good"})],
            ),
        ]
        with patch.object(model, "is_configured", return_value=True), patch.object(
            model, "chat_with_tools", side_effect=scripted_responses
        ):
            res = run_agentic_test_case(
                base_url=BASE_URL,
                allowed_hosts=["127.0.0.1"],
                case_id="AG-ZFP-1",
                requirement_code="REQ-009",
                test_goal="Kiểm tra tìm kiếm",
                model=model,
                max_steps=5,
            )
        self.assertEqual(res["status"], "INCONCLUSIVE")
        self.assertEqual(res["blockReasonType"], "MISSING_BUSINESS_ASSERTION")
        self.assertEqual(res["strongAssertionsPassed"], 0)
        self.assertIn("page.goto", res["playwrightCode"])

    def test_agentic_runner_records_verified_steps_with_strong_assertion(self):
        model = NvidiaModel()
        scripted_responses = [
            LLMResponse(
                content="",
                provider="gemini",
                model="gemini-2.5-flash",
                tool_calls=[ToolCall(id="c1", name="goto", arguments={"url": f"{BASE_URL}/"})],
            ),
            LLMResponse(
                content="",
                provider="gemini",
                model="gemini-2.5-flash",
                tool_calls=[ToolCall(id="c2", name="assert_text", arguments={"value": "Danh mục sản phẩm"})],
            ),
            LLMResponse(
                content="",
                provider="gemini",
                model="gemini-2.5-flash",
                tool_calls=[ToolCall(id="c3", name="finish", arguments={"verdict": "PASSED", "summary": "Verified catalog heading"})],
            ),
        ]
        with patch.object(model, "is_configured", return_value=True), patch.object(
            model, "chat_with_tools", side_effect=scripted_responses
        ):
            res = run_agentic_test_case(
                base_url=BASE_URL,
                allowed_hosts=["127.0.0.1"],
                case_id="AG-PASS-1",
                requirement_code="REQ-009",
                test_goal="Kiểm tra danh mục sản phẩm hiển thị",
                model=model,
                max_steps=5,
            )
        self.assertEqual(res["status"], "PASSED")
        self.assertEqual(res["strongAssertionsPassed"], 1)
        self.assertIn("toContainText", res["playwrightCode"])

    def test_agentic_runner_blocks_mutation_in_production(self):
        model = NvidiaModel()
        scripted_responses = [
            LLMResponse(
                content="",
                provider="gemini",
                model="gemini-2.5-flash",
                tool_calls=[ToolCall(id="c1", name="api_request", arguments={"method": "POST", "url": f"{BASE_URL}/api/orders", "body": {}})],
            ),
        ]
        with patch.object(model, "is_configured", return_value=True), patch.object(
            model, "chat_with_tools", side_effect=scripted_responses
        ):
            res = run_agentic_test_case(
                base_url=BASE_URL,
                allowed_hosts=["127.0.0.1"],
                case_id="AG-PROD-1",
                test_goal="Không được tạo đơn trên Production",
                environment_type="PRODUCTION",
                allow_mutations=False,
                model=model,
                max_steps=4,
            )
        self.assertEqual(res["status"], "BLOCKED")
        self.assertEqual(res["blockReasonType"], "MUTATION_BLOCKED_IN_PRODUCTION")

    def test_state_aware_orchestrator_prefers_llm_intent_router_before_keywords(self):
        model = NvidiaModel()
        with patch.object(model, "is_configured", return_value=True), patch.object(
            model,
            "generate",
            return_value={"action": "TRIAGE_FAILURES_AND_FIX_PROMPT", "mode": "ALL", "enableLoadProbe": False},
        ) as mock_gen:
            # Message contains "chạy lại" keyword, but LLM intent router says TRIAGE_FAILURES_AND_FIX_PROMPT
            action = _classify_agent_action(
                message="Phân tích nguyên nhân sau khi chạy lại hôm qua",
                card_action=None,
                has_new_attachments=False,
                project_state={"baseUrl": BASE_URL, "explorationNotes": {"pagesVisited": [{}]}, "onboardingStatus": "READY"},
                latest_run={"totalCases": 5, "findings": [{"id": "F1"}]},
                model=model,
            )
            self.assertEqual(action, "TRIAGE_FAILURES_AND_FIX_PROMPT")
            self.assertTrue(mock_gen.called)
            sent_state = mock_gen.call_args.args[1]
            self.assertEqual(sent_state["lifecycleStage"], "EXECUTED")


if __name__ == "__main__":
    unittest.main()
