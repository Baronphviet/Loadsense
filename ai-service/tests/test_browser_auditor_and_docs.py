import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.browser_agent import stream_autonomous_browser_run
from app.doc_chatbot import DocKnowledgeBase
from app.model import NvidiaModel
from app.vulnerability_auditor import VulnerabilityAndDefectAuditor


class _MockWebHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_GET(self):
        if self.path == "/":
            html = """<!doctype html>
<html>
<head><title>LoadSense Test Target</title></head>
<body>
  <h1>Storefront Demo</h1>
  <form id="login-form" action="/api/login" method="POST">
    <input id="email-input" name="email" type="email" placeholder="Email" />
    <input id="pwd-input" name="password" type="password" placeholder="Mật khẩu" />
    <button id="login-submit" type="submit">Đăng nhập</button>
  </form>
  <button id="order-btn" type="button" onclick="fetch('/api/order').then(r => r.json())">Đặt hàng</button>
  <button id="dead-btn" type="button">Nút không phản hồi</button>
  <a href="/soft-fail">Trang Soft Error</a>
  <a href="/missing-page">Trang 404</a>
</body>
</html>"""
            body = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Set-Cookie", "session_id=abc123; Path=/")
            self.send_header("X-Powered-By", "Express")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/api/order":
            body = json.dumps({"error": "Missing customerId parameter"}).encode("utf-8")
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/soft-fail":
            body = json.dumps({"success": False, "error": "Hidden soft failure", "status": 400}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/missing-page":
            body = b"Not Found"
            self.send_response(404)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length).decode("utf-8", errors="ignore")
        body = json.dumps({"error": f"Bad request payload: {raw[:60]}"}).encode("utf-8")
        self.send_response(400)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class BrowserAuditorAndDocsTest(unittest.TestCase):
    def test_auditor_catches_400_soft200_cookie_and_sql_leak(self):
        auditor = VulnerabilityAndDefectAuditor()
        f1 = auditor.audit_http_exchange(
            case_id="UC01-TC01",
            method="POST",
            url="https://example.com/api/orders",
            resource_type="xhr",
            status=400,
            headers={"content-type": "application/json", "x-powered-by": "Express"},
            body_snippet='{"error":"Missing field amount"}',
            request_payload='{"item":"book"}',
            repro_steps=["1. Open /", "2. Click submit"],
            latency_ms=42,
            set_cookies=["session_token=xyz; Path=/"],
        )
        rules = {item["ruleId"] for item in f1}
        self.assertIn("HTTP_400_BAD_REQUEST", rules)
        self.assertIn("SEC_INSECURE_COOKIE_FLAGS", rules)
        self.assertIn("SEC_SENSITIVE_HEADER_OR_SOURCEMAP", rules)

        f2 = auditor.audit_http_exchange(
            case_id="UC01-TC02",
            method="GET",
            url="https://example.com/api/profile",
            resource_type="fetch",
            status=200,
            headers={"content-type": "application/json"},
            body_snippet='{"success": false, "error": "SQLSTATE[42P01]: undefined table"}',
            request_payload=None,
            repro_steps=["1. Open /profile"],
        )
        rules2 = {item["ruleId"] for item in f2}
        self.assertIn("HTTP_200_SOFT_ERROR", rules2)
        self.assertIn("SEC_STACKTRACE_OR_SQL_LEAK", rules2)

    def test_doc_kb_search_and_offline_chatbot_citations(self):
        kb = DocKnowledgeBase()
        self.assertGreaterEqual(len(kb.articles), 18)
        search_res = kb.search_docs("400 bad request")
        self.assertTrue(len(search_res["results"]) > 0)
        self.assertEqual(search_res["results"][0]["id"], "http-errors-400-500")

        # Vietnamese accent-insensitive search
        vn_res = kb.search_docs("diem nghen thong luong")
        self.assertTrue(len(vn_res["results"]) > 0)
        self.assertIn("throughput", vn_res["results"][0]["id"] + " " + vn_res["results"][0]["title"].lower())

        chat = kb.answer_question("Làm sao chỉ kiểm thử chức năng đăng nhập và đo điểm nghẽn?", [], NvidiaModel())
        self.assertTrue(len(chat["answer"]) > 30)
        self.assertNotIn("công tắc", chat["answer"].lower())
        self.assertGreaterEqual(len(chat["citations"]), 1)
        self.assertGreaterEqual(len(chat["relatedQuestions"]), 1)

    def test_real_chromium_browser_agent_detects_400_dead_click_and_scoping(self):
        server = HTTPServer(("127.0.0.1", 0), _MockWebHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{server.server_port}/"
        try:
            # 1) Full autonomous run
            events = list(stream_autonomous_browser_run(
                target_url=base_url,
                prompt_scope="",
                max_cases=8,
                allowed_hosts=["127.0.0.1"],
            ))
            types = [e["type"] for e in events]
            self.assertIn("PLAN_CREATED", types)
            self.assertIn("STEP_EXECUTED", types)
            self.assertIn("RUN_SUMMARY", types)

            summary = next(e for e in events if e["type"] == "RUN_SUMMARY")
            rule_ids = {f["ruleId"] for f in summary["findings"]}
            self.assertIn("HTTP_400_BAD_REQUEST", rule_ids)
            self.assertIn("SEC_INSECURE_COOKIE_FLAGS", rule_ids)
            self.assertIn("SEC_MISSING_CSP", rule_ids)
            self.assertIn("UI_DEAD_CLICK", rule_ids)
            self.assertTrue(any(e.get("screenshot", "").startswith("data:image/jpeg;base64,") for e in events if e["type"] == "STEP_EXECUTED"))

            # 2) Prompt-scoped run (only login form UC)
            scoped_events = list(stream_autonomous_browser_run(
                target_url=base_url,
                prompt_scope="Chỉ kiểm thử UC đăng nhập với dữ liệu trống và sai định dạng email",
                max_cases=4,
                allowed_hosts=["127.0.0.1"],
            ))
            scoped_summary = next(e for e in scoped_events if e["type"] == "RUN_SUMMARY")
            self.assertEqual(scoped_summary["scopeSummary"]["mode"], "SCOPED")
            self.assertTrue(scoped_summary["scopeSummary"]["strictBoundary"])
            all_case_names = " ".join(
                tc["name"] for g in scoped_summary["useCases"] for tc in g["testCases"]
            ).lower()
            self.assertNotIn("trang 404", all_case_names)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
