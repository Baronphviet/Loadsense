"""Tests for V2 Context Engine (no 4k PRD truncation), OpenAPI parser, and ISTQB Requirement Analyst."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.context_engine import ContextIndex, chunk_markdown_document, parse_openapi_spec
from app.requirement_analyst import extract_requirements

ROOT = Path(__file__).resolve().parents[2]
PRD_PATH = ROOT / "benchmark" / "target-app" / "prd.vi.md"
OPENAPI_PATH = ROOT / "benchmark" / "target-app" / "openapi.json"


class V2ContextAndRequirementsTest(unittest.TestCase):
    def test_full_prd_chunked_without_4000_char_truncation(self):
        prd_text = PRD_PATH.read_text(encoding="utf-8")
        self.assertGreater(len(prd_text), 8000)

        chunks = chunk_markdown_document(prd_text, source_name="ShopBench PRD")
        self.assertGreaterEqual(len(chunks), 10)
        all_reqs = {rc for c in chunks for rc in c.req_codes}
        for i in range(1, 13):
            self.assertIn(f"REQ-{i:03d}", all_reqs)

        # BM25 retrieval locates REQ-012 near the end of the PRD (well past char 4000!)
        index = ContextIndex()
        index.add_chunks(chunks)
        hits = index.search("REQ-012 XSS ghi chú đơn hàng", top_k=3)
        self.assertTrue(any("REQ-012" in h.req_codes for h in hits))

    def test_openapi_parsing_and_requirement_extraction(self):
        prd_text = PRD_PATH.read_text(encoding="utf-8")
        openapi_text = OPENAPI_PATH.read_text(encoding="utf-8")
        oa_chunks = parse_openapi_spec(openapi_text, source_name="OpenAPI")
        self.assertGreaterEqual(len(oa_chunks), 8)
        self.assertTrue(any("PATCH /api/admin/products/{id}" == c.heading for c in oa_chunks))

        fake_state_graph = {
            "states": [
                {"stateId": "S1", "role": "user", "route": "/undocumented-promo", "title": "Promo", "apis": ["GET /api/promo"]},
            ]
        }
        res = extract_requirements(
            docs_context=prd_text,
            openapi_spec=openapi_text,
            state_graph=fake_state_graph,
            auth_roles=[{"roleName": "user"}],
        )
        reqs = res["requirements"]
        by_code = {r["reqCode"]: r for r in reqs}
        for i in range(1, 13):
            code = f"REQ-{i:03d}"
            self.assertIn(code, by_code)
            self.assertEqual(by_code[code]["originType"], "SPECIFIED")

        # Uncovered runtime route MUST be tagged OBSERVED, NEVER SPECIFIED
        self.assertIn("OBS-001", by_code)
        self.assertEqual(by_code["OBS-001"]["originType"], "OBSERVED")
        self.assertEqual(res["summary"]["specifiedCount"], 12)
        self.assertEqual(res["summary"]["observedCount"], 1)

        # Missing admin credential & payment sandbox clarification surfaced
        q_blob = " ".join(q["question"].lower() for q in res["openQuestions"])
        self.assertIn("admin", q_blob)
        self.assertIn("staging", q_blob)


if __name__ == "__main__":
    unittest.main()
