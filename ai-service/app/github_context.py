"""Read-only GitHub Repository Context Summarizer (supports Public & Private repos via PAT in RAM only)."""
from __future__ import annotations

import base64
import logging
import re
from typing import Any
import requests

logger = logging.getLogger(__name__)

GITHUB_URL_RE = re.compile(r"github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git|/tree/([^/]+).*)?/?$")

KEY_FILE_PATTERNS = (
    re.compile(r"^readme\.md$", re.IGNORECASE),
    re.compile(r"^(package\.json|pom\.xml|requirements\.txt|pyproject\.toml)$", re.IGNORECASE),
    re.compile(r"(openapi|swagger)\.(ya?ml|json)$", re.IGNORECASE),
    re.compile(r"(routes?|router|app|urls|auth|rbac|middleware|security)\.(ts|tsx|js|jsx|py|java)$", re.IGNORECASE),
    re.compile(r"Controller\.java$"),
)

ROUTE_PATH_HINT_RE = re.compile(
    r"(?:^|/)(?:pages|app|routes|views|controllers|api|endpoints)/([A-Za-z0-9_./\[\]-]+)",
    re.IGNORECASE,
)


def parse_github_repo_url(repo_url: str, branch_override: str | None = None) -> tuple[str, str, str | None] | None:
    cleaned = (repo_url or "").strip().split("?")[0].split("#")[0]
    if not cleaned:
        return None
    m = GITHUB_URL_RE.search(cleaned)
    if not m:
        return None
    owner, repo, url_branch = m.group(1), m.group(2), m.group(3)
    if repo.endswith(".git"):
        repo = repo[:-4]
    branch = (branch_override or url_branch or "").strip() or None
    return owner, repo, branch


def _detect_frameworks(file_paths: list[str], key_texts: dict[str, str]) -> list[str]:
    joined_paths = "\n".join(file_paths).lower()
    joined_configs = (
        key_texts.get("package.json", "")
        + "\n"
        + key_texts.get("pom.xml", "")
        + "\n"
        + key_texts.get("requirements.txt", "")
    ).lower()
    found: list[str] = []
    checks = [
        ("React", "react" in joined_configs or ".tsx" in joined_paths or ".jsx" in joined_paths),
        ("Next.js", "next" in joined_configs or "next.config" in joined_paths),
        ("Vue", '"vue"' in joined_configs or ".vue" in joined_paths),
        ("Vite", "vite" in joined_configs),
        ("Spring Boot", "spring-boot" in joined_configs or "controller.java" in joined_paths),
        ("FastAPI", "fastapi" in joined_configs),
        ("Express / Node", "express" in joined_configs or "server.js" in joined_paths),
        ("Django", "django" in joined_configs),
        ("PostgreSQL / JPA / SQL", "postgres" in joined_configs or "hibernate" in joined_configs or "sqlalchemy" in joined_configs),
    ]
    for name, hit in checks:
        if hit:
            found.append(name)
    return found


