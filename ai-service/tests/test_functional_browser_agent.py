import unittest
from unittest.mock import patch

from app.functional_browser_agent import stream_functional_browser_run


class FunctionalBrowserAgentTest(unittest.TestCase):
    @patch("app.functional_browser_agent.run_playwright")
    def test_runs_only_supported_functional_cases_from_an_applied_plan(self, worker):
        url = "https://shop.example/catalog"
        worker.return_value = iter([
            {"event": "case_started", "caseId": "browse"},
            {"event": "case_done", "caseId": "browse", "result": {
                "ok": True, "status": 200, "finalUrl": url, "latencyMs": 23,
                "stepLogs": [{"stepNumber": 2, "action": "Check heading", "status": "PASSED",
                              "durationMs": 5, "detail": "Heading visible"}],
            }},
            {"event": "batch_done", "ok": True, "total": 1},
        ])
        events = list(stream_functional_browser_run(
            target_url=url,
            allowed_hosts=["shop.example"],
            planned_cases=[{"useCase": "Catalog", "slug": "CAT", "testCases": [
                {"id": "browse", "category": "FUNCTIONAL", "targetUrl": url, "actionSteps": [
                    {"kind": "goto", "url": url}, {"kind": "assert_visible", "selector": "h1"},
                ]},
                {"id": "audit", "category": "SECURITY", "targetUrl": url},
                {"id": "submit", "category": "FUNCTIONAL", "targetUrl": url, "actionSteps": [
                    {"kind": "fill", "selector": "input", "value": "Example"},
                    {"kind": "press", "value": "Enter"},
                ]},
                {"id": "offsite", "category": "FUNCTIONAL", "targetUrl": "https://other.example/catalog"},
            ]}],
        ))

        worker.assert_called_once()
        command = worker.call_args.args[0]
        self.assertEqual([case["id"] for case in command["cases"]], ["browse"])
        self.assertEqual([step["kind"] for step in command["cases"][0]["steps"]], ["goto", "assert_visible"])
        self.assertNotIn("authProfiles", command)
        self.assertNotIn("FINDING_DETECTED", [event["type"] for event in events])
        summary = events[-1]
        self.assertEqual(summary["type"], "RUN_SUMMARY")
        self.assertEqual(summary["findings"], [])
        self.assertEqual({case["id"]: case["status"] for case in summary["useCases"][0]["testCases"]}, {
            "browse": "PASSED", "audit": "SKIPPED", "submit": "SKIPPED", "offsite": "SKIPPED",
        })

    @patch("app.functional_browser_agent.run_playwright")
    def test_missing_worker_result_does_not_produce_run_summary(self, worker):
        worker.return_value = iter([{"event": "batch_done", "ok": True, "total": 1}])
        events = list(stream_functional_browser_run(
            target_url="https://shop.example/",
            allowed_hosts=["shop.example"],
            planned_cases=[{"testCases": [{"id": "home"}]}],
        ))
        self.assertEqual(events[-1]["type"], "RUN_ERROR")
        self.assertNotIn("RUN_SUMMARY", [event["type"] for event in events])
