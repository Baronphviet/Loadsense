"""Document text extractor supporting PDF (max 10 MB via pypdf) and text/Markdown/JSON/YAML specs."""
from __future__ import annotations

import io
import os
from typing import Any

MAX_DOC_BYTES = 10 * 1024 * 1024  # 10 MB hard cap
MAX_EXTRACTED_CHARS = 200_000

TEXT_EXTENSIONS = frozenset({
    ".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".csv",
    ".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".java",
    ".kt", ".go", ".cs", ".rb", ".php", ".rs", ".vue", ".svelte",
    ".html", ".sql", ".prisma", ".xml", ".toml", ".graphql", ".gql",
})


def _ext_of(filename: str) -> str:
    _, ext = os.path.splitext((filename or "").strip().lower())
    return ext


def extract_document_text(filename: str, raw_bytes: bytes, content_type: str = "") -> dict[str, Any]:
    """Extract plain text from uploaded PDF (max 10 MB) or UTF-8 text/Markdown/code files."""
    clean_name = os.path.basename((filename or "document").replace("\\", "/")).strip() or "document"
    size_bytes = len(raw_bytes or b"")
    if size_bytes == 0:
        return {"ok": False, "code": "EMPTY_FILE", "error": "File tải lên đang rỗng.", "filename": clean_name, "sizeBytes": 0}
    if size_bytes > MAX_DOC_BYTES:
        return {
            "ok": False,
            "code": "FILE_TOO_LARGE",
            "error": "Tài liệu vượt quá giới hạn tối đa 10 MB.",
            "filename": clean_name,
            "sizeBytes": size_bytes,
        }

    ext = _ext_of(clean_name)
    is_pdf = ext == ".pdf" or (content_type or "").lower() == "application/pdf"

    if is_pdf:
        if not raw_bytes[:1024].lstrip().startswith(b"%PDF-"):
            return {
                "ok": False,
                "code": "INVALID_PDF",
                "error": "File không phải định dạng PDF hợp lệ.",
                "filename": clean_name,
                "sizeBytes": size_bytes,
            }
        try:
            from pypdf import PdfReader
        except ImportError:
            return {
                "ok": False,
                "code": "PDF_ENGINE_MISSING",
                "error": "Máy chủ AI chưa cài thư viện pypdf để đọc file PDF.",
                "filename": clean_name,
                "sizeBytes": size_bytes,
            }
        try:
            reader = PdfReader(io.BytesIO(raw_bytes))
            if getattr(reader, "is_encrypted", False):
                try:
                    reader.decrypt("")
                except Exception:
                    return {
                        "ok": False,
                        "code": "ENCRYPTED_PDF",
                        "error": "File PDF đang bị khóa mật khẩu, không thể trích xuất nội dung.",
                        "filename": clean_name,
                        "sizeBytes": size_bytes,
                    }
            page_count = len(reader.pages)
            chunks: list[str] = []
            total_chars = 0
            truncated = False
            for idx, page in enumerate(reader.pages, start=1):
                txt = (page.extract_text() or "").strip()
                if not txt:
                    continue
                block = f"## Trang {idx}\n{txt}"
                if total_chars + len(block) > MAX_EXTRACTED_CHARS:
                    remain = max(0, MAX_EXTRACTED_CHARS - total_chars)
                    if remain > 0:
                        chunks.append(block[:remain])
                        total_chars += remain
                    truncated = True
                    break
                chunks.append(block)
                total_chars += len(block) + 2

            extracted = "\n\n".join(chunks).strip()
            if not extracted:
                return {
                    "ok": False,
                    "code": "SCANNED_PDF_NO_TEXT",
                    "error": "PDF không có lớp văn bản (có thể là PDF scan/ảnh). Vui lòng dùng PDF chứa text hoặc file Markdown.",
                    "filename": clean_name,
                    "sizeBytes": size_bytes,
                    "pageCount": page_count,
                }
            return {
                "ok": True,
                "filename": clean_name,
                "mimeType": "application/pdf",
                "sizeBytes": size_bytes,
                "pageCount": page_count,
                "charCount": len(extracted),
                "truncated": truncated,
                "extractedText": extracted,
            }
        except Exception as exc:
            return {
                "ok": False,
                "code": "PDF_PARSE_ERROR",
                "error": f"Không thể đọc file PDF ({type(exc).__name__}).",
                "filename": clean_name,
                "sizeBytes": size_bytes,
            }

    if ext and ext not in TEXT_EXTENSIONS:
        return {
            "ok": False,
            "code": "UNSUPPORTED_FILE_TYPE",
            "error": f"Định dạng '{ext}' chưa được hỗ trợ. Hãy chọn PDF, Markdown (.md), TXT, JSON hoặc YAML.",
            "filename": clean_name,
            "sizeBytes": size_bytes,
        }

    if b"\x00" in raw_bytes[:2048]:
        return {
            "ok": False,
            "code": "BINARY_FILE",
            "error": "File chứa dữ liệu nhị phân không phải văn bản.",
            "filename": clean_name,
            "sizeBytes": size_bytes,
        }

    text = raw_bytes.decode("utf-8", errors="ignore").strip()
    truncated = len(text) > MAX_EXTRACTED_CHARS
    if truncated:
        text = text[:MAX_EXTRACTED_CHARS]
    return {
        "ok": True,
        "filename": clean_name,
        "mimeType": content_type or "text/plain",
        "sizeBytes": size_bytes,
        "pageCount": 1,
        "charCount": len(text),
        "truncated": truncated,
        "extractedText": text,
    }
