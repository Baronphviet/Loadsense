"""Unit tests for LoadSense GitHub V2 Engine (URL parser, safe tarball loader, multi-lang analyzer, BM25 index)."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from app.code_analyzer import analyze_repository, is_excluded_path, is_text_indexable
from app.github_context import _fetch_tree_without_truncation, fetch_github_code_summary, parse_github_repo_url, retrieve_github_code
from app.repo_index import build_compact_code_brief, list_repo_tree, load_repo_snapshot, read_repo_file, search_repo_code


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

    def test_tree_path_filters_secrets_binary_builds_and_lockfiles(self) -> None:
        self.assertTrue(is_excluded_path(".env.local"))
        self.assertTrue(is_excluded_path("a/b/../../etc/passwd"))
        self.assertTrue(is_excluded_path("node_modules/pkg/index.js"))
        self.assertFalse(is_text_indexable("package-lock.json"))
        self.assertFalse(is_text_indexable("image.png"))
        self.assertFalse(is_text_indexable("frontend/dist/app.min.js"))
        self.assertTrue(is_text_indexable("backend/tests/test_api.py"))
        self.assertTrue(is_text_indexable("README.md"))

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

    def test_fetch_github_summary_saves_tree_paths_without_reading_file_contents(self) -> None:
        def _fake_get(url: str, headers: dict, timeout, **kwargs):
            resp = MagicMock()
            resp.headers = {"X-RateLimit-Remaining": "59"}
            if url.endswith("/repos/acme/shop"):
                resp.status_code = 200
                resp.json.return_value = {"default_branch": "main", "private": False, "description": "Demo shop", "language": "JavaScript"}
                return resp
            if "/commits/" in url:
                resp.status_code = 200
                resp.json.return_value = {"sha": "deadbeef12345678", "commit": {"message": "fix: guard price edit"}}
                return resp
            if "/git/trees/" in url:
                resp.status_code = 200
                resp.json.return_value = {"truncated": False, "tree": [
                    {"path": "README.md", "type": "blob", "size": 30, "sha": "a"},
                    {"path": "server.js", "type": "blob", "size": 100, "sha": "b"},
                    {"path": ".env", "type": "blob", "size": 20, "sha": "c"},
                    {"path": "node_modules/x.js", "type": "blob", "size": 20, "sha": "d"},
                    {"path": "package-lock.json", "type": "blob", "size": 20, "sha": "e"},
                ]}
                return resp
            raise AssertionError(f"Unexpected URL: {url}")

        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            with patch("app.github_context.requests.get", side_effect=_fake_get) as mock_get:
                summary = fetch_github_code_summary("https://github.com/acme/shop", cache_dir=cache_dir)
                # Metadata, branch commit and tree only. No content or archive request.
                self.assertEqual(mock_get.call_count, 3)

            self.assertTrue(summary["connected"])
            self.assertEqual(summary["status"], "OK")
            self.assertEqual(summary["commitSha"], "deadbeef12345678")
            self.assertEqual(summary["sourceMode"], "on-demand")
            self.assertEqual(summary["filesScanned"], 2)
            self.assertEqual(summary["filesIndexed"], 0)

            snap = load_repo_snapshot("acme/shop", "deadbeef12345678", cache_dir=cache_dir)
            self.assertIsNotNone(snap)
            self.assertIn("server.js", list_repo_tree(snap))
            self.assertNotIn(".env", list_repo_tree(snap))
            self.assertNotIn("package-lock.json", list_repo_tree(snap))
            brief = build_compact_code_brief(summary)
            self.assertIn("deadbeef", brief)

    def test_truncated_tree_walks_child_trees(self) -> None:
        def fake_get(url: str, **kwargs):
            response = MagicMock(status_code=200)
            if url.endswith("/trees/root"):
                response.json.return_value = {"truncated": False, "tree": [
                    {"path": "backend", "type": "tree", "sha": "child"},
                    {"path": "README.md", "type": "blob", "size": 15},
                ]}
            else:
                response.json.return_value = {"truncated": False, "tree": [
                    {"path": "main.py", "type": "blob", "size": 20},
                    {"path": "image.png", "type": "blob", "size": 20},
                ]}
            return response
        with patch("app.github_context.requests.get", side_effect=fake_get):
            paths, capped = _fetch_tree_without_truncation("https://api.github.com/repos/acme/shop", "root", {}, 1)
        self.assertEqual(set(paths), {"README.md", "backend/main.py"})
        self.assertFalse(capped)

    def test_sync_falls_back_to_tree_sha_walk_when_recursive_tree_is_truncated(self) -> None:
        requested_urls: list[str] = []

        def fake_get(url: str, **kwargs):
            requested_urls.append(url)
            response = MagicMock(status_code=200)
            response.headers = {"X-RateLimit-Remaining": "40"}
            if url.endswith("/repos/acme/shop"):
                response.json.return_value = {"default_branch": "main", "private": False}
            elif "/commits/main" in url:
                response.json.return_value = {"sha": "large-repo-sha", "commit": {"message": "large"}}
            elif "/git/trees/large-repo-sha" in url:
                response.json.return_value = {"truncated": True, "tree": [{"path": "partial.py", "type": "blob", "size": 20}]}
            elif "/git/commits/large-repo-sha" in url:
                response.json.return_value = {"tree": {"sha": "root-tree"}}
            elif "/git/trees/root-tree" in url:
                response.json.return_value = {"truncated": False, "tree": [
                    {"path": "backend", "type": "tree", "sha": "backend-tree"},
                    {"path": "README.md", "type": "blob", "size": 50},
                    {"path": ".env", "type": "blob", "size": 12},
                ]}
            elif "/git/trees/backend-tree" in url:
                response.json.return_value = {"truncated": False, "tree": [
                    {"path": "routes.py", "type": "blob", "size": 120},
                    {"path": "node_modules/package.js", "type": "blob", "size": 12},
                ]}
            else:
                raise AssertionError(f"Unexpected GitHub request: {url}")
            return response

        with tempfile.TemporaryDirectory() as tmp, patch("app.github_context.requests.get", side_effect=fake_get):
            summary = fetch_github_code_summary("https://github.com/acme/shop", cache_dir=Path(tmp))
            snapshot = load_repo_snapshot("acme/shop", "large-repo-sha", cache_dir=Path(tmp))

        self.assertTrue(summary["connected"])
        self.assertTrue(summary["treeTruncated"])
        self.assertTrue(summary["treeTraversalComplete"])
        self.assertEqual(summary["filesScanned"], 2)
        self.assertEqual(set(snapshot["allPaths"]), {"README.md", "backend/routes.py"})
        self.assertTrue(any("/git/commits/large-repo-sha" in url for url in requested_urls))
        self.assertTrue(any("/git/trees/backend-tree" in url for url in requested_urls))

    def test_zero_eligible_paths_returns_no_files_status(self) -> None:
        def fake_get(url: str, headers: dict, timeout, **kwargs):
            response = MagicMock(status_code=200)
            response.headers = {"X-RateLimit-Remaining": "50"}
            if url.endswith("/repos/acme/shop"):
                response.json.return_value = {"default_branch": "main", "private": False}
            elif "/commits/" in url:
                response.json.return_value = {"sha": "sha0", "commit": {"message": "empty"}}
            else:
                response.json.return_value = {"truncated": False, "tree": [
                    {"path": ".env", "type": "blob", "size": 20},
                    {"path": "assets/logo.png", "type": "blob", "size": 200},
                ]}
            return response
        with patch("app.github_context.requests.get", side_effect=fake_get):
            summary = fetch_github_code_summary("https://github.com/acme/shop")
        self.assertFalse(summary["connected"])
        self.assertEqual(summary["status"], "NO_FILES")
        self.assertIn("không có file source", summary["error"])

    def test_retrieval_reads_selected_file_with_source_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            from app.repo_index import save_repo_snapshot
            save_repo_snapshot(repo_full_name="acme/shop", branch="main", commit_sha="sha1", file_texts={}, all_paths=["backend/auth.py", "frontend/home.tsx"], summary={}, cache_dir=Path(tmp))
            def fake_get(url: str, **kwargs):
                response = MagicMock(status_code=200)
                response.iter_content.return_value = [b"def login(): return True"]
                return response
            with patch("app.github_context.requests.get", side_effect=fake_get) as mock_get:
                result = retrieve_github_code("acme/shop", "sha1", "backend auth", limit=2, total_bytes=100, cache_dir=Path(tmp))
            self.assertTrue(result["ok"])
            self.assertIn("Source: acme/shop@sha1:backend/auth.py", result["context"])
            self.assertEqual(result["paths"], ["backend/auth.py"])
            self.assertNotIn("Authorization", mock_get.call_args.kwargs["headers"])

    def test_retrieval_uses_request_token_for_private_repo_after_restart(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            from app.repo_index import save_repo_snapshot
            save_repo_snapshot(repo_full_name="acme/private-shop", branch="main", commit_sha="sha2", file_texts={}, all_paths=["backend/auth.py"], summary={}, cache_dir=Path(tmp))
            response = MagicMock(status_code=200)
            response.iter_content.return_value = [b"def authenticate(): return True"]
            with patch("app.github_context.requests.get", return_value=response) as mock_get:
                result = retrieve_github_code("acme/private-shop", "sha2", "backend auth", cache_dir=Path(tmp), github_token="ghp_privateTestOnly")
            self.assertTrue(result["ok"])
            self.assertEqual(mock_get.call_args.kwargs["headers"]["Authorization"], "Bearer ghp_privateTestOnly")

    def test_fetch_github_summary_reports_rate_limit_honestly(self) -> None:
        resp = MagicMock()
        resp.status_code = 403
        resp.headers = {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "9999999999"}
        with patch("app.github_context.requests.get", return_value=resp):
            summary = fetch_github_code_summary("https://github.com/acme/shop")
        self.assertFalse(summary["connected"])
        self.assertEqual(summary["status"], "RATE_LIMITED")
        self.assertIn("rate limit", summary["error"].lower())

    def test_fetch_github_summary_reports_auth_branch_and_network_errors(self) -> None:
        for status_code, expected in ((401, "AUTH_REQUIRED"), (404, "NOT_FOUND")):
            response = MagicMock(status_code=status_code)
            response.headers = {"X-RateLimit-Remaining": "20"}
            with self.subTest(status=status_code), patch("app.github_context.requests.get", return_value=response):
                summary = fetch_github_code_summary("https://github.com/acme/shop", "missing-branch")
            self.assertEqual(summary["status"], expected)
            self.assertFalse(summary["connected"])

        with patch("app.github_context.requests.get", side_effect=__import__("requests").Timeout()):
            summary = fetch_github_code_summary("https://github.com/acme/shop")
        self.assertEqual(summary["status"], "TIMEOUT")
        self.assertIn("GitHub API", summary["error"])


if __name__ == "__main__":
    unittest.main()
