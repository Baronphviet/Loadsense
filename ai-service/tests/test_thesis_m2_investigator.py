import unittest

from app.case_investigator import investigate_case


class FakeModel:
    def __init__(self, payload):
        self._payload = payload
        self.calls = 0

    def is_configured(self):
        return True

    def generate(self, instruction, data, schema, **kwargs):
        self.calls += 1
        return self._payload


class ThesisMilestone2InvestigatorTest(unittest.TestCase):
    def test_failed_http_500_case_returns_grounded_cause_fix_and_ticket_draft(self):
        payload = {
            "caseId": "CORE-002",
            "caseName": "Thanh toán giỏ hàng",
            "targetUrl": "http://127.0.0.1:19878/checkout",
            "httpMethod": "POST",
            "status": "FAILED",
            "httpStatus": 500,
            "latencyMs": 320,
            "failureSummary": "Máy chủ trả HTTP 500 khi gửi form thanh toán",
            "expectedOutcome": "Trả HTTP 200 và hiển thị mã đơn hàng",
            "stepLogs": [
                {"stepNumber": 1, "action": "Mở trang /checkout", "status": "PASSED", "screenshot": "/api/projects/p1/media/runs/r1/CORE-002/step-1.jpg"},
                {"stepNumber": 2, "action": "Bấm Xác nhận thanh toán", "status": "FAILED", "detail": "HTTP 500 Internal Server Error", "currentUrl": "http://127.0.0.1:19878/checkout", "screenshot": "/api/projects/p1/media/runs/r1/CORE-002/step-2.jpg"},
            ],
            "findings": [
                {"severity": "CRITICAL", "title": "HTTP 500 tại POST /checkout", "endpointOrSelector": "POST /checkout", "httpStatus": 500, "hardEvidence": "status=500"}
            ],
            "mode": "ALL",
        }
        res = investigate_case(payload, model=None)
        self.assertEqual(res["caseId"], "CORE-002")
        self.assertEqual(res["causeCategory"], "HTTP_5XX")
        self.assertFalse(res["aiGenerated"])
        self.assertIn("500", res["rootCause"])
        self.assertTrue(len(res["proposedFix"]) > 10)
        self.assertTrue(len(res["fixPrompt"]) > 20)
        self.assertTrue(len(res["evidencePoints"]) >= 2)

        draft = res["ticketDraft"]
        self.assertEqual(draft["severity"], "CRITICAL")
        self.assertEqual(draft["caseId"], "CORE-002")
        # Failed frame should be prioritized first
        self.assertEqual(draft["evidenceFrames"][0], "/api/projects/p1/media/runs/r1/CORE-002/step-2.jpg")
        self.assertEqual(len(draft["fingerprint"]), 32)

        # Fingerprint must be stable across identical reruns
        res2 = investigate_case(payload, model=None)
        self.assertEqual(res2["ticketDraft"]["fingerprint"], draft["fingerprint"])

    def test_blocked_signin_case_classifies_cleanly(self):
        payload = {
            "caseId": "UC05-001",
            "caseName": "Xem trang quản trị",
            "targetUrl": "http://127.0.0.1:19878/admin",
            "status": "BLOCKED",
            "blockReasonType": "SIGN_IN_BLOCKED",
            "failureSummary": "Bị chặn tại trang đăng nhập (/login)",
            "stepLogs": [
                {"stepNumber": 1, "action": "Mở /admin", "status": "BLOCKED", "detail": "Chuyển hướng về /login", "screenshot": "/api/projects/p1/media/runs/r1/UC05-001/step-1.jpg"},
            ],
            "mode": "CAUSE",
        }
        res = investigate_case(payload, model=None)
        self.assertEqual(res["mode"], "CAUSE")
        self.assertEqual(res["causeCategory"], "SIGN_IN_BLOCKED")
        self.assertEqual(res["ticketDraft"]["severity"], "MEDIUM")
        self.assertIn("Environment", res["proposedFix"])

    def test_llm_enrichment_overrides_narrative_when_configured(self):
        fake = FakeModel({
            "rootCause": "NullPointerException khi cart.items rỗng tại CheckoutController.",
            "proposedFix": "1) Kiểm tra rỗng trước khi tính tổng.\n2) Trả 400 nếu giỏ hàng trống.",
            "fixPrompt": "Fix NPE in CheckoutController.submit when cart.items is empty.",
            "ticketTitle": "[CORE-002] NPE khi thanh toán giỏ hàng rỗng",
        })
        res = investigate_case({
            "caseId": "CORE-002",
            "caseName": "Checkout",
            "targetUrl": "http://127.0.0.1:19878/checkout",
            "status": "FAILED",
            "httpStatus": 500,
            "mode": "TICKET_DRAFT",
        }, model=fake)
        self.assertTrue(res["aiGenerated"])
        self.assertEqual(fake.calls, 1)
        self.assertIn("NullPointerException", res["rootCause"])
        self.assertEqual(res["ticketDraft"]["title"], "[CORE-002] NPE khi thanh toán giỏ hàng rỗng")


if __name__ == "__main__":
    unittest.main()
