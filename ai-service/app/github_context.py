"""Read-only GitHub Repository Context Engine (Tree API path index + bounded on-demand reads)."""
from __future__ import annotations

import logging
import os
import re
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
MAX_FILE_BYTES = int(os.getenv("GITHUB_CONTEXT_MAX_FILE_BYTES", str(128 * 1024)))
MAX_INDEXED_FILES = int(os.getenv("GITHUB_CONTEXT_MAX_FILES", "600"))
MAX_ALL_PATHS = int(os.getenv("GITHUB_CONTEXT_MAX_PATHS", "100000"))
MAX_READ_BYTES = int(os.getenv("GITHUB_CONTEXT_MAX_READ_BYTES", "300000"))
_REPO_TOKENS: dict[str, str] = {}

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


def _fetch_commit_tree_sha(base_api: str, commit_sha: str, headers: dict[str, str], timeout_s: float) -> str:
    response = requests.get(f"{base_api}/git/commits/{quote(commit_sha, safe='')}", headers=headers, timeout=(8.0, timeout_s))
    response.raise_for_status()
    return str((response.json().get("tree") or {}).get("sha") or "")


def _safe_tree_blob(path: str, size: int) -> bool:
    return bool(path and not is_excluded_path(path) and is_text_indexable(path) and 0 <= size <= MAX_FILE_BYTES)


def _fetch_tree_without_truncation(base_api: str, root_tree_sha: str, headers: dict[str, str], timeout_s: float) -> tuple[list[str], bool]:
    """Walk direct tree entries by SHA, avoiding GitHub's recursive tree truncation."""
    pending = [(root_tree_sha, "")]
    paths: list[str] = []
    capped = False
    while pending:
        tree_sha, prefix = pending.pop()
        response = requests.get(f"{base_api}/git/trees/{quote(tree_sha, safe='')}", headers=headers, timeout=(8.0, timeout_s))
        response.raise_for_status()
        data = response.json()
        if data.get("truncated"):
            raise RuntimeError("GitHub truncated a non-recursive directory tree; refusing to report an incomplete path index.")
        for item in data.get("tree", []):
            name = str(item.get("path") or "")
            path = f"{prefix}/{name}".strip("/")
            if item.get("type") == "tree":
                pending.append((str(item.get("sha") or ""), path))
            elif item.get("type") == "blob":
                try:
                    size = int(item.get("size") or 0)
                except (TypeError, ValueError):
                    continue
                if _safe_tree_blob(path, size):
                    if len(paths) >= MAX_ALL_PATHS:
                        capped = True
                        pending.clear()
                        break
                    paths.append(path)
    return paths, capped


def _bounded_response_bytes(url: str, headers: dict[str, str], max_bytes: int) -> tuple[bytes | None, int]:
    response = requests.get(url, headers=headers, timeout=(8.0, 15.0), stream=True)
    try:
        if response.status_code != 200:
            return None, response.status_code
        body = bytearray()
        for chunk in response.iter_content(chunk_size=16384):
            if chunk:
                body.extend(chunk)
                if len(body) > max_bytes:
                    return None, 413
        return bytes(body), 200
    finally:
        response.close()


def retrieve_github_code(
    repo_full_name: str,
    ref: str,
    query: str,
    limit: int = 5,
    total_bytes: int = MAX_READ_BYTES,
    cache_dir: Path | None = None,
    github_token: str | None = None,
) -> dict[str, Any]:
    """Rank the saved path tree, then read a small set of relevant files from GitHub."""
    from .repo_index import _redact_secrets, load_repo_snapshot
    snapshot = load_repo_snapshot(repo_full_name, ref, cache_dir=cache_dir, ignore_ttl=True)
    if not snapshot:
        return {"ok": False, "error": "Chưa có danh sách file repository; hãy đồng bộ lại GitHub."}
    paths = snapshot.get("allPaths") or []
    terms = {term.lower() for term in re.findall(r"[A-Za-z0-9_./:-]{2,}", query or "")}
    ranked = sorted(paths, key=lambda path: (-sum(term in path.lower() for term in terms), path.lower()))
    selected = [path for path in ranked if any(term in path.lower() for term in terms)][:max(1, min(10, limit))]
    if not selected and paths:
        selected = paths[:max(1, min(3, limit))]
    token = (github_token or "").strip() or _REPO_TOKENS.get(f"{repo_full_name.lower()}@{snapshot.get('commitSha') or ref}", "")
    owner, repo = repo_full_name.split("/", 1)
    headers = {"Accept": "application/vnd.github.raw", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "LoadSense-CodeContext/5.0"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    chunks: list[str] = []
    issues: list[str] = []
    bytes_read = 0
    for path in selected:
        remaining = total_bytes - bytes_read
        if remaining <= 0:
            issues.append(f"Đạt giới hạn tổng dung lượng đọc {total_bytes} byte.")
            break
        url = f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(path, safe='/')}?ref={quote(str(snapshot.get('commitSha') or ref), safe='')}"
        try:
            raw, status = _bounded_response_bytes(url, headers, min(MAX_FILE_BYTES, remaining))
            if status != 200 or raw is None:
                issues.append(f"{path}: " + (f"vượt giới hạn {MAX_FILE_BYTES} byte" if status == 413 else f"GitHub HTTP {status}"))
                continue
            if b"\x00" in raw[:1024]:
                issues.append(f"{path}: file nhị phân, đã bỏ qua")
                continue
            bytes_read += len(raw)
            content = _redact_secrets(raw.decode("utf-8", errors="replace"))
            chunks.append(f"---\nSource: {repo_full_name}@{snapshot.get('commitSha')}:{path}\n{content}")
        except requests.RequestException:
            issues.append(f"{path}: lỗi mạng khi đọc file")
    return {"ok": bool(chunks), "context": "\n\n".join(chunks), "paths": [chunk.splitlines()[1].rsplit(":", 1)[-1] for chunk in chunks], "bytesRead": bytes_read, "issues": issues, "treeSize": len(paths)}


