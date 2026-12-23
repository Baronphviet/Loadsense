"""Structured Context Engine for Loadsense V2 (zero arbitrary 4,000-char PRD truncation).

Supports:
- Heading-aware Markdown/PRD chunking preserving ``section_citation`` and ``REQ-xxx`` IDs.
- Structured OpenAPI 3.x / Swagger 2.x parsing per endpoint.
- Pure-Python BM25/TF-IDF retrieval index for on-demand context selection.
"""
from __future__ import annotations

import json
import math
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

_REQ_CODE_RE = re.compile(r"\b(REQ-\d{2,4})\b", re.IGNORECASE)
_HEADING_RE = re.compile(r"^(#{1,4})\s+(.+?)\s*$")
_TOKEN_RE = re.compile(r"[a-zA-Z0-9_À-ỹ-]{2,}")


def _tokenize(text: str) -> list[str]:
    return [tok.lower() for tok in _TOKEN_RE.findall(str(text or ""))]


def _extract_req_codes(text: str) -> list[str]:
    seen: list[str] = []
    for m in _REQ_CODE_RE.finditer(str(text or "")):
        code = m.group(1).upper()
        if code not in seen:
            seen.append(code)
    return seen


@dataclass
class ContextChunk:
    """Single retrievable unit of project knowledge with durable source citation."""

    chunk_id: str
    source_name: str
    source_type: str  # "PRD" | "OPENAPI" | "CODE" | "QA"
    heading: str
    section_citation: str
    text: str
    req_codes: list[str] = field(default_factory=list)
    tokens: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "chunkId": self.chunk_id,
            "sourceName": self.source_name,
            "sourceType": self.source_type,
            "heading": self.heading,
            "sectionCitation": self.section_citation,
            "text": self.text,
            "reqCodes": list(self.req_codes),
        }


def chunk_markdown_document(
    text: str,
    source_name: str = "PRD",
    *,
    max_chunk_chars: int = 2200,
) -> list[ContextChunk]:
    """Split arbitrarily long Markdown/PRD documents by headings without losing citations."""
    raw = str(text or "").strip()
    if not raw:
        return []

    lines = raw.splitlines()
    sections: list[tuple[str, str, list[str]]] = []
    heading_stack: dict[int, str] = {}
    cur_heading = source_name
    cur_citation = source_name
    cur_lines: list[str] = []

    def _flush() -> None:
        body = "\n".join(cur_lines).strip()
        if body:
            sections.append((cur_heading, cur_citation, body.split("\n\n")))
        cur_lines.clear()

    for line in lines:
        hm = _HEADING_RE.match(line)
        if hm:
            _flush()
            level = len(hm.group(1))
            title = hm.group(2).strip()
            heading_stack[level] = title
            for deeper in [k for k in list(heading_stack) if k > level]:
                del heading_stack[deeper]
            cur_heading = title
            trail = " > ".join(heading_stack[k] for k in sorted(heading_stack))
            cur_citation = f"{source_name} § {trail}"
        else:
            cur_lines.append(line)
    _flush()

    if not sections:
        sections = [(source_name, source_name, raw.split("\n\n"))]

    chunks: list[ContextChunk] = []
    for sec_heading, sec_citation, paragraphs in sections:
        buf = ""
        part_idx = 0
        for para in paragraphs:
            p = para.strip()
            if not p:
                continue
            if buf and len(buf) + len(p) + 2 > max_chunk_chars:
                part_idx += 1
                cit = sec_citation if part_idx == 1 else f"{sec_citation} (part {part_idx})"
                chunks.append(ContextChunk(
                    chunk_id=f"{source_name}:{len(chunks) + 1}",
                    source_name=source_name,
                    source_type="PRD",
                    heading=sec_heading,
                    section_citation=cit,
                    text=buf,
                    req_codes=_extract_req_codes(f"{sec_heading}\n{buf}"),
                    tokens=_tokenize(f"{sec_heading} {buf}"),
                ))
                buf = p
            else:
                buf = f"{buf}\n\n{p}".strip() if buf else p
        if buf:
            part_idx += 1
            cit = sec_citation if part_idx == 1 else f"{sec_citation} (part {part_idx})"
            chunks.append(ContextChunk(
                chunk_id=f"{source_name}:{len(chunks) + 1}",
                source_name=source_name,
                source_type="PRD",
                heading=sec_heading,
                section_citation=cit,
                text=buf,
                req_codes=_extract_req_codes(f"{sec_heading}\n{buf}"),
                tokens=_tokenize(f"{sec_heading} {buf}"),
            ))
    return chunks


