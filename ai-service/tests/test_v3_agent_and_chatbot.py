import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import main
from app.doc_chatbot import DocKnowledgeBase
from app.github_context import fetch_github_code_summary, parse_github_repo_url
from app.model import NvidiaModel, _extract_json_payload
from app.project_agent import handle_project_agent_chat
from app.project_planner import generate_dynamic_test_plan, refine_test_plan
from app.report_synthesizer import synthesize_ai_run_report
from app.schemas import ExplainSuiteCaseRequest


class V3AgentAndChatbotTest(unittest.TestCase):
    def test_extract_json_payload_handles_fences_and_think_tags(self):
        raw = "<think>reasoning here</think>\nHere is JSON:\n```json\n{\"answer\": \"Xin chào\", \"citedArticleIds\": []}\n```"
        parsed = _extract_json_payload(raw)
        self.assertEqual(parsed["answer"], "Xin chào")
        self.assertEqual(parsed["citedArticleIds"], [])

    def test_doc_chatbot_never_spams_docs_on_greetings_or_thanks_or_oos(self):
        kb = DocKnowledgeBase()
        self.assertGreaterEqual(len(kb.articles), 22)

        for phrase in ("hi", "Hi!", "hello", "Xin chào bạn", "Cảm ơn nhiều nhé", "ok"):
            res = kb.answer_question(phrase, [], NvidiaModel())
            self.assertEqual(res["citations"], [], f"Unexpected citations for greeting '{phrase}'")
            self.assertNotIn("công tắc", res["answer"].lower())

        oos = kb.answer_question("Hôm nay thời tiết Hà Nội thế nào và cách nấu phở bò?", [], NvidiaModel())
        self.assertEqual(oos["citations"], [])
        self.assertEqual(oos["intent"], "OUT_OF_SCOPE")

    @patch.dict("os.environ", {"NVIDIA_API_KEY": "test-key"})
    @patch.object(NvidiaModel, "generate")
    def test_doc_chatbot_qa_respects_threshold_and_llm_citations(self, mock_gen):
        kb = DocKnowledgeBase()
        mock_gen.return_value = {
            "answer": "Bạn bấm nút + trong khung chat Project Agent để gắn GitHub repo và nhập PAT vào Secret Card.",
            "citedArticleIds": ["project-agent-quickstart"],
        }
        res = kb.answer_question("Làm sao kết nối GitHub private repo bằng PAT?", [], NvidiaModel())
        self.assertEqual(res["mode"], "rag_llm")
        self.assertEqual(len(res["citations"]), 1)
        self.assertEqual(res["citations"][0]["articleId"], "project-agent-quickstart")

    def test_github_context_parses_url_and_never_leaks_pat(self):
        owner, repo, br = parse_github_repo_url("https://github.com/TestSprite/testsprite-cli/tree/main")
        self.assertEqual((owner, repo, br), ("TestSprite", "testsprite-cli", "main"))

        with patch("app.github_context.requests.get") as mock_get:
            meta = unittest.mock.Mock(status_code=200)
            meta.json.return_value = {"default_branch": "main", "private": True, "description": "App", "language": "TypeScript"}
            tree = unittest.mock.Mock(status_code=200)
            tree.json.return_value = {"tree": [{"type": "blob", "path": "package.json"}, {"type": "blob", "path": "src/routes/auth.ts"}]}
            pkg = unittest.mock.Mock(status_code=200)
            import base64
            pkg.json.return_value = {"content": base64.b64encode(b'{"dependencies":{"react":"18.0.0"}}').decode()}
            auth_f = unittest.mock.Mock(status_code=200)
            auth_f.json.return_value = {"content": base64.b64encode(b"app.post('/api/admin/users', hasRole('ADMIN'))").decode()}
            mock_get.side_effect = [meta, tree, pkg, auth_f]

            secret_pat = "ghp_superSecretPat1234567890"
            summary = fetch_github_code_summary("https://github.com/org/private-app", github_token=secret_pat)
            self.assertTrue(summary["connected"])
            self.assertIn("React", summary["frameworks"])
            self.assertIn("/api/admin/users", summary["detectedApis"])
            self.assertNotIn(secret_pat, json.dumps(summary))

    def test_dynamic_plan_and_chat_refinement_diff(self):
        notes = {
            "appOverview": "Shop App",
            "pagesVisited": [{"url": "http://localhost:3000/", "path": "/", "depth": 0, "forms": [{"method": "POST", "action": "/api/login", "inputs": [{"selector": "#email", "name": "email", "type": "email"}]}]}],
            "formsFound": [{"page": "/", "method": "POST", "action": "/api/login", "inputCount": 1}],
            "authGates": ["/admin"],
            "detectedRoles": ["guest", "admin"],
            "whatCountsAsCorrect": ["HTTP < 400"],
        }
        crawl_data = {"ok": True, "pages": notes["pagesVisited"]}
        spec, groups, diff = generate_dynamic_test_plan(
            base_url="http://localhost:3000/",
            crawl_data=crawl_data,
            exploration_notes=notes,
            code_summary={},
            docs_context="",
            clarification_qa=[],
            auth_roles=[{"roleName": "admin", "loginUrl": "http://localhost:3000/login", "username": "a", "password": "p"}],
            prompt_scope="",
            model=NvidiaModel(),
        )
        self.assertGreaterEqual(diff["addedCount"], 2)
        self.assertTrue(any(tc.get("role") == "admin" for g in groups for tc in g["testCases"]))

        refined, ref_diff, msg = refine_test_plan(
            base_url="http://localhost:3000/",
            current_groups=groups,
            normalized_spec=spec,
            exploration_notes=notes,
            user_feedback="Thêm 1 test case kiểm tra phân quyền admin không bị truy cập trái phép",
            auth_roles=[],
            model=NvidiaModel(),
        )
        self.assertEqual(ref_diff["addedCount"], 1)
        self.assertTrue(len(msg) > 5)

    @patch("app.project_agent._crawl_target")
    def test_project_agent_chat_full_flow_cards(self, mock_crawl):
        mock_crawl.return_value = {
            "ok": True,
            "rootDom": {"title": "Shop App"},
            "pages": [{"path": "/", "finalUrl": "http://localhost:3000/", "url": "http://localhost:3000/", "depth": 0, "status": 200, "forms": [], "buttons": [], "searchInputs": [], "exchanges": []}],
        }
        # 1) Attachment / URL triggers CLARIFICATION card
        r1 = handle_project_agent_chat({
            "message": "Kiểm thử http://localhost:3000/",
            "attachments": {"targetUrl": "http://localhost:3000/"},
            "projectState": {},
        }, model=NvidiaModel())
        self.assertEqual(r1["actionType"], "SETUP_AND_RECON")
        self.assertEqual(r1["cardType"], "CLARIFICATION")

        # 2) Generate plan triggers PLAN_DIFF card
        r2 = handle_project_agent_chat({
            "cardAction": {"type": "EXPLORE_AND_GENERATE_PLAN"},
            "projectState": {**r1["updatedState"], "baseUrl": "http://localhost:3000/"},
        }, model=NvidiaModel())
        self.assertEqual(r2["cardType"], "PLAN_DIFF")
        self.assertGreater(r2["cardPayload"]["diff"]["totalCases"], 0)

        # 3) Refine plan by chat
        r3 = handle_project_agent_chat({
            "message": "Thêm 1 case kiểm tra biên giỏ hàng",
            "projectState": {**r1["updatedState"], **r2["updatedState"], "baseUrl": "http://localhost:3000/"},
        }, model=NvidiaModel())
        self.assertEqual(r3["actionType"], "MODIFY_PLAN_BY_CHAT")
        self.assertEqual(r3["cardType"], "PLAN_DIFF")
        self.assertEqual(r3["cardPayload"]["diff"]["addedCount"], 1)

        # 4) Execute trigger
        r4 = handle_project_agent_chat({
            "cardAction": {"type": "EXECUTE_TESTS", "mode": "ALL", "enableLoadProbe": True, "loadProbeLevel": "QUICK"},
            "projectState": {**r1["updatedState"], **r3["updatedState"], "baseUrl": "http://localhost:3000/"},
        }, model=NvidiaModel())
        self.assertIsNotNone(r4["triggerRun"])
        self.assertTrue(r4["triggerRun"]["enableLoadProbe"])

    @patch("app.project_agent._crawl_target")
    def test_project_agent_greetings_never_crawl_and_slash_commands(self, mock_crawl):
        mock_crawl.return_value = {
            "ok": True,
            "rootDom": {"title": "Portal"},
            "pages": [{"path": "/", "finalUrl": "http://localhost:3000/", "url": "http://localhost:3000/", "depth": 0, "status": 200, "forms": [], "buttons": [], "searchInputs": [], "exchanges": []}],
        }
        # Greeting on a brand new DRAFT project with no explorationNotes must NEVER trigger Chromium crawl
        for greet in ("xin chào", "hi", "chào bạn", "cảm ơn"):
            rg = handle_project_agent_chat({
                "message": greet,
                "projectState": {"baseUrl": "http://localhost:3000/", "onboardingStatus": "DRAFT"},
            }, model=NvidiaModel())
            self.assertEqual(rg["actionType"], "PROJECT_QA_CONVERSATION")
            self.assertIsNone(rg["cardType"])
        mock_crawl.assert_not_called()

        # CONFIRM_SETUP_AND_EXPLORE runs crawl + explorationNotes + dynamic plan in one pass
        r_conf = handle_project_agent_chat({
            "cardAction": {"type": "CONFIRM_SETUP_AND_EXPLORE"},
            "projectState": {"baseUrl": "http://localhost:3000/", "onboardingStatus": "DRAFT"},
        }, model=NvidiaModel())
        self.assertEqual(r_conf["actionType"], "CONFIRM_SETUP_AND_EXPLORE")
        self.assertEqual(r_conf["cardType"], "PLAN_DIFF")
        self.assertTrue(r_conf["updatedState"].get("explorationNotes"))
        self.assertTrue(r_conf["updatedState"].get("proposedPlan"))
        mock_crawl.assert_called_once()

        # Slash commands /setup, /run, /failures
        rs = handle_project_agent_chat({"message": "/setup", "projectState": {"baseUrl": "http://localhost:3000/"}}, model=NvidiaModel())
        self.assertEqual(rs["actionType"], "PROPOSE_SETUP")
        rr = handle_project_agent_chat({"message": "/run", "projectState": {"baseUrl": "http://localhost:3000/", "committedCases": r_conf["updatedState"]["proposedPlan"]}}, model=NvidiaModel())
        self.assertEqual(rr["actionType"], "EXECUTE_TESTS")
        self.assertIsNotNone(rr["triggerRun"])
        rf = handle_project_agent_chat({"message": "/failures", "projectState": {"baseUrl": "http://localhost:3000/"}}, model=NvidiaModel())
        self.assertEqual(rf["actionType"], "TRIAGE_FAILURES_AND_FIX_PROMPT")

    def test_report_synthesizer_and_explain_suite_case_schema(self):
        rep = synthesize_ai_run_report(
            target_url="http://localhost:3000/",
            use_cases=[{
                "useCase": "UC01",
                "testCases": [
                    {"id": "CORE-001", "name": "Login Submit", "status": "FAILED", "failureSummary": "HTTP 400"},
                    {"id": "CORE-002", "name": "Home Render", "status": "PASSED"},
                    {"id": "CORE-003", "name": "Nav Menu", "status": "PASSED"},
                ],
            }],
            findings=[{"findingId": "FND-001", "caseId": "CORE-001", "ruleId": "HTTP_400_BAD_REQUEST", "domain": "HTTP_CONTRACT", "severity": "HIGH", "title": "HTTP 400", "endpointOrSelector": "/api/login", "httpStatus": 400, "impact": "Lỗi", "concreteFix": "Sửa validation", "agentFixPrompt": "Fix /api/login"}],
            model=NvidiaModel(),
        )
        self.assertEqual(rep["releaseReadiness"], "NEEDS_FIX")
        self.assertEqual(len(rep["issueClusters"]), 1)
        self.assertIn("Fix /api/login", rep["masterFixPrompt"])

        req = ExplainSuiteCaseRequest(
            caseId="CORE-001",
            name="Home",
            httpMethod="GET",
            targetUrl="http://localhost:3000/",
            status="FAILED",
            httpStatus=400,
            findings=[{"findingId": "FND-001"}],
        )
        self.assertEqual(req.name, "Home")


if __name__ == "__main__":
    unittest.main()
