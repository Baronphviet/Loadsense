"""Unit tests for Đợt 3: 6-state verdicts, flake re-run confirmation, report synthesis & case investigator."""
from __future__ import annotations

import unittest
from unittest.mock import patch

from app.browser_agent import stream_autonomous_browser_run
from app.case_investigator import investigate_case
from app.model import NvidiaModel
from app.report_synthesizer import synthesize_ai_run_report
from app.verdict_classifier import classify_case_verdict


class _UnconfiguredModel(NvidiaModel):
    def __init__(self) -> None:
        pass

    def is_configured(self) -> bool:
        return False


class _FakeFlakyBridge:
    """Fake PlaywrightSessionBridge where attempt 1 fails click and attempt 2 passes."""

    def __init__(self, fail_second: bool = False) -> None:
        self.fail_second = fail_second
        self.attempts_by_ctx: dict[str, int] = {}
        self.ctx_counter = 0

    def start(self) -> None:
        pass

    def close(self) -> None:
        pass

    def call(self, method: str, params: dict, timeout_s: float = 15.0) -> dict:
        if method == "open_context":
            self.ctx_counter += 1
            self.attempts_by_ctx[params["contextId"]] = self.ctx_counter
            return {"ok": True}
        if method == "set_prior_failed":
            return {"ok": True}
        if method == "execute_step":
            ctx_id = params["contextId"]
            attempt = self.attempts_by_ctx.get(ctx_id, 1)
            step = params["step"]
            kind = step.get("kind")
            if kind == "click" and (attempt == 1 or self.fail_second):
                return {
                    "ok": True,
                    "stepLog": {
                        "stepNumber": params["stepNumber"],
                        "kind": kind,
                        "action": step.get("label", "click"),
                        "status": "FAILED",
                        "durationMs": 50,
                        "detail": "Element temporarily detached during render",
                        "screenshot": "",
                        "currentUrl": "http://localhost:3000/orders",
                    },
                    "grounding": {},
                    "currentUrl": "http://localhost:3000/orders",
                    "mainStatus": 200,
                }
            return {
                "ok": True,
                "stepLog": {
                    "stepNumber": params["stepNumber"],
                    "kind": kind,
                    "action": step.get("label", kind),
                    "status": "PASSED",
                    "durationMs": 20,
                    "detail": "ok",
                    "screenshot": "",
                    "currentUrl": "http://localhost:3000/orders",
                },
                "grounding": {},
                "currentUrl": "http://localhost:3000/orders",
                "mainStatus": 200,
            }
        if method == "flush_and_close_context":
            return {
                "ok": True,
                "mainStatus": 200,
                "finalUrl": "http://localhost:3000/orders",
                "screenshot": "",
                "tracePath": "",
                "dom": {"title": "Orders", "headings": [], "excerpt": "Order confirmed"},
                "exchanges": [],
                "consoleErrors": [],
                "pageErrors": [],
                "failedRequests": [],
                "requestCounts": {},
            }
        return {"ok": True}