def parse_openapi_spec(raw_spec: str | dict[str, Any] | None, source_name: str = "OpenAPI") -> list[ContextChunk]:
    """Parse OpenAPI 3.x / Swagger JSON into structured per-endpoint ``ContextChunk`` entries."""
    if not raw_spec:
        return []
    spec: dict[str, Any] | None = None
    if isinstance(raw_spec, dict):
        spec = raw_spec
    elif isinstance(raw_spec, str):
        try:
            loaded = json.loads(raw_spec)
            if isinstance(loaded, dict):
                spec = loaded
        except ValueError:
            return []
    if not spec:
        return []

    paths = spec.get("paths") or {}
    if not isinstance(paths, dict):
        return []

    chunks: list[ContextChunk] = []
    http_methods = ("get", "post", "put", "patch", "delete", "head", "options")
    for path, path_item in paths.items():
        if not isinstance(path_item, dict):
            continue
        for method in http_methods:
            op = path_item.get(method)
            if not isinstance(op, dict):
                continue
            m_up = method.upper()
            summary = str(op.get("summary") or op.get("description") or "").strip()
            params = [
                f"{p.get('name')} ({p.get('in')})"
                for p in (op.get("parameters") or [])
                if isinstance(p, dict) and p.get("name")
            ]
            req_fields: list[str] = []
            rb = op.get("requestBody") or {}
            if isinstance(rb, dict):
                content = rb.get("content") or {}
                for media in content.values():
                    if isinstance(media, dict):
                        schema = media.get("schema") or {}
                        props = schema.get("properties") or {}
                        if isinstance(props, dict):
                            req_fields.extend(str(k) for k in props.keys())
            res_codes = [f"{code}: {str((v or {}).get('description') or '').strip()}" for code, v in (op.get("responses") or {}).items() if isinstance(v, dict)]

            text_lines = [f"Endpoint: {m_up} {path}"]
            if summary:
                text_lines.append(f"Summary: {summary}")
            if params:
                text_lines.append(f"Parameters: {', '.join(params)}")
            if req_fields:
                text_lines.append(f"Request fields: {', '.join(req_fields)}")
            if res_codes:
                text_lines.append(f"Responses: {'; '.join(res_codes)}")
            body_text = "\n".join(text_lines)

            chunks.append(ContextChunk(
                chunk_id=f"{source_name}:{m_up}:{path}",
                source_name=source_name,
                source_type="OPENAPI",
                heading=f"{m_up} {path}",
                section_citation=f"{source_name} {m_up} {path}",
                text=body_text,
                req_codes=_extract_req_codes(body_text),
                tokens=_tokenize(body_text),
            ))
    return chunks


