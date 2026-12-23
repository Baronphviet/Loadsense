"""Unit tests for Thesis Milestone 1:
- Explore-First + Login Wall AUTH_CHOICE & AUTO_SIGNUP_AND_LOGIN
- Deep 3–17 step planning (no empty-form junk cases)
- 3-State Verdict Classification (PASSED / BLOCKED / FAILED)
- Cross-Run Case Registry (skip PASSED, reuse BLOCKED/FAILED)
"""
from __future__ import annotations

import unittest
from unittest.mock import patch

from app.authoring_gates import evaluate_authoring_gates
from app.model import NvidiaModel
from app.project_agent import handle_project_agent_chat
from app.project_planner import filter_and_reuse_project_cases, generate_dynamic_test_plan
from app.verdict_classifier import classify_case_verdict


class ThesisMilestone1Test(unittest.TestCase):
    @patch("app.project_agent._crawl_target")
    def test_explore_first_auth_wall_choice_and_auto_signup(self, mock_crawl):
        mock_crawl.return_value = {
            "ok": True,
            "rootScreenshot": "data:image/jpeg;base64,/9j/4AAQ",
            "rootDom": {"title": "KMAgram Login"},
            "authWall": {
                "detected": True,
                "loginUrl": "http://127.0.0.1:4000/login",
                "hasPasswordForm": True,
                "signupCandidates": [{"text": "Đăng ký", "href": "http://127.0.0.1:4000/register"}],
            },
            "walkthroughSteps": [
                {"stepNumber": 1, "actionLabel": "Mở trang đích ban đầu", "url": "http://127.0.0.1:4000/login", "title": "Login", "screenshot": "data:image/jpeg;base64,/9j/4AAQ"},
            ],
            "pages": [{
                "path": "/login",
                "finalUrl": "http://127.0.0.1:4000/login",
                "url": "http://127.0.0.1:4000/login",
                "depth": 0,
                "status": 200,
                "hasPasswordInput": True,
                "forms": [],
                "buttons": [],
                "searchInputs": [],
                "exchanges": [],
            }],
        }
        res = handle_project_agent_chat({
            "cardAction": {"type": "CONFIRM_SETUP_AND_EXPLORE"},
            "projectState": {"baseUrl": "http://127.0.0.1:4000/", "onboardingStatus": "DRAFT"},
        }, model=NvidiaModel())
        self.assertEqual(res["actionType"], "AUTH_REQUIRED_CHOICE")
        self.assertEqual(res["cardType"], "AUTH_CHOICE")
        self.assertFalse(res["updatedState"].get("proposedPlan"))
        self.assertTrue(res["updatedState"].get("explorationRecord", {}).get("aiDocMarkdown"))

        with patch("app.project_agent.attempt_auto_signup_and_login") as mock_signup:
            mock_signup.return_value = {
                "ok": True,
                "status": "SUCCESS",
                "account": {"roleName": "user", "loginUrl": "http://127.0.0.1:4000/login", "username": "ls_qa_1", "email": "ls_qa_1@example.com", "password": "StrongPassword!9"},
                "screenshot": "",
            }
            s_res = handle_project_agent_chat({
                "cardAction": {"type": "AUTO_SIGNUP_AND_LOGIN"},
                "projectState": {"baseUrl": "http://127.0.0.1:4000/"},
            }, model=NvidiaModel())
            self.assertEqual(s_res["cardType"], "AUTO_SIGNUP_RESULT")
            self.assertTrue(s_res["updatedState"].get("autoRegisteredAccount"))

            mock_signup.return_value = {
                "ok": False,
                "status": "BLOCKED_CAPTCHA",
                "reason": "Trang có CAPTCHA",
                "screenshot": "data:image/jpeg;base64,/9j/4AAQ",
            }
            fail_res = handle_project_agent_chat({
                "cardAction": {"type": "AUTO_SIGNUP_AND_LOGIN"},
                "projectState": {"baseUrl": "http://127.0.0.1:4000/"},
            }, model=NvidiaModel())
            self.assertEqual(fail_res["cardType"], "AUTO_SIGNUP_RESULT")
            self.assertIsNone(fail_res["updatedState"].get("autoRegisteredAccount"))
            self.assertIn("CAPTCHA", fail_res["assistantMessage"])

    def test_deep_plan_eliminates_empty_form_cases_and_enforces_3_to_17_steps(self):
        crawl_data = {
            "ok": True,
            "rootDom": {"title": "Social App"},
            "pages": [{
                "path": "/posts/new",
                "url": "http://127.0.0.1:4000/posts/new",
                "finalUrl": "http://127.0.0.1:4000/posts/new",
                "depth": 0,
                "status": 200,
                "forms": [{
                    "action": "/api/posts",
                    "method": "POST",
                    "submitSelector": "#publish-btn",
                    "inputs": [
                        {"selector": "#title", "tagName": "input", "type": "text", "name": "title", "label": "Tiêu đề", "required": True},
                        {"selector": "#body", "tagName": "textarea", "type": "textarea", "name": "body", "label": "Nội dung", "required": True},
                        {"selector": "#email", "tagName": "input", "type": "email", "name": "email", "label": "Email liên hệ", "required": True},
                    ],
                }],
                "buttons": [],
                "searchInputs": [],
                "exchanges": [],
            }],
        }
        _, groups, diff = generate_dynamic_test_plan(
            base_url="http://127.0.0.1:4000/",
            crawl_data=crawl_data,
            exploration_notes={"pagesVisited": crawl_data["pages"]},
            code_summary={},
            docs_context="",
            clarification_qa=[],
            auth_roles=[],
            prompt_scope='Đăng bài viết với email "author@example.com"',
            model=NvidiaModel(),
        )
        tcs = [tc for g in groups for tc in g["testCases"]]
        self.assertFalse(any("rỗng" in tc["name"].lower() for tc in tcs))
        happy = next(tc for tc in tcs if tc["id"].startswith("FORM-001"))
        self.assertGreaterEqual(len(happy["actionSteps"]), 3)
        self.assertLessEqual(len(happy["actionSteps"]), 17)
        self.assertTrue(any(s.get("value") == "author@example.com" for s in happy["actionSteps"]))
        self.assertIn("stepDepth", diff["gateReport"]["gates"])

        # Gate 4 trims cases > 17 steps
        huge_case = [{
            "useCase": "UC",
            "slug": "UC",
            "testCases": [{
                "id": "LONG-1",
                "category": "FUNCTIONAL",
                "targetUrl": "http://127.0.0.1:4000/",
                "actionSteps": [{"kind": "wait_for", "label": f"S{i}"} for i in range(25)] + [{"kind": "assert_no_http_5xx", "label": "ok"}],
            }],
        }]
        cleaned, rep = evaluate_authoring_gates("", huge_case)
        self.assertEqual(len(cleaned[0]["testCases"][0]["actionSteps"]), 17)
        self.assertEqual(rep["gates"]["stepDepth"]["trimmedCount"], 1)

    def test_verdict_classifier_distinguishes_passed_blocked_failed(self):
        tc_func = {"id": "TC-1", "role": "user", "category": "FUNCTIONAL", "targetUrl": "http://app/dashboard"}
        self.assertEqual(
            classify_case_verdict(test_case=tc_func, case_ok=True, main_status=200, final_url="http://app/dashboard", step_logs=[])["status"],
            "PASSED",
        )
        # Redirect to login wall on non-RBAC functional test -> BLOCKED
        v_login = classify_case_verdict(
            test_case=tc_func,
            case_ok=False,
            main_status=200,
            final_url="http://app/login",
            step_logs=[{"stepNumber": 1, "action": "Open dashboard", "status": "PASSED", "detail": ""}, {"stepNumber": 2, "action": "Fill post", "status": "FAILED", "detail": "not found"}],
        )
        self.assertEqual(v_login["status"], "BLOCKED")
        self.assertEqual(v_login["blockReasonType"], "SIGN_IN_BLOCKED")

        # Network unreachable on step 1 -> BLOCKED
        v_net = classify_case_verdict(
            test_case=tc_func,
            case_ok=False,
            main_status=503,
            final_url="http://app/dashboard",
            step_logs=[{"stepNumber": 1, "action": "Open", "status": "FAILED", "detail": "net::ERR_CONNECTION_REFUSED"}],
        )
        self.assertEqual(v_net["status"], "BLOCKED")

        # Genuine assertion failure on feature page -> FAILED
        v_fail = classify_case_verdict(
            test_case=tc_func,
            case_ok=False,
            main_status=500,
            final_url="http://app/dashboard",
            step_logs=[
                {"stepNumber": 1, "action": "Open", "status": "PASSED", "detail": ""},
                {"stepNumber": 2, "action": "Submit", "status": "PASSED", "detail": ""},
                {"stepNumber": 3, "action": "Assert text", "status": "FAILED", "detail": "Không thấy thông báo"},
            ],
        )
        self.assertEqual(v_fail["status"], "FAILED")

    def test_cross_run_case_registry_skips_passed_and_reuses_blocked_or_failed(self):
        new_groups = [{
            "useCase": "UC-01",
            "slug": "UC01",
            "testCases": [
                {"id": "TC-PASS", "name": "Home OK", "targetUrl": "http://app/", "actionSteps": []},
                {"id": "TC-NEW", "name": "Profile Edit", "targetUrl": "http://app/profile", "actionSteps": []},
            ],
        }]
        registry = [
            {"id": "TC-PASS", "name": "Home OK", "targetUrl": "http://app/", "status": "PASSED", "testCase": {"id": "TC-PASS"}},
            {"id": "TC-BLK", "name": "Create Post", "targetUrl": "http://app/posts", "status": "BLOCKED", "testCase": {"id": "TC-BLK", "name": "Create Post", "targetUrl": "http://app/posts", "actionSteps": []}},
        ]
        out, meta = filter_and_reuse_project_cases(groups=new_groups, case_registry=registry, prompt_scope="Chạy tiếp các case blocked")
        ids = [tc["id"] for g in out for tc in g["testCases"]]
        self.assertNotIn("TC-PASS", ids)
        self.assertIn("TC-BLK", ids)
        self.assertIn("TC-NEW", ids)
        self.assertEqual(meta["skippedPassed"], 1)
        self.assertEqual(meta["reusedCount"], 1)


if __name__ == "__main__":
    unittest.main()
