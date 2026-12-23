"""Read-only GitHub Repository Context Engine (1-request Tarball snapshot + Multi-language Analyzer + BM25 Index)."""
from __future__ import annotations

import io
import logging
import re
import tarfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

import requests

from .code_analyzer import analyze_repository, is_excluded_path, is_text_indexable
from .repo_index import save_repo_snapshot

logger = logging.getLogger(__name__)

GITHUB_HOST = "github.com"
GITHUB_API_BASE = "https://api.github.com"
MAX_TARBALL_BYTES = 25 * 1024 * 1024  # 25 MB archive hard cap
MAX_FILE_BYTES = 128 * 1024           # 128 KB per indexed text file
MAX_INDEXED_FILES = 600
MAX_ALL_PATHS = 1500

_OWNER_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_URL_PATH_RE = re.compile(r"^/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?(?:/(tree|blob)/(.+))?/?$")


def parse_github_repo_url(repo_url: str, branch_override: str | None = None) -> tuple[str, str, str | None] | None:
    """Strictly parse https://github.com/<owner>/<repo> URLs (supports .git, /tree/feat/name, /blob/...)."""
    cleaned = (repo_url or "").strip().split("?")[0].split("#")[0]
    if not cleaned:
        return None
    if not cleaned.startswith(("http://", "https://")):
        if cleaned.lower().startswith("github.com/"):
            cleaned = "https://" + cleaned
        elif re.match(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", cleaned):
            cleaned = "https://github.com/" + cleaned
        else:
            return None
    try:
        parsed = urlparse(cleaned)
    except Exception:
        return None
    host = (parsed.hostname or "").lower()
    if host not in (GITHUB_HOST, f"www.{GITHUB_HOST}"):
        return None
    m = _URL_PATH_RE.match(parsed.path or "")
    if not m:
        return None
    owner, repo = m.group(1), m.group(2)
    if repo.endswith(".git"):
        repo = repo[:-4]
    if not (_OWNER_REPO_RE.match(owner) and _OWNER_REPO_RE.match(repo)):
        return None
    if owner.lower() in ("settings", "orgs", "marketplace", "explore", "features", "topics"):
        return None
    url_branch = None
    if m.group(3) == "tree" and m.group(4):
        url_branch = m.group(4).strip("/")
    branch = (branch_override or url_branch or "").strip() or None
    return owner, repo, branch


def _empty_result(
    *,
    status: str,
    error: str,
    repo_full_name: str = "",
    retry_after: int | None = None,
    rate_limit_remaining: int | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "connected": False,
        "status": status,
        "repoFullName": repo_full_name,
        "error": error,
        "frameworks": [],
        "endpoints": [],
        "detectedRoutes": [],
        "detectedApis": [],
        "authIndicators": [],
        "rbacGuards": [],
        "validationHints": [],
        "uiSelectors": [],
        "dataModels": [],
        "existingTests": [],
        "indexedAt": datetime.now(timezone.utc).isoformat(),
    }
    if retry_after is not None:
        out["retryAfterSeconds"] = retry_after
    if rate_limit_remaining is not None:
        out["rateLimitRemaining"] = rate_limit_remaining
    return out


def _parse_rate_limit(headers: Any) -> tuple[int | None, int | None]:
    rem = None
    retry_after = None
    try:
        if "X-RateLimit-Remaining" in headers:
            rem = int(headers["X-RateLimit-Remaining"])
        if rem == 0 and "X-RateLimit-Reset" in headers:
            reset_ts = int(headers["X-RateLimit-Reset"])
            retry_after = max(1, reset_ts - int(time.time()))
    except Exception:
        pass
    return rem, retry_after


def _extract_tarball_safely(
    raw_bytes: bytes,
) -> tuple[list[str], dict[str, str], str]:
    """Safely extract text source files from a GitHub tar.gz archive in RAM (zip-slip & secret safe)."""
    all_paths: list[str] = []
    file_texts: dict[str, str] = {}
    skipped_reason = ""

    with tarfile.open(fileobj=io.BytesIO(raw_bytes), mode="r:gz") as tf:
        members = tf.getmembers()
        # Strip GitHub's single top-level "<owner>-<repo>-<sha>/" prefix
        for member in members:
            if not member.isfile():
                continue  # Refuse symlinks, hardlinks, devices, FIFOs
            raw_name = member.name.replace("\\", "/").lstrip("/")
            if "/" not in raw_name:
                continue
            rel_path = raw_name.split("/", 1)[1].strip("/")
            if not rel_path or is_excluded_path(rel_path):
                continue
            if len(all_paths) < MAX_ALL_PATHS:
                all_paths.append(rel_path)
            if not is_text_indexable(rel_path):
                continue
            if member.size > MAX_FILE_BYTES:
                continue
            if len(file_texts) >= MAX_INDEXED_FILES:
                skipped_reason = f"Đạt giới hạn {MAX_INDEXED_FILES} file chỉ mục."
                continue
            extracted = tf.extractfile(member)
            if extracted is None:
                continue
            chunk = extracted.read(MAX_FILE_BYTES + 1)
            if len(chunk) > MAX_FILE_BYTES or b"\x00" in chunk[:1024]:
                continue  # Skip oversized or binary files
            try:
                file_texts[rel_path] = chunk.decode("utf-8", errors="ignore")
            except Exception:
                continue

    return all_paths, file_texts, skipped_reason


def _fetch_commit_info(
    base_api: str,
    branch: str,
    headers: dict[str, str],
    timeout_s: float,
) -> tuple[str, str]:
    """Fetch latest commit SHA and headline message for branch."""
    try:
        ref_enc = quote(branch, safe="")
        resp = requests.get(f"{base_api}/commits/{ref_enc}", headers=headers, timeout=timeout_s)
        if resp.status_code == 200:
            data = resp.json()
            sha = str(data.get("sha") or "")
            msg = str((data.get("commit") or {}).get("message") or "").splitlines()[0][:140]
            return sha, msg
    except Exception:
        pass
    return "", ""


def _download_tarball_bytes(
    base_api: str,
    ref: str,
    headers: dict[str, str],
    timeout_s: tuple[float, float],
) -> tuple[bytes | None, int, Any, str]:
    """Download GitHub repository tarball in a single streaming request with strict size cap."""
    ref_enc = quote(ref, safe="")
    url = f"{base_api}/tarball/{ref_enc}"
    resp = requests.get(url, headers=headers, timeout=timeout_s, stream=True, allow_redirects=True)
    status = resp.status_code
    resp_headers = resp.headers
    if status != 200:
        resp.close()
        return None, status, resp_headers, ""
    buf = bytearray()
    try:
        for chunk in resp.iter_content(chunk_size=65536):
            if not chunk:
                continue
            buf.extend(chunk)
            if len(buf) > MAX_TARBALL_BYTES:
                return None, 413, resp_headers, "ARCHIVE_TOO_LARGE"
    finally:
        resp.close()
    return bytes(buf), 200, resp_headers, ""


def fetch_github_code_summary(
    repo_url: str,
    branch: str | None = None,
    github_token: str | None = None,
    timeout_s: float = 15.0,
    cache_dir: Path | None = None,
) -> dict[str, Any]:
    """Sync, extract, analyze, and index a GitHub repository in 1 tarball request."""
    parsed = parse_github_repo_url(repo_url, branch)
    if not parsed:
        return _empty_result(
            status="INVALID_URL",
            error="URL GitHub không đúng định dạng https://github.com/<owner>/<repo>",
        )
    owner, repo, req_branch = parsed
    repo_full_name = f"{owner}/{repo}"
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "LoadSense-CodeContext/4.0",
    }
    tok = (github_token or "").strip()
    if tok:
        headers["Authorization"] = f"Bearer {tok}"

    base_api = f"{GITHUB_API_BASE}/repos/{owner}/{repo}"
    try:
        meta_resp = requests.get(base_api, headers=headers, timeout=(8.0, timeout_s))
        rem, retry_after = _parse_rate_limit(meta_resp.headers)
        if meta_resp.status_code == 401:
            return _empty_result(
                status="AUTH_REQUIRED",
                repo_full_name=repo_full_name,
                error="GitHub Token không hợp lệ hoặc đã hết hạn (401).",
                rate_limit_remaining=rem,
            )
        if meta_resp.status_code == 403 or meta_resp.status_code == 429:
            if rem == 0 or meta_resp.status_code == 429:
                wait_hint = f" (~{retry_after}s)" if retry_after else ""
                return _empty_result(
                    status="RATE_LIMITED",
                    repo_full_name=repo_full_name,
                    error=f"Đã chạm giới hạn GitHub API (rate limit){wait_hint}. Hãy kết nối GitHub App/OAuth hoặc thêm Fine-Grained PAT.",
                    retry_after=retry_after,
                    rate_limit_remaining=rem,
                )
            return _empty_result(
                status="AUTH_REQUIRED",
                repo_full_name=repo_full_name,
                error="GitHub từ chối truy cập (403). Kiểm tra quyền Contents: Read của token/App.",
                rate_limit_remaining=rem,
            )
        if meta_resp.status_code == 404:
            return _empty_result(
                status="NOT_FOUND",
                repo_full_name=repo_full_name,
                error="Không tìm thấy repository trên GitHub hoặc thiếu quyền truy cập repo private.",
                rate_limit_remaining=rem,
            )
        meta_resp.raise_for_status()
        meta = meta_resp.json()
        target_branch = req_branch or meta.get("default_branch") or "main"

        commit_sha, commit_msg = _fetch_commit_info(base_api, target_branch, headers, timeout_s)
        tar_bytes, tar_status, tar_headers, tar_err = _download_tarball_bytes(
            base_api,
            commit_sha or target_branch,
            headers,
            (8.0, max(20.0, timeout_s)),
        )
        t_rem, t_retry = _parse_rate_limit(tar_headers)
        if t_rem is not None:
            rem = t_rem
        if tar_err == "ARCHIVE_TOO_LARGE" or tar_status == 413:
            return _empty_result(
                status="ARCHIVE_TOO_LARGE",
                repo_full_name=repo_full_name,
                error="Repository vượt quá giới hạn snapshot 25 MB.",
                rate_limit_remaining=rem,
            )
        if tar_status == 401:
            return _empty_result(
                status="AUTH_REQUIRED",
                repo_full_name=repo_full_name,
                error="Token không có quyền tải mã nguồn repo này (401).",
                rate_limit_remaining=rem,
            )
        if tar_status == 403 or tar_status == 429:
            return _empty_result(
                status="RATE_LIMITED" if (t_rem == 0 or tar_status == 429) else "FORBIDDEN",
                repo_full_name=repo_full_name,
                error="Không thể tải tarball từ GitHub (rate limit hoặc thiếu quyền Contents: Read).",
                retry_after=t_retry,
                rate_limit_remaining=rem,
            )
        if tar_status == 404:
            return _empty_result(
                status="NOT_FOUND",
                repo_full_name=repo_full_name,
                error=f"Không tìm thấy branch '{target_branch}' trên repository {repo_full_name}.",
                rate_limit_remaining=rem,
            )
        if tar_bytes is None or tar_status != 200:
            return _empty_result(
                status="ERROR",
                repo_full_name=repo_full_name,
                error=f"GitHub trả mã lỗi {tar_status} khi tải tarball.",
                rate_limit_remaining=rem,
            )

        all_paths, file_texts, skipped_reason = _extract_tarball_safely(tar_bytes)
        analysis = analyze_repository(file_texts, all_paths)

        summary: dict[str, Any] = {
            "connected": True,
            "status": "OK",
            "repoFullName": repo_full_name,
            "defaultBranch": target_branch,
            "commitSha": commit_sha,
            "commitMessage": commit_msg,
            "private": bool(meta.get("private", False)),
            "description": meta.get("description") or "",
            "language": meta.get("language") or "",
            "fileCount": len(all_paths),
            "filesScanned": len(all_paths),
            "filesIndexed": len(file_texts),
            "skippedReason": skipped_reason,
            "rateLimitRemaining": rem,
            "indexedAt": datetime.now(timezone.utc).isoformat(),
            "keyFilesRead": sorted(file_texts.keys())[:80],
            **analysis,
        }
        cache_key = save_repo_snapshot(
            repo_full_name=repo_full_name,
            branch=target_branch,
            commit_sha=commit_sha,
            file_texts=file_texts,
            all_paths=all_paths,
            summary=summary,
            cache_dir=cache_dir,
        )
        summary["indexKey"] = cache_key
        return summary
    except requests.Timeout:
        return _empty_result(
            status="TIMEOUT",
            repo_full_name=repo_full_name,
            error="Hết thời gian kết nối GitHub API khi tải snapshot repository.",
        )
    except tarfile.TarError:
        return _empty_result(
            status="ERROR",
            repo_full_name=repo_full_name,
            error="Archive tải từ GitHub không hợp lệ hoặc bị hỏng.",
        )
    except Exception as exc:
        logger.warning("GitHub context fetch error for %s: %s", repo_full_name, type(exc).__name__)
        return _empty_result(
            status="ERROR",
            repo_full_name=repo_full_name,
            error="Không thể đọc repository GitHub lúc này.",
        )
