"""Tests for V2 ISTQB Test Designer and Deterministic Playwright Compiler."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.context_engine import ContextIndex
from app.requirement_analyst import extract_requirements
from app.test_compiler import compile_test_case, compile_test_suite
from app.test_designer import design_istqb_test_plan

ROOT = Path(__file__).resolve().parents[2]
PRD_PATH = ROOT / "benchmark" / "target-app" / "prd.vi.md"
OPENAPI_PATH = ROOT / "benchmark" / "target-app" / "openapi.json"


class V2IstqbDesignerAndCompilerTest(unittest.TestCase):
    def test_designer_separates_plan_and_cases_with_100pct_req_coverage(self):
        prd_text = PRD_PATH.read_text(encoding="utf-8")
        openapi_text = OPENAPI_PATH.read_text(encoding="utf-8")
        reqs = extract_requirements(docs_context=prd_text, openapi_spec=openapi_text)["requirements"]
        ctx = ContextIndex()
        ctx.add_markdown(prd_text, "PRD")
        ctx.add_openapi(openapi_text, "OpenAPI")

        designed = design_istqb_test_plan(
            base_url="http://127.0.0.1:4199",
            requirements=reqs,
            state_graph=None,
            context_index=ctx,
        )
        plan = designed["testPlan"]
        self.assertEqual(len(plan["inScopeReqCodes"]), 12)
        self.assertIn("BVA", plan["techniquesApplied"])
        self.assertIn("RBAC", plan["techniquesApplied"])
        self.assertIn("STATE_TRANSITION", plan["techniquesApplied"])
        self.assertIn("DECISION_TABLE", plan["techniquesApplied"])
        self.assertEqual(designed["compilation"]["executableRatePct"], 100.0)
        self.assertEqual(designed["compilation"]["errors"], [])
        self.assertGreaterEqual(designed["compilation"]["strongAssertionCount"], 12)

    def test_compiler_prefers_accessible_locators_and_flags_invalid_steps(self):
        ok_tc = {
            "id": "REQ-001-TC1",
            "requirementCode": "REQ-001",
            "name": "Click save",
            "actionSteps": [
                {"kind": "goto", "url": "http://127.0.0.1:4199/profile"},
                {"kind": "fill", "descriptor": {"label": "Họ và tên"}, "value": "An"},
                {"kind": "click", "descriptor": {"role": "button", "name": "Lưu hồ sơ"}},
                {"kind": "assert_text", "value": "Đã lưu hồ sơ"},
            ],
        }
        res = compile_test_case(ok_tc, "http://127.0.0.1:4199")
        self.assertTrue(res["ok"])
        self.assertTrue(res["hasStrongAssertion"])
        self.assertIn("page.getByLabel", res["playwrightCode"])
        self.assertIn("page.getByRole(\"button\"", res["playwrightCode"])
        self.assertIn("toContainText", res["playwrightCode"])

        bad_tc = {
            "id": "BAD-001",
            "name": "Has unknown step",
            "actionSteps": [{"kind": "fly_to_mars", "label": "Boom"}],
        }
        bad_res = compile_test_suite([{"useCase": "Bad", "slug": "BAD", "testCases": [bad_tc]}], "http://127.0.0.1:4199")
        self.assertEqual(bad_res["executableRatePct"], 0.0)
        self.assertEqual(len(bad_res["errors"]), 1)
        self.assertIn("INVALID DSL STEP", bad_res["specBundle"])


if __name__ == "__main__":
    unittest.main()
