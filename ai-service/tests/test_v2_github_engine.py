"""Unit tests for LoadSense GitHub V2 Engine (URL parser, safe tarball loader, multi-lang analyzer, BM25 index)."""
from __future__ import annotations

import io
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from app.code_analyzer import analyze_repository, is_excluded_path
from app.github_context import _extract_tarball_safely, fetch_github_code_summary, parse_github_repo_url
from app.repo_index import build_compact_code_brief, list_repo_tree, load_repo_snapshot, read_repo_file, search_repo_code


def _build_tar_gz(files: dict[str, str], symlinks: dict[str, str] | None = None, prefix: str = "acme-shop-abc123") -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for rel_path, content in files.items():
            raw = content.encode("utf-8")
            ti = tarfile.TarInfo(name=f"{prefix}/{rel_path}")
            ti.size = len(raw)
            tf.addfile(ti, io.BytesIO(raw))
        for rel_path, target in (symlinks or {}).items():
            ti = tarfile.TarInfo(name=f"{prefix}/{rel_path}")
            ti.type = tarfile.SYMTYPE
            ti.linkname = target
            tf.addfile(ti)
    return buf.getvalue()


class TestGitHubV2Engine(unittest.TestCase):
    def test_parse_github_repo_url_variants(self) -> None:
        self.assertEqual(parse_github_repo_url("https://github.com/acme/shop"), ("acme", "shop", None))
        self.assertEqual(parse_github_repo_url("https://github.com/acme/shop.git"), ("acme", "shop", None))
        self.assertEqual(
            parse_github_repo_url("https://github.com/acme/shop/tree/feat/login-flow"),
            ("acme", "shop", "feat/login-flow"),
        )
        self.assertEqual(parse_github_repo_url("acme/shop", "develop"), ("acme", "shop", "develop"))
        self.assertIsNone(parse_github_repo_url("https://evil.example.com/acme/shop"))
        self.assertIsNone(parse_github_repo_url("https://github.com/settings/tokens"))
        self.assertIsNone(parse_github_repo_url("not-a-url"))

    def test_tarball_loader_blocks_zip_slip_symlinks_secrets_and_noise(self) -> None:
        tar_bytes = _build_tar_gz(
            {
                "README.md": "# Shop App",
                ".env": "SECRET_KEY=supersecret",
                "certs/server.pem": "PRIVATE KEY",
                "node_modules/pkg/index.js": "module.exports = {}",
                "src/app.py": "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/api/items')\ndef items(): return []\n",
                "../evil.txt": "pwned",
            },
            symlinks={"src/link.py": "/etc/passwd"},
        )
        all_paths, file_texts, _ = _extract_tarball_safely(tar_bytes)
        self.assertIn("src/app.py", file_texts)
        self.assertIn("README.md", file_texts)
        self.assertNotIn(".env", file_texts)
        self.assertNotIn("certs/server.pem", file_texts)
        self.assertNotIn("node_modules/pkg/index.js", file_texts)
        self.assertNotIn("src/link.py", file_texts)
        self.assertNotIn("../evil.txt", file_texts)
        self.assertTrue(is_excluded_path(".env.local"))
        self.assertTrue(is_excluded_path("a/b/../../etc/passwd"))
        self.assertIn("src/app.py", all_paths)

    def test_multi_language_code_analyzer(self) -> None:
        files = {
            "package.json": '{"dependencies": {"next": "15.0.0", "react": "19.0.0", "express": "4.21.0"}}',
            "src/ProductController.java": (
                '@RestController\n@RequestMapping("/api/products")\npublic class ProductController {\n'
                '  @PreAuthorize("hasRole(\'ADMIN\')")\n'
                '  @PatchMapping("/{id}")\n'
                '  public void updatePrice(@NotNull @Min(1) Integer price) {}\n'
                '}\n'
            ),
            "api/orders.py": (
                'from fastapi import APIRouter, Depends\n'
                'router = APIRouter(prefix="/api/orders")\n'
                '@router.post("/{order_id}/cancel")\n'
                'def cancel(order_id: str, user=Depends(require_auth)): pass\n'
            ),
            "server/routes.js": (
                'router.get("/api/cart", requireAuth, (req, res) => res.json({}));\n'
                'router.post("/api/checkout", (req, res) => res.json({}));\n'
            ),
            "app/api/health/route.ts": 'export async function GET() { return new Response("ok"); }\n',
            "app/orders/page.tsx": (
                'export default function OrdersPage() {\n'
                '  return <button data-testid="export-invoice-btn" aria-label="Export invoice" onClick={() => fetch("/api/orders")} />;\n'
                '}\n'
            ),
            "prisma/schema.prisma": "model Order {\n  id String @id\n}\n",
        }
        res = analyze_repository(files, list(files.keys()))
        api_set = set(res["detectedApis"])
        self.assertIn("PATCH /api/products/{id}", api_set)
        self.assertIn("POST /api/orders/{order_id}/cancel", api_set)
        self.assertIn("GET /api/cart", api_set)
        self.assertIn("GET /api/health", api_set)
        self.assertIn("/orders", res["detectedRoutes"])
        self.assertIn("Order", res["dataModels"])
        self.assertTrue(any(s["kind"] == "testId" and s["value"] == "export-invoice-btn" for s in res["uiSelectors"]))
        self.assertTrue(any("PreAuthorize" in g for g in res["rbacGuards"]))
        self.assertTrue(any("@NotNull" in v or "@Min" in v for v in res["validationHints"]))

    def test_fetch_github_summary_single_tarball_and_bm25_index(self) -> None:
        tar_bytes = _build_tar_gz({
            "package.json": '{"dependencies":{"express":"4.19.0","react":"18.3.0"}}',
            "server.js": 'app.patch("/api/products/:id", (req, res) => { if (req.user.role !== "admin") return res.status(403).end(); });\n',
            "src/App.jsx": 'export default function App() { return <button data-testid="save-btn">Save</button>; }\n',
        })

        def _fake_get(url: str, headers: dict, timeout, **kwargs):
            resp = MagicMock()
            resp.headers = {"X-RateLimit-Remaining": "59"}
            resp.close = MagicMock()
            if url.endswith("/repos/acme/shop"):
                resp.status_code = 200
                resp.json.return_value = {"default_branch": "main", "private": False, "description": "Demo shop", "language": "JavaScript"}
                return resp
            if "/commits/" in url:
                resp.status_code = 200
                resp.json.return_value = {"sha": "deadbeef12345678", "commit": {"message": "fix: guard price edit"}}
                return resp
            if "/tarball/" in url:
                resp.status_code = 200
                resp.iter_content.return_value = [tar_bytes]
                return resp
            raise AssertionError(f"Unexpected URL: {url}")

        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            with patch("app.github_context.requests.get", side_effect=_fake_get) as mock_get:
                summary = fetch_github_code_summary("https://github.com/acme/shop", cache_dir=cache_dir)
                # Only 3 calls total: metadata + commit info + 1 tarball (NOT 42 N+1 calls!)
                self.assertEqual(mock_get.call_count, 3)

            self.assertTrue(summary["connected"])
            self.assertEqual(summary["status"], "OK")
            self.assertEqual(summary["commitSha"], "deadbeef12345678")
            self.assertIn("PATCH /api/products/:id", summary["detectedApis"])

            snap = load_repo_snapshot("acme/shop", "deadbeef12345678", cache_dir=cache_dir)
            self.assertIsNotNone(snap)
            self.assertIn("server.js", list_repo_tree(snap))
            hits = search_repo_code(snap, "products role admin")
            self.assertGreaterEqual(len(hits), 1)
            self.assertEqual(hits[0]["file"], "server.js")
            file_slice = read_repo_file(snap, "server.js", 1, 10)
            self.assertTrue(file_slice["ok"])
            self.assertIn("products", file_slice["content"])
            brief = build_compact_code_brief(summary)
            self.assertIn("PATCH /api/products/:id", brief)

    def test_fetch_github_summary_reports_rate_limit_honestly(self) -> None:
        resp = MagicMock()
        resp.status_code = 403
        resp.headers = {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "9999999999"}
        with patch("app.github_context.requests.get", return_value=resp):
            summary = fetch_github_code_summary("https://github.com/acme/shop")
        self.assertFalse(summary["connected"])
        self.assertEqual(summary["status"], "RATE_LIMITED")
        self.assertIn("rate limit", summary["error"].lower())


if __name__ == "__main__":
    unittest.main()