def read_github_file(
    repo_full_name: str,
    ref: str,
    path: str,
    start_line: int = 1,
    end_line: int = 160,
    cache_dir: Path | None = None,
    github_token: str | None = None,
) -> dict[str, Any]:
    from .repo_index import _redact_secrets, load_repo_snapshot
    snapshot = load_repo_snapshot(repo_full_name, ref, cache_dir=cache_dir, ignore_ttl=True)
    clean = (path or "").replace("\\", "/").lstrip("/")
    if not snapshot or clean not in (snapshot.get("allPaths") or []) or is_excluded_path(clean):
        return {"ok": False, "error": "File không nằm trong danh sách repository đã lọc."}
    owner, repo = repo_full_name.split("/", 1)
    headers = {"Accept": "application/vnd.github.raw", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "LoadSense-CodeContext/5.0"}
    token = (github_token or "").strip() or _REPO_TOKENS.get(f"{repo_full_name.lower()}@{snapshot.get('commitSha') or ref}", "")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    url = f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(clean, safe='/')}?ref={quote(str(snapshot.get('commitSha') or ref), safe='')}"
    try:
        raw, status = _bounded_response_bytes(url, headers, MAX_FILE_BYTES)
        if status != 200 or raw is None:
            return {"ok": False, "error": f"GitHub không đọc được file (HTTP {status})."}
        if b"\x00" in raw[:1024]:
            return {"ok": False, "error": f"File vượt giới hạn {MAX_FILE_BYTES} byte hoặc là file nhị phân."}
        lines = _redact_secrets(raw.decode("utf-8", errors="replace")).splitlines()
        start = max(1, int(start_line or 1))
        end = min(len(lines), max(start, min(int(end_line or start + 159), start + 240)))
        return {"ok": True, "path": clean, "startLine": start, "endLine": end, "totalLines": len(lines), "content": "\n".join(f"{index}: {lines[index - 1]}" for index in range(start, end + 1))}
    except requests.RequestException:
        return {"ok": False, "error": "Lỗi mạng khi đọc file từ GitHub."}