class ContextIndex:
    """Lightweight BM25 retrieval index over PRD chunks, OpenAPI endpoints, and code summaries."""

    def __init__(self) -> None:
        self.chunks: list[ContextChunk] = []
        self._doc_freqs: Counter[str] = Counter()
        self._chunk_tfs: list[Counter[str]] = []

    def add_chunks(self, new_chunks: list[ContextChunk]) -> None:
        for ch in new_chunks:
            if not ch.tokens:
                ch.tokens = _tokenize(f"{ch.heading} {ch.text}")
            tf = Counter(ch.tokens)
            self.chunks.append(ch)
            self._chunk_tfs.append(tf)
            for term in tf:
                self._doc_freqs[term] += 1

    def add_markdown(self, text: str, source_name: str = "PRD") -> int:
        added = chunk_markdown_document(text, source_name=source_name)
        self.add_chunks(added)
        return len(added)

    def add_openapi(self, raw_spec: str | dict[str, Any] | None, source_name: str = "OpenAPI") -> int:
        added = parse_openapi_spec(raw_spec, source_name=source_name)
        self.add_chunks(added)
        return len(added)

    def add_code_summary(self, code_summary: dict[str, Any] | None, source_name: str = "GitHub") -> int:
        if not isinstance(code_summary, dict) or not code_summary.get("connected"):
            return 0
        lines: list[str] = []
        if code_summary.get("repoFullName"):
            lines.append(f"Repo: {code_summary['repoFullName']}")
        if code_summary.get("frameworks"):
            lines.append(f"Frameworks: {', '.join(code_summary['frameworks'])}")
        if code_summary.get("detectedRoutes"):
            lines.append(f"Routes: {', '.join(code_summary['detectedRoutes'][:40])}")
        if code_summary.get("detectedApis"):
            lines.append(f"APIs: {', '.join(code_summary['detectedApis'][:50])}")
        if code_summary.get("rbacGuards"):
            lines.append(f"RBAC guards: {', '.join(code_summary['rbacGuards'][:25])}")
        if code_summary.get("validationHints"):
            lines.append(f"Validation hints: {', '.join(code_summary['validationHints'][:25])}")
        if code_summary.get("frontendApiCalls"):
            lines.append(f"Frontend API calls: {', '.join(code_summary['frontendApiCalls'][:30])}")
        if code_summary.get("readmeExcerpt"):
            lines.append(f"README:\n{code_summary['readmeExcerpt']}")
        text = "\n".join(lines).strip()
        if not text:
            return 0
        chunk = ContextChunk(
            chunk_id=f"{source_name}:summary",
            source_name=source_name,
            source_type="CODE",
            heading=f"Repository {code_summary.get('repoFullName', '')}".strip(),
            section_citation=f"{source_name} Summary",
            text=text,
            req_codes=_extract_req_codes(text),
            tokens=_tokenize(text),
        )
        self.add_chunks([chunk])
        return 1

    def search(self, query: str, *, top_k: int = 6, max_chars: int = 12000) -> list[ContextChunk]:
        if not self.chunks:
            return []
        q_tokens = _tokenize(query)
        q_reqs = set(_extract_req_codes(query))
        if not q_tokens and not q_reqs:
            return self.chunks[:top_k]

        n_docs = len(self.chunks)
        avg_len = sum(sum(tf.values()) for tf in self._chunk_tfs) / max(1, n_docs)
        k1 = 1.5
        b = 0.75

        scored: list[tuple[float, int]] = []
        for idx, ch in enumerate(self.chunks):
            tf = self._chunk_tfs[idx]
            doc_len = sum(tf.values()) or 1
            score = 0.0
            for qt in set(q_tokens):
                df = self._doc_freqs.get(qt, 0)
                if df == 0:
                    continue
                freq = tf.get(qt, 0)
                if freq == 0:
                    continue
                idf = math.log(1.0 + (n_docs - df + 0.5) / (df + 0.5))
                denom = freq + k1 * (1.0 - b + b * (doc_len / avg_len))
                score += idf * ((freq * (k1 + 1.0)) / denom)
            if q_reqs and any(rc in q_reqs for rc in ch.req_codes):
                score += 6.0
            if score > 0:
                scored.append((score, idx))

        scored.sort(key=lambda item: item[0], reverse=True)
        out: list[ContextChunk] = []
        used_chars = 0
        for _, idx in scored[:top_k]:
            ch = self.chunks[idx]
            if out and used_chars + len(ch.text) > max_chars:
                break
            out.append(ch)
            used_chars += len(ch.text)
        return out

    def all_requirement_chunks(self) -> list[ContextChunk]:
        return [c for c in self.chunks if c.req_codes or c.source_type in ("PRD", "OPENAPI")]

    def stats(self) -> dict[str, Any]:
        total_chars = sum(len(c.text) for c in self.chunks)
        req_codes = sorted({rc for c in self.chunks for rc in c.req_codes})
        return {
            "chunkCount": len(self.chunks),
            "totalChars": total_chars,
            "prdChunks": sum(1 for c in self.chunks if c.source_type == "PRD"),
            "openapiChunks": sum(1 for c in self.chunks if c.source_type == "OPENAPI"),
            "codeChunks": sum(1 for c in self.chunks if c.source_type == "CODE"),
            "reqCodesFound": req_codes,
        }
