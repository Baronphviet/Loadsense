"""Safe Disk-Backed Repository Code Index with BM25 Search & Read-Only File Slicing."""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import time
from collections import Counter
from pathlib import Path
from typing import Any

from .code_analyzer import is_excluded_path

DEFAULT_CACHE_DIR = Path(os.getenv("REPO_CACHE_DIR", "/tmp/loadsense-repo-cache"))
CACHE_TTL_SECONDS = int(os.getenv("REPO_CACHE_TTL_SECONDS", "1800"))
MAX_CACHED_REPOS = 20
MAX_CACHED_PATHS = int(os.getenv("GITHUB_CONTEXT_MAX_PATHS", "100000"))

_TOKEN_RE = re.compile(r"[A-Za-z0-9_./:-]{2,}")
_REDACT_PATTERNS = (
    re.compile(r"(gh[pousr]_[A-Za-z0-9_]{20,})"),
    re.compile(r"(github_pat_[A-Za-z0-9_]{20,})"),
    re.compile(r"(AKIA[0-9A-Z]{16})"),
    re.compile(r"(sk-[A-Za-z0-9_-]{20,})"),
    re.compile(r"(AIza[0-9A-Za-z_-]{30,})"),
    re.compile(r"(?i)(\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|password)\b\s*[:=]\s*[\"']?)[^\s\"',;}]{8,}"),
    re.compile(r"eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),
)


def _redact_secrets(text: str) -> str:
    out = text
    for pat in _REDACT_PATTERNS:
        out = pat.sub("[REDACTED_SECRET]", out)
    return out


def _tokenize(text: str) -> list[str]:
    return [t.lower() for t in _TOKEN_RE.findall(text or "")]


def _repo_cache_key(repo_full_name: str, ref: str = "") -> str:
    raw = f"{repo_full_name.strip().lower()}@{ref.strip() or 'default'}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


def _prune_old_caches(cache_dir: Path) -> None:
    try:
        entries = [p for p in cache_dir.glob("*.json") if p.is_file()]
        if len(entries) <= MAX_CACHED_REPOS:
            return
        entries.sort(key=lambda p: p.stat().st_mtime)
        for old in entries[: len(entries) - MAX_CACHED_REPOS]:
            old.unlink(missing_ok=True)
    except Exception:
        pass


def save_repo_snapshot(
    *,
    repo_full_name: str,
    branch: str,
    commit_sha: str,
    file_texts: dict[str, str],
    all_paths: list[str],
    summary: dict[str, Any],
    cache_dir: Path | None = None,
) -> str:
    """Persist a sanitized repository snapshot for fast BM25 search and on-demand file reading."""
    root = cache_dir or DEFAULT_CACHE_DIR
    root.mkdir(parents=True, exist_ok=True)
    key = _repo_cache_key(repo_full_name, commit_sha or branch)
    payload = {
        "repoFullName": repo_full_name,
        "branch": branch,
        "commitSha": commit_sha,
        "savedAt": time.time(),
        "allPaths": all_paths[:MAX_CACHED_PATHS],
        "files": {k: _redact_secrets(v) for k, v in file_texts.items() if not is_excluded_path(k)},
        "summary": summary,
    }
    target = root / f"{key}.json"
    tmp = root / f"{key}.tmp"
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp.replace(target)

    # Also update a branch-level pointer so callers knowing only (repo, branch) find the latest snapshot
    ptr_key = _repo_cache_key(repo_full_name, branch)
    if ptr_key != key:
        ptr = root / f"{ptr_key}.json"
        ptr_tmp = root / f"{ptr_key}.tmp"
        ptr_tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        ptr_tmp.replace(ptr)

    _prune_old_caches(root)
    return key


def load_repo_snapshot(
    repo_full_name: str,
    ref: str = "",
    cache_dir: Path | None = None,
    ignore_ttl: bool = False,
) -> dict[str, Any] | None:
    root = cache_dir or DEFAULT_CACHE_DIR
    key = _repo_cache_key(repo_full_name, ref)
    path = root / f"{key}.json"
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not ignore_ttl and (time.time() - float(data.get("savedAt") or 0)) > CACHE_TTL_SECONDS:
        return None
    return data


def list_repo_tree(snapshot: dict[str, Any], prefix: str = "", limit: int = 80) -> list[str]:
    norm_prefix = (prefix or "").replace("\\", "/").lstrip("/")
    paths = snapshot.get("allPaths") or []
    filtered = [p for p in paths if not norm_prefix or p.startswith(norm_prefix)]
    return filtered[: max(1, min(300, limit))]


def read_repo_file(
    snapshot: dict[str, Any],
    file_path: str,
    start_line: int = 1,
    end_line: int = 160,
) -> dict[str, Any]:
    clean_path = (file_path or "").replace("\\", "/").lstrip("/")
    if not clean_path or is_excluded_path(clean_path):
        return {"ok": False, "error": "Đường dẫn file không hợp lệ hoặc nằm trong danh sách bị chặn bảo mật."}
    files = snapshot.get("files") or {}
    content = files.get(clean_path)
    if content is None:
        return {"ok": False, "error": f"File '{clean_path}' chưa có trong chỉ mục snapshot."}
    lines = content.splitlines()
    total = len(lines)
    s = max(1, int(start_line or 1))
    e = min(total, max(s, int(end_line or (s + 159))), s + 240)
    numbered = "\n".join(f"{idx}: {lines[idx - 1]}" for idx in range(s, e + 1))
    return {
        "ok": True,
        "path": clean_path,
        "startLine": s,
        "endLine": e,
        "totalLines": total,
        "content": _redact_secrets(numbered),
    }


def search_repo_code(
    snapshot: dict[str, Any],
    query: str,
    path_prefix: str = "",
    limit: int = 8,
) -> list[dict[str, Any]]:
    """BM25 search across indexed repository files returning matched file, line, and snippet."""
    q_tokens = _tokenize(query)
    if not q_tokens:
        return []
    files: dict[str, str] = snapshot.get("files") or {}
    norm_prefix = (path_prefix or "").replace("\\", "/").lstrip("/")
    docs: list[tuple[str, str, list[str], Counter[str]]] = []
    df: Counter[str] = Counter()

    for fpath, text in files.items():
        if norm_prefix and not fpath.startswith(norm_prefix):
            continue
        toks = _tokenize(fpath + " " + text)
        if not toks:
            continue
        tf = Counter(toks)
        for t in tf:
            df[t] += 1
        docs.append((fpath, text, toks, tf))

    if not docs:
        return []

    n_docs = len(docs)
    avgdl = sum(len(d[2]) for d in docs) / max(1, n_docs)
    k1, b = 1.5, 0.75

    scored: list[tuple[float, str, str]] = []
    for fpath, text, toks, tf in docs:
        dl = len(toks)
        score = 0.0
        for qt in set(q_tokens):
            f_qt = tf.get(qt, 0)
            if not f_qt:
                continue
            idf = math.log(1.0 + (n_docs - df[qt] + 0.5) / (df[qt] + 0.5))
            denom = f_qt + k1 * (1 - b + b * dl / max(1.0, avgdl))
            score += idf * (f_qt * (k1 + 1)) / denom
            if qt in fpath.lower():
                score += idf * 0.6
        if score > 0:
            scored.append((score, fpath, text))

    scored.sort(key=lambda x: -x[0])
    results: list[dict[str, Any]] = []
    for score, fpath, text in scored[: max(1, min(20, limit))]:
        lines = text.splitlines()
        best_idx = 0
        best_hits = -1
        for i, line in enumerate(lines):
            low = line.lower()
            hits = sum(1 for qt in set(q_tokens) if qt in low)
            if hits > best_hits:
                best_hits = hits
                best_idx = i
        start = max(0, best_idx - 2)
        end = min(len(lines), best_idx + 5)
        snippet = "\n".join(f"{j + 1}: {lines[j][:180]}" for j in range(start, end))
        results.append({
            "file": fpath,
            "line": best_idx + 1,
            "score": round(score, 3),
            "snippet": _redact_secrets(snippet),
        })
    return results


def build_compact_code_brief(code_summary: dict[str, Any] | None, max_chars: int = 8000) -> str:
    """Format structured codeSummary into a high-signal prompt brief without destructive [:4000] slicing."""
    cs = code_summary or {}
    if not cs.get("connected"):
        return ""
    lines = [
        f"Repository: {cs.get('repoFullName', '')} (branch: {cs.get('defaultBranch', '')}, sha: {str(cs.get('commitSha') or '')[:8]})",
        f"Frameworks: {', '.join(cs.get('frameworks') or []) or cs.get('language') or 'Unknown'}",
        f"Files: scanned={cs.get('filesScanned', cs.get('fileCount', 0))}, indexed={cs.get('filesIndexed', 0)}",
    ]
    endpoints = cs.get("endpoints") or []
    if endpoints:
        lines.append("\nEndpoints:")
        for ep in endpoints[:45]:
            guard = f" [guard: {ep['authGuard']}]" if ep.get("authGuard") else ""
            lines.append(f"- {ep.get('method', 'ANY')} {ep.get('path', '/')} ({ep.get('file', '')}:{ep.get('line', 1)}){guard}")
    elif cs.get("detectedApis"):
        lines.append(f"\nAPIs: {', '.join(cs['detectedApis'][:40])}")

    fe_routes = cs.get("frontendRoutes") or []
    if fe_routes:
        lines.append("\nFrontend Routes:")
        lines.append(", ".join(r.get("route", "") for r in fe_routes[:35] if r.get("route")))
    elif cs.get("detectedRoutes"):
        lines.append(f"\nRoutes: {', '.join(cs['detectedRoutes'][:35])}")

    if cs.get("rbacGuards"):
        lines.append("\nRBAC Guards:")
        for g in cs["rbacGuards"][:20]:
            lines.append(f"- {g}")

    if cs.get("validationHints"):
        lines.append("\nValidation Hints:")
        for v in cs["validationHints"][:20]:
            lines.append(f"- {v}")

    selectors = cs.get("uiSelectors") or []
    if selectors:
        sample = [f"{s['kind']}={s['value']}" for s in selectors[:35]]
        lines.append(f"\nUI Selectors: {', '.join(sample)}")

    if cs.get("dataModels"):
        lines.append(f"\nData Models: {', '.join(cs['dataModels'][:25])}")

    if cs.get("readmeExcerpt"):
        lines.append(f"\nREADME Excerpt:\n{cs['readmeExcerpt'][:1200]}")

    return "\n".join(lines)[:max_chars]
