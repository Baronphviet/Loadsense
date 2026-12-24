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
    @patch("app.project_agent._crawl_target")
    def test_project_credentials_reach_browser_and_block_plan_on_login_failure(self, mock_crawl):
        credentials = [{"roleName": "account-one", "username": "tester@example.test", "password": "SecretForTest!"}]
        mock_crawl.return_value = {"ok": False, "error": "Không tìm thấy ô nhập username/password trên trang đăng nhập."}
        result = handle_project_agent_chat({
            "cardAction": {"type": "CONFIRM_SETUP_AND_EXPLORE", "generatePlanNow": True},
            "projectState": {"baseUrl": "http://localhost:3000/", "onboardingStatus": "DRAFT", "authRoles": credentials},
        }, model=NvidiaModel())
        self.assertEqual(mock_crawl.call_args.kwargs["auth_roles"], credentials)
        self.assertEqual(result["actionType"], "AUTH_REQUIRED_CHOICE")
        self.assertIn("Không thể truy cập trình duyệt tới `http://localhost:3000/`", result["assistantMessage"])
        self.assertIn("Không tìm thấy ô nhập username/password", result["assistantMessage"])
        self.assertIsNone(result["triggerRun"])
        self.assertNotIn("SecretForTest!", json.dumps(result))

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
            import io
            import tarfile
            meta = unittest.mock.Mock(status_code=200, headers={"X-RateLimit-Remaining": "4999"})
            meta.json.return_value = {"default_branch": "main", "private": True, "description": "App", "language": "TypeScript"}
            commit = unittest.mock.Mock(status_code=200, headers={"X-RateLimit-Remaining": "4998"})
            commit.json.return_value = {"sha": "abc1234567890", "commit": {"message": "feat: add auth"}}
            buf = io.BytesIO()
            with tarfile.open(fileobj=buf, mode="w:gz") as tf:
                for rel, content in [
                    ("package.json", b'{"dependencies":{"react":"18.0.0"}}'),
                    ("src/routes/auth.ts", b"app.post('/api/admin/users', hasRole('ADMIN'))"),
                ]:
                    ti = tarfile.TarInfo(name=f"org-private-app-abc123/{rel}")
                    ti.size = len(content)
                    tf.addfile(ti, io.BytesIO(content))
            tar_resp = unittest.mock.Mock(status_code=200, headers={"X-RateLimit-Remaining": "4997"})
            tar_resp.iter_content.return_value = [buf.getvalue()]
            tar_resp.close = unittest.mock.Mock()
            mock_get.side_effect = [meta, commit, tar_resp]

            secret_pat = "ghp_superSecretPat1234567890"
            summary = fetch_github_code_summary("https://github.com/org/private-app", github_token=secret_pat)
            self.assertTrue(summary["connected"])
            self.assertIn("React", summary["frameworks"])
            self.assertTrue(any("/api/admin/users" in a for a in summary["detectedApis"]))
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

        # CONFIRM_SETUP_AND_EXPLORE defaults to Explore-First (CLARIFICATION before PLAN_DIFF)
        r_conf = handle_project_agent_chat({
            "cardAction": {"type": "CONFIRM_SETUP_AND_EXPLORE"},
            "projectState": {"baseUrl": "http://localhost:3000/", "onboardingStatus": "DRAFT"},
        }, model=NvidiaModel())
        self.assertEqual(r_conf["actionType"], "SETUP_AND_RECON")
        self.assertEqual(r_conf["cardType"], "CLARIFICATION")
        self.assertTrue(r_conf["updatedState"].get("explorationNotes"))
        self.assertTrue(r_conf["updatedState"].get("explorationRecord"))
        mock_crawl.assert_called_once()

        # When user explicitly passes generatePlanNow=True, it generates PLAN_DIFF immediately
        r_plan = handle_project_agent_chat({
            "cardAction": {"type": "CONFIRM_SETUP_AND_EXPLORE", "generatePlanNow": True},
            "projectState": {"baseUrl": "http://localhost:3000/", "onboardingStatus": "DRAFT"},
        }, model=NvidiaModel())
        self.assertEqual(r_plan["actionType"], "CONFIRM_SETUP_AND_EXPLORE")
        self.assertEqual(r_plan["cardType"], "PLAN_DIFF")
        self.assertTrue(r_plan["updatedState"].get("proposedPlan"))

        # Slash commands /setup, /run, /failures
        rs = handle_project_agent_chat({"message": "/setup", "projectState": {"baseUrl": "http://localhost:3000/"}}, model=NvidiaModel())
        self.assertEqual(rs["actionType"], "PROPOSE_SETUP")
        rr = handle_project_agent_chat({"message": "/run", "projectState": {"baseUrl": "http://localhost:3000/", "committedCases": r_plan["updatedState"]["proposedPlan"]}}, model=NvidiaModel())
        self.assertEqual(rr["actionType"], "EXECUTE_TESTS")
        self.assertIsNotNone(rr["triggerRun"])
        rf = handle_project_agent_chat({"message": "/failures", "projectState": {"baseUrl": "http://localhost:3000/"}}, model=NvidiaModel())
        self.assertEqual(rf["actionType"], "TRIAGE_FAILURES_AND_FIX_PROMPT")

    @patch("app.project_agent._crawl_target")
    def test_beginner_questions_never_crawl_and_draft_url_proposes_setup(self, mock_crawl):
        q1 = handle_project_agent_chat({
            "message": "Mình mới học kiểm thử phần mềm, chạy test có làm hỏng dữ liệu thật không và nên chuẩn bị gì trước?",
            "projectState": {"baseUrl": "", "onboardingStatus": "DRAFT"},
        }, model=NvidiaModel())
        self.assertEqual(q1["actionType"], "PROJECT_QA_CONVERSATION")
        self.assertIsNone(q1["cardType"])
        mock_crawl.assert_not_called()

        q2 = handle_project_agent_chat({
            "message": "Mình mới học test, các assertion trong bước kiểm thử hoạt động thế nào?",
            "projectState": {"baseUrl": "http://localhost:3000/", "onboardingStatus": "DRAFT"},
        }, model=NvidiaModel())
        self.assertEqual(q2["actionType"], "PROJECT_QA_CONVERSATION")
        mock_crawl.assert_not_called()

        prop = handle_project_agent_chat({
            "message": "Mình muốn kiểm thử thử trang http://localhost:3000/ của mình",
            "projectState": {"baseUrl": "", "onboardingStatus": "DRAFT"},
        }, model=NvidiaModel())
        self.assertEqual(prop["actionType"], "PROPOSE_SETUP")
        self.assertEqual(prop["cardType"], "SETUP_PROPOSAL")
        self.assertEqual(prop["updatedState"]["baseUrl"], "http://localhost:3000/")
        mock_crawl.assert_not_called()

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

    @patch.dict("os.environ", {"NVIDIA_API_KEY": "test-key"})
    @patch.object(NvidiaModel, "generate")
    def test_spa_standalone_inputs_plan_replace_routing_and_ready_invariant(self, mock_gen):
        # 1) Standalone SPA inputs (like TodoMVC .new-todo) produce 2 interactive cases offline when requested
        mock_gen.side_effect = RuntimeError("timeout")
        crawl_data = {
            "ok": True,
            "rootDom": {"title": "React • TodoMVC"},
            "pages": [{
                "url": "https://demo.playwright.dev/todomvc/#/",
                "finalUrl": "https://demo.playwright.dev/todomvc/#/",
                "path": "/todomvc/",
                "depth": 0,
                "status": 200,
                "forms": [],
                "buttons": [],
                "searchInputs": [],
                "standaloneInputs": [{"selector": "input.new-todo", "type": "text", "placeholder": "What needs to be done?"}],
                "exchanges": [],
            }],
        }
        from app.project_planner import build_exploration_notes
        notes = build_exploration_notes("https://demo.playwright.dev/todomvc/#/", crawl_data, {})
        self.assertEqual(len(notes["standaloneInputs"]), 1)

        _, groups, diff = generate_dynamic_test_plan(
            base_url="https://demo.playwright.dev/todomvc/#/",
            crawl_data=crawl_data,
            exploration_notes=notes,
            code_summary={},
            docs_context="",
            clarification_qa=[],
            auth_roles=[],
            prompt_scope="Kiểm thử chỉ tạo đúng 2 test case TodoMVC",
            model=NvidiaModel(),
        )
        all_tcs = [tc for g in groups for tc in g["testCases"]]
        self.assertEqual(len(all_tcs), 2)
        self.assertTrue(any(s.get("kind") == "fill" and s.get("selector") == "input.new-todo" for s in all_tcs[0]["actionSteps"]))

        # 2) Polite plan-replacement prompt routes to MODIFY_PLAN_BY_CHAT even with '?'
        mock_gen.side_effect = None
        mock_gen.return_value = {"assistantMessage": "Đã cập nhật kế hoạch chỉ giữ 2 case.", "useCases": groups}
        res_mod = handle_project_agent_chat({
            "message": "Hãy thay thế kế hoạch hiện tại chỉ giữ 2 test case TodoMVC được không?",
            "projectState": {
                "baseUrl": "https://demo.playwright.dev/todomvc/#/",
                "onboardingStatus": "PLAN_PROPOSED",
                "explorationNotes": notes,
                "proposedPlan": groups,
            },
        }, model=NvidiaModel())
        self.assertEqual(res_mod["actionType"], "MODIFY_PLAN_BY_CHAT")
        self.assertEqual(res_mod["cardType"], "PLAN_DIFF")

        # 3) All PASSED with only MEDIUM/LOW findings forces releaseReadiness == 'READY'
        mock_gen.return_value = {
            "executiveSummary": "Đạt 100%.",
            "releaseReadiness": "NEEDS_FIX",
            "clusterInsights": [],
            "masterFixPrompt": "No urgent fixes",
            "nextRecommendations": ["Keep testing"],
        }
        rep = synthesize_ai_run_report(
            target_url="https://demo.playwright.dev/todomvc/#/",
            use_cases=[{"useCase": "UC01", "testCases": [{"id": "FUNC-001", "name": "Add", "status": "PASSED"}]}],
            findings=[{"findingId": "FND-001", "caseId": "FUNC-001", "ruleId": "SEC_CSP", "domain": "SECURITY", "severity": "MEDIUM", "title": "CSP", "endpointOrSelector": "/", "impact": "x", "concreteFix": "y", "agentFixPrompt": "z"}],
            model=NvidiaModel(),
        )
        self.assertEqual(rep["releaseReadiness"], "READY")

    def test_openrouter_fixes_auditor_planner_and_pw_codegen(self):
        from app.browser_agent import _build_visited_pages, _render_playwright_code
        from app.project_planner import build_exploration_notes
        from app.vulnerability_auditor import VulnerabilityAndDefectAuditor

        # 1) ERR_BLOCKED_BY_CLIENT.Inspector produces 0 findings; third-party fails LOW; same-site fails HIGH; X-Powered-By deduplicates per host
        auditor = VulnerabilityAndDefectAuditor()
        dom_findings = auditor.audit_dom_and_runtime(
            case_id="TC-2",
            page_url="https://openrouter.ai/models",
            page_title="Models | OpenRouter",
            status=200,
            console_errors=["Failed to load resource: net::ERR_BLOCKED_BY_CLIENT.Inspector"],
            page_errors=[],
            failed_requests=[
                {"method": "GET", "url": "https://static.cloudflareinsights.com/beacon.min.js", "resourceType": "script", "failure": "net::ERR_BLOCKED_BY_CLIENT.Inspector"},
                {"method": "GET", "url": "https://t0.gstatic.com/faviconV2?url=https://openrouter.ai", "resourceType": "image", "failure": "net::ERR_FAILED"},
                {"method": "GET", "url": "https://openrouter.ai/api/internal/models", "resourceType": "fetch", "failure": "net::ERR_CONNECTION_RESET"},
            ],
            dom_metrics={},
            request_counts={},
            repro_steps=["1. Open /models"],
        )
        rules = {f["ruleId"]: f for f in dom_findings}
        self.assertNotIn("JS_CONSOLE_ERROR", rules)
        self.assertIn("THIRD_PARTY_ASSET_FAILED", rules)
        self.assertEqual(rules["THIRD_PARTY_ASSET_FAILED"]["severity"], "LOW")
        self.assertEqual(rules["THIRD_PARTY_ASSET_FAILED"]["domain"], "LAYOUT_A11Y")
        self.assertIn("NETWORK_REQUEST_FAILED", rules)
        self.assertEqual(rules["NETWORK_REQUEST_FAILED"]["severity"], "HIGH")
        self.assertEqual(rules["NETWORK_REQUEST_FAILED"]["domain"], "SPA_RUNTIME")

        h1 = auditor.audit_http_exchange(
            case_id="TC-1", method="GET", url="https://openrouter.ai/", resource_type="document",
            status=200, headers={"x-powered-by": "Next.js", "strict-transport-security": "max-age=63072000", "content-security-policy": "default-src 'self'", "x-frame-options": "DENY", "x-content-type-options": "nosniff"},
            body_snippet="<html></html>", request_payload=None, repro_steps=["1. Open /"],
        )
        h2 = auditor.audit_http_exchange(
            case_id="TC-2", method="GET", url="https://openrouter.ai/models", resource_type="document",
            status=200, headers={"x-powered-by": "Next.js", "strict-transport-security": "max-age=63072000", "content-security-policy": "default-src 'self'", "x-frame-options": "DENY", "x-content-type-options": "nosniff"},
            body_snippet="<html></html>", request_payload=None, repro_steps=["1. Open /models"],
        )
        self.assertEqual(sum(1 for f in h1 if f["ruleId"] == "SEC_SENSITIVE_HEADER_OR_SOURCEMAP"), 1)
        self.assertEqual(sum(1 for f in h2 if f["ruleId"] == "SEC_SENSITIVE_HEADER_OR_SOURCEMAP"), 0)

        # 2) Non-Todo site never emits 'QA Item 01' and skips base-ui hidden inputs
        or_crawl = {
            "ok": True,
            "rootDom": {"title": "OpenRouter"},
            "pages": [
                {
                    "url": "https://openrouter.ai/",
                    "finalUrl": "https://openrouter.ai/",
                    "path": "/",
                    "depth": 0,
                    "status": 200,
                    "forms": [],
                    "buttons": [{"selector": "a[href='/models']", "text": "Models", "type": ""}],
                    "links": [{"text": "Models", "href": "/models", "selector": "a[href=\"/models\"]"}],
                    "searchInputs": [],
                    "standaloneInputs": [{"selector": "#base-ui-_R_hidden-input", "type": "text", "placeholder": ""}],
                    "exchanges": [],
                },
                {
                    "url": "https://openrouter.ai/models",
                    "finalUrl": "https://openrouter.ai/models",
                    "path": "/models",
                    "depth": 1,
                    "status": 200,
                    "forms": [],
                    "buttons": [],
                    "links": [],
                    "searchInputs": [{"selector": "input[placeholder=\"Search models...\"]", "placeholder": "Search models..."}],
                    "standaloneInputs": [{"selector": "input[placeholder=\"Search models...\"]", "type": "text", "placeholder": "Search models..."}],
                    "exchanges": [],
                },
            ],
        }
        or_notes = build_exploration_notes("https://openrouter.ai/", or_crawl, {})
        self.assertEqual(len(or_notes["pagesVisited"][0]["navLinks"]), 1)
        _, or_groups, _ = generate_dynamic_test_plan(
            base_url="https://openrouter.ai/",
            crawl_data=or_crawl,
            exploration_notes=or_notes,
            code_summary={},
            docs_context="",
            clarification_qa=[],
            auth_roles=[],
            prompt_scope="Tạo đúng 3 test case công khai cho OpenRouter: Models, Search gemini, Rankings",
            model=NvidiaModel(),
        )
        or_cases = [tc for g in or_groups for tc in g["testCases"]]
        self.assertLessEqual(len(or_cases), 3)
        serialized = json.dumps(or_cases, ensure_ascii=False)
        self.assertNotIn("QA Item 01", serialized)
        self.assertNotIn("base-ui-", serialized)

        # 3) Valid Playwright codegen + visitedPages multi-route tracking
        pw = _render_playwright_code(
            "TC-2",
            {
                "name": "Models Search & Detail's",
                "steps": [
                    {"kind": "goto", "url": "https://openrouter.ai/"},
                    {"kind": "click", "selector": "a[href='/models']"},
                    {"kind": "assert_url", "value": "/models"},
                    {"kind": "fill", "selector": "input[placeholder='Search models...']", "value": "gemini"},
                    {"kind": "goto", "url": "https://openrouter.ai/models"},
                ],
            },
        )
        self.assertEqual(pw.count("let response;"), 1)
        self.assertEqual(pw.count("const response"), 0)
        self.assertNotIn("//models/i", pw)
        self.assertIn("new RegExp(\"/models\", 'i')", pw)

        visited = _build_visited_pages(
            "https://openrouter.ai/",
            "https://openrouter.ai/",
            [{"currentUrl": "https://openrouter.ai/models"}, {"currentUrl": "https://openrouter.ai/google/gemini-2.5"}],
            "https://openrouter.ai/google/gemini-2.5",
        )
        self.assertEqual(visited, ["/", "/models", "/google/gemini-2.5"])


if __name__ == "__main__":
    unittest.main()