def fetch_github_code_summary(
    repo_url: str,
    branch: str | None = None,
    github_token: str | None = None,
    timeout_s: float = 10.0,
) -> dict[str, Any]:
    parsed = parse_github_repo_url(repo_url, branch)
    if not parsed:
        return {
            "connected": False,
            "status": "INVALID_URL",
            "error": "URL GitHub không đúng định dạng https://github.com/<owner>/<repo>",
            "frameworks": [],
            "detectedRoutes": [],
            "authIndicators": [],
        }
    owner, repo, req_branch = parsed
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "LoadSense-CodeContext/3.0",
    }
    tok = (github_token or "").strip()
    if tok:
        headers["Authorization"] = f"Bearer {tok}"

    base_api = f"https://api.github.com/repos/{owner}/{repo}"
    try:
        meta_resp = requests.get(base_api, headers=headers, timeout=timeout_s)
        if meta_resp.status_code in (401, 403):
            return {
                "connected": False,
                "repoFullName": f"{owner}/{repo}",
                "status": "AUTH_REQUIRED",
                "error": "GitHub từ chối truy cập (401/403). Hãy kiểm tra GitHub PAT nếu đây là repo private.",
                "frameworks": [],
                "detectedRoutes": [],
                "authIndicators": [],
            }
        if meta_resp.status_code == 404:
            return {
                "connected": False,
                "repoFullName": f"{owner}/{repo}",
                "status": "NOT_FOUND",
                "error": "Không tìm thấy repository trên GitHub hoặc thiếu PAT cho repo private.",
                "frameworks": [],
                "detectedRoutes": [],
                "authIndicators": [],
            }
        meta_resp.raise_for_status()
        meta = meta_resp.json()
        target_branch = req_branch or meta.get("default_branch") or "main"

        tree_resp = requests.get(
            f"{base_api}/git/trees/{target_branch}?recursive=1",
            headers=headers,
            timeout=timeout_s,
        )
        all_paths: list[str] = []
        if tree_resp.status_code == 200:
            all_paths = [
                item.get("path", "")
                for item in tree_resp.json().get("tree", [])
                if item.get("type") == "blob" and item.get("path")
            ][:1500]

        candidate_files: list[str] = []
        for path in all_paths:
            fname = path.rsplit("/", 1)[-1]
            if any(pat.search(fname) for pat in KEY_FILE_PATTERNS) or any(pat.search(path) for pat in KEY_FILE_PATTERNS[:3]):
                candidate_files.append(path)
        # Prioritize root readme/manifests first, up to 10 key files
        candidate_files.sort(key=lambda p: (0 if "/" not in p else 1, len(p)))
        selected_files = candidate_files[:10]

        key_texts: dict[str, str] = {}
        api_hints: list[str] = []
        auth_indicators: list[str] = []

        for fpath in selected_files:
            try:
                c_resp = requests.get(
                    f"{base_api}/contents/{fpath}?ref={target_branch}",
                    headers=headers,
                    timeout=timeout_s,
                )
                if c_resp.status_code != 200:
                    continue
                cdata = c_resp.json()
                raw_b64 = cdata.get("content", "")
                if not raw_b64:
                    continue
                text = base64.b64decode(raw_b64).decode("utf-8", errors="ignore")[:4500]
                key_texts[fpath] = text
                # Extract HTTP/API route literals
                for rm in re.findall(r"""['"](/api/[A-Za-z0-9_./{}:-]+)['"]""", text):
                    if rm not in api_hints:
                        api_hints.append(rm)
                if re.search(r"\b(jwt|oauth|rbac|role|isAdmin|hasRole|PreAuthorize|login|session)\b", text, re.IGNORECASE):
                    if fpath not in auth_indicators:
                        auth_indicators.append(fpath)
            except Exception:
                continue

        detected_routes: list[str] = []
        for p in all_paths:
            rm = ROUTE_PATH_HINT_RE.search(p)
            if rm and rm.group(1) not in detected_routes:
                detected_routes.append(rm.group(1))
            if len(detected_routes) >= 24:
                break

        frameworks = _detect_frameworks(all_paths, key_texts)
        readme_text = next((v for k, v in key_texts.items() if k.lower().endswith("readme.md")), "")

        return {
            "connected": True,
            "status": "OK",
            "repoFullName": f"{owner}/{repo}",
            "defaultBranch": target_branch,
            "private": bool(meta.get("private", False)),
            "description": meta.get("description") or "",
            "language": meta.get("language") or "",
            "frameworks": frameworks,
            "fileCount": len(all_paths),
            "detectedRoutes": detected_routes[:20],
            "detectedApis": api_hints[:25],
            "authIndicators": auth_indicators[:10],
            "readmeExcerpt": readme_text[:1800],
            "keyFilesRead": list(key_texts.keys()),
        }
    except requests.Timeout:
        return {
            "connected": False,
            "repoFullName": f"{owner}/{repo}",
            "status": "TIMEOUT",
            "error": "Hết thời gian kết nối GitHub API.",
            "frameworks": [],
            "detectedRoutes": [],
            "authIndicators": [],
        }
    except Exception as exc:
        logger.warning("GitHub context fetch error for %s/%s: %s", owner, repo, type(exc).__name__)
        return {
            "connected": False,
            "repoFullName": f"{owner}/{repo}",
            "status": "ERROR",
            "error": "Không thể đọc repository GitHub lúc này.",
            "frameworks": [],
            "detectedRoutes": [],
            "authIndicators": [],
        }