def fetch_github_code_summary(
    repo_url: str,
    branch: str | None = None,
    github_token: str | None = None,
    timeout_s: float = 15.0,
    cache_dir: Path | None = None,
) -> dict[str, Any]:
    """Index safe repository paths via Git Trees API; fetch file contents only on demand."""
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
        tree_ref = commit_sha or target_branch
        tree_resp = requests.get(f"{base_api}/git/trees/{quote(tree_ref, safe='')}", params={"recursive": "1"}, headers=headers, timeout=(8.0, timeout_s))
        rem, retry_after = _parse_rate_limit(tree_resp.headers)
        if tree_resp.status_code == 401:
            return _empty_result(status="AUTH_REQUIRED", repo_full_name=repo_full_name, error="GitHub Token không hợp lệ hoặc đã hết hạn. Kiểm tra quyền Contents: Read.", rate_limit_remaining=rem)
        if tree_resp.status_code in (403, 429):
            return _empty_result(status="RATE_LIMITED", repo_full_name=repo_full_name, error="GitHub API đã hết hạn mức hoặc từ chối quyền đọc repository.", retry_after=retry_after, rate_limit_remaining=rem)
        if tree_resp.status_code == 404:
            return _empty_result(status="NOT_FOUND", repo_full_name=repo_full_name, error=f"Không tìm thấy branch '{target_branch}' hoặc repository không được cấp quyền.", rate_limit_remaining=rem)
        tree_resp.raise_for_status()
        tree_data = tree_resp.json()
        tree_truncated = bool(tree_data.get("truncated"))
        raw_entries = tree_data.get("tree", [])
        eligible_paths: list[str] = []
        skipped_count = 0
        path_index_capped = False
        if tree_truncated:
            tree_sha = _fetch_commit_tree_sha(base_api, commit_sha, headers, timeout_s)
            if not tree_sha:
                raise RuntimeError("GitHub commit response did not include a tree SHA.")
            eligible_paths, path_index_capped = _fetch_tree_without_truncation(base_api, tree_sha, headers, timeout_s)
        else:
            for item in raw_entries:
                if item.get("type") != "blob":
                    continue
                path = str(item.get("path") or "")
                try:
                    size = int(item.get("size") or 0)
                except (TypeError, ValueError):
                    size = MAX_FILE_BYTES + 1
                if _safe_tree_blob(path, size):
                    eligible_paths.append(path)
                elif path:
                    skipped_count += 1
        selected_paths = sorted(set(eligible_paths))[:MAX_ALL_PATHS]
        path_index_capped = path_index_capped or len(set(eligible_paths)) > MAX_ALL_PATHS
        if not selected_paths:
            return _empty_result(
                status="NO_FILES",
                repo_full_name=repo_full_name,
                error=(f"GitHub trả về {len(raw_entries)} tree entry nhưng không có file source/tài liệu phù hợp "
                       f"sau khi loại secret, binary, dependency, file build và file lớn hơn {MAX_FILE_BYTES} byte."),
                rate_limit_remaining=rem,
            ) | {"defaultBranch": target_branch, "commitSha": commit_sha, "treeTruncated": tree_truncated, "treeEntries": len(raw_entries), "filesScanned": 0, "filesIndexed": 0, "fileCount": 0}

        # Save paths only; source contents are fetched in bounded reads when the Agent needs them.
        file_texts: dict[str, str] = {}
        analysis = analyze_repository(file_texts, selected_paths)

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
            "fileCount": len(selected_paths),
            "filesScanned": len(selected_paths),
            "filesIndexed": 0,
            "sourceMode": "on-demand",
            "treeEntries": len(raw_entries),
            "filteredFiles": skipped_count,
            "skippedReason": (f"{skipped_count} file bị loại theo bộ lọc source/secret/binary/size." if skipped_count else "") + (f" Danh sách giới hạn ở {MAX_ALL_PATHS} đường dẫn." if path_index_capped else ""),
            "treeTruncated": tree_truncated,
            "treeTraversalComplete": not path_index_capped,
            "rateLimitRemaining": rem,
            "indexedAt": datetime.now(timezone.utc).isoformat(),
            "keyFilesRead": [],
            **analysis,
        }
        cache_key = save_repo_snapshot(
            repo_full_name=repo_full_name,
            branch=target_branch,
            commit_sha=commit_sha,
            file_texts=file_texts,
            all_paths=selected_paths,
            summary=summary,
            cache_dir=cache_dir,
        )
        summary["indexKey"] = cache_key
        _REPO_TOKENS[f"{repo_full_name.lower()}@{commit_sha}"] = tok
        logger.info(
            "GitHub tree indexed repo=%s branch=%s commit=%s entries=%d eligible_paths=%d truncated=%s traversal_complete=%s filtered=%d",
            repo_full_name,
            target_branch,
            commit_sha[:12],
            len(raw_entries),
            len(selected_paths),
            tree_truncated,
            not path_index_capped,
            skipped_count,
        )
        return summary
    except requests.Timeout:
        return _empty_result(
            status="TIMEOUT",
            repo_full_name=repo_full_name,
            error="Hết thời gian kết nối GitHub API khi lấy danh sách file repository.",
        )
    except requests.ConnectionError:
        return _empty_result(status="NETWORK_ERROR", repo_full_name=repo_full_name, error="Không thể kết nối tới GitHub API. Hãy thử đồng bộ lại sau.")
    except requests.HTTPError as exc:
        code = getattr(getattr(exc, "response", None), "status_code", 0)
        status = "AUTH_REQUIRED" if code == 401 else "RATE_LIMITED" if code in (403, 429) else "NOT_FOUND" if code == 404 else "ERROR"
        message = "GitHub Token không hợp lệ hoặc đã hết hạn." if code == 401 else "GitHub từ chối quyền hoặc đã chạm rate limit." if code in (403, 429) else f"Không tìm thấy repository/branch (HTTP {code})." if code == 404 else "GitHub API trả lỗi khi lập danh sách file."
        return _empty_result(status=status, repo_full_name=repo_full_name, error=message)
    except Exception as exc:
        logger.warning("GitHub context fetch error for %s: %s", repo_full_name, type(exc).__name__)
        return _empty_result(
            status="ERROR",
            repo_full_name=repo_full_name,
            error="Không thể đọc repository GitHub lúc này.",
        )