class TestSixStateVerdictsAndFlaky(unittest.TestCase):
    def test_classify_all_six_verdict_states(self) -> None:
        tc = {"id": "TC-1", "name": "Test", "category": "FUNCTIONAL", "role": "guest", "targetUrl": "http://localhost:3000/orders"}

        passed = classify_case_verdict(
            test_case=tc, case_ok=True, main_status=200, final_url=tc["targetUrl"],
            step_logs=[{"stepNumber": 1, "status": "PASSED", "action": "assert_text"}],
            strong_assertions_passed=1, requires_strong_assertion=True,
        )
        self.assertEqual(passed["status"], "PASSED")
        self.assertEqual(passed["verdictType"], "PASSED")

        app_bug = classify_case_verdict(
            test_case=tc, case_ok=False, main_status=200, final_url=tc["targetUrl"],
            step_logs=[{"stepNumber": 2, "status": "FAILED", "action": "assert_text", "detail": "Expected OK"}],
        )
        self.assertEqual(app_bug["status"], "FAILED")
        self.assertEqual(app_bug["verdictType"], "APP_BUG")

        test_err = classify_case_verdict(
            test_case=tc, case_ok=False, main_status=200, final_url=tc["targetUrl"],
            step_logs=[{"stepNumber": 1, "status": "FAILED", "errorCode": "UNSUPPORTED_STEP_KIND", "detail": "bad step"}],
        )
        self.assertEqual(test_err["status"], "TEST_ERROR")
        self.assertEqual(test_err["verdictType"], "TEST_ERROR")

        blocked = classify_case_verdict(
            test_case={**tc, "role": "admin"}, case_ok=False, main_status=401, final_url="http://localhost:3000/login",
            step_logs=[{"stepNumber": 1, "status": "FAILED", "action": "goto", "detail": "redirected"}],
            auth_bootstrap_failed=True,
        )
        self.assertEqual(blocked["status"], "BLOCKED")
        self.assertEqual(blocked["verdictType"], "BLOCKED")
        self.assertEqual(blocked["reason"], "redirected")

        inconclusive = classify_case_verdict(
            test_case=tc, case_ok=True, main_status=200, final_url=tc["targetUrl"],
            step_logs=[{"stepNumber": 1, "status": "PASSED", "action": "goto"}],
            strong_assertions_passed=0, requires_strong_assertion=True,
        )
        self.assertEqual(inconclusive["status"], "INCONCLUSIVE")
        self.assertEqual(inconclusive["verdictType"], "INCONCLUSIVE")

        flaky = classify_case_verdict(
            test_case=tc, case_ok=True, main_status=200, final_url=tc["targetUrl"],
            step_logs=[{"stepNumber": 1, "status": "PASSED", "action": "click"}],
            flaky_confirmed=True,
        )
        self.assertEqual(flaky["status"], "FLAKY")
        self.assertEqual(flaky["verdictType"], "FLAKY")

    def test_report_synthesizer_verdict_counts_and_readiness_lock(self) -> None:
        use_cases = [
            {
                "useCase": "Orders",
                "slug": "UC1",
                "testCases": [
                    {"id": "TC-1", "name": "ok", "status": "PASSED"},
                    {"id": "TC-2", "name": "flaky", "status": "FLAKY"},
                    {"id": "TC-3", "name": "inc", "status": "INCONCLUSIVE"},
                    {"id": "TC-4", "name": "err", "status": "TEST_ERROR"},
                    {"id": "TC-5", "name": "blk", "status": "BLOCKED"},
                ],
            }
        ]
        report = synthesize_ai_run_report(
            target_url="http://localhost:3000",
            use_cases=use_cases,
            findings=[],
            model=_UnconfiguredModel(),
        )
        self.assertEqual(report["flakyCases"], 1)
        self.assertEqual(report["inconclusiveCases"], 1)
        self.assertEqual(report["testErrorCases"], 1)
        self.assertEqual(report["blockedCases"], 1)
        self.assertEqual(
            report["verdictCounts"],
            {"PASSED": 1, "APP_BUG": 0, "TEST_ERROR": 1, "BLOCKED": 1, "INCONCLUSIVE": 1, "FLAKY": 1},
        )
        self.assertEqual(report["releaseReadiness"], "INCOMPLETE")

    def test_case_investigator_handles_flaky_test_error_inconclusive(self) -> None:
        for st, expected_cat in (
            ("FLAKY", "FLAKY_TEST"),
            ("TEST_ERROR", "TEST_SCRIPT_ERROR"),
            ("INCONCLUSIVE", "INSUFFICIENT_ASSERTION"),
        ):
            res = investigate_case(
                {"caseId": "TC-9", "name": "Check", "status": st, "targetUrl": "http://localhost:3000", "mode": "ALL"},
                model=_UnconfiguredModel(),
            )
            self.assertEqual(res["causeCategory"], expected_cat)

    def test_browser_agent_flake_retry_confirmation(self) -> None:
        planned = [
            {
                "useCase": "Orders",
                "slug": "UC1",
                "testCases": [
                    {
                        "id": "TC-FLK",
                        "name": "Submit order",
                        "category": "FUNCTIONAL",
                        "requirementCode": "REQ-001",
                        "targetUrl": "http://localhost:3000/orders",
                        "actionSteps": [
                            {"kind": "goto", "url": "http://localhost:3000/orders", "label": "Open orders"},
                            {"kind": "click", "selector": "#btn", "label": "Click button"},
                            {"kind": "assert_text", "value": "Order confirmed", "label": "Assert confirmation"},
                        ],
                    }
                ],
            }
        ]

        # retry_flaky=True and attempt 2 passes -> FLAKY
        with patch("app.browser_agent.PlaywrightSessionBridge", side_effect=lambda: _FakeFlakyBridge(fail_second=False)):
            events = list(stream_autonomous_browser_run(
                target_url="http://localhost:3000",
                planned_cases=planned,
                model=_UnconfiguredModel(),
                retry_flaky=True,
                concurrency=1,
            ))
        finished = next(e["testCase"] for e in events if e["type"] == "CASE_FINISHED")
        self.assertEqual(finished["status"], "FLAKY")
        self.assertEqual(finished["verdictType"], "FLAKY")
        self.assertEqual(finished["requirementCode"], "REQ-001")
        self.assertTrue(finished["retryAttempted"])

        # retry_flaky=False -> stays FAILED
        with patch("app.browser_agent.PlaywrightSessionBridge", side_effect=lambda: _FakeFlakyBridge(fail_second=False)):
            events_no_retry = list(stream_autonomous_browser_run(
                target_url="http://localhost:3000",
                planned_cases=planned,
                model=_UnconfiguredModel(),
                retry_flaky=False,
                concurrency=1,
            ))
        finished_nr = next(e["testCase"] for e in events_no_retry if e["type"] == "CASE_FINISHED")
        self.assertEqual(finished_nr["status"], "FAILED")
        self.assertFalse(finished_nr["retryAttempted"])

        # retry_flaky=True and attempt 2 ALSO fails -> stays FAILED
        with patch("app.browser_agent.PlaywrightSessionBridge", side_effect=lambda: _FakeFlakyBridge(fail_second=True)):
            events_both_fail = list(stream_autonomous_browser_run(
                target_url="http://localhost:3000",
                planned_cases=planned,
                model=_UnconfiguredModel(),
                retry_flaky=True,
                concurrency=1,
            ))
        finished_bf = next(e["testCase"] for e in events_both_fail if e["type"] == "CASE_FINISHED")
        self.assertEqual(finished_bf["status"], "FAILED")
        self.assertTrue(finished_bf["retryAttempted"])


if __name__ == "__main__":
    unittest.main()
