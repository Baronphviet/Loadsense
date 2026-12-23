"""Unit tests for PDF & text document extractor (max 10 MB, magic bytes, scanned PDF detection)."""
from __future__ import annotations

import io
import unittest

from pypdf import PdfWriter

from app.pdf_extractor import MAX_DOC_BYTES, extract_document_text


def _minimal_text_pdf(text: str = "REQ-001: Users can log in with email and password.") -> bytes:
    """Create a valid single-page PDF containing extractable text without external binaries."""
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 12 Tf 72 720 Td ({escaped}) Tj ET".encode("latin-1")
    objects = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n",
        b"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
        f"5 0 obj << /Length {len(stream)} >> stream\n".encode("latin-1") + stream + b"\nendstream endobj\n",
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(out.tell())
        out.write(obj)
    xref_pos = out.tell()
    out.write(f"xref\n0 {len(offsets)}\n".encode("latin-1"))
    out.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.write(f"{off:010d} 00000 n \n".encode("latin-1"))
    out.write(f"trailer << /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin-1"))
    return out.getvalue()


class TestPdfExtractor(unittest.TestCase):
    def test_extract_valid_pdf_text(self) -> None:
        raw = _minimal_text_pdf("REQ-001: Users can log in safely.")
        res = extract_document_text("prd.pdf", raw, "application/pdf")
        self.assertTrue(res["ok"])
        self.assertEqual(res["pageCount"], 1)
        self.assertEqual(res["filename"], "prd.pdf")
        self.assertIn("REQ-001", res["extractedText"])
        self.assertIn("Trang 1", res["extractedText"])

    def test_reject_fake_pdf_magic_bytes(self) -> None:
        res = extract_document_text("fake.pdf", b"not actually a pdf", "application/pdf")
        self.assertFalse(res["ok"])
        self.assertEqual(res["code"], "INVALID_PDF")

    def test_reject_oversized_file_over_10mb(self) -> None:
        res = extract_document_text("huge.pdf", b"%PDF-1.4" + b"0" * (MAX_DOC_BYTES + 10), "application/pdf")
        self.assertFalse(res["ok"])
        self.assertEqual(res["code"], "FILE_TOO_LARGE")

    def test_detect_scanned_pdf_without_text_layer(self) -> None:
        writer = PdfWriter()
        writer.add_blank_page(width=300, height=300)
        buf = io.BytesIO()
        writer.write(buf)
        res = extract_document_text("scan.pdf", buf.getvalue(), "application/pdf")
        self.assertFalse(res["ok"])
        self.assertEqual(res["code"], "SCANNED_PDF_NO_TEXT")

    def test_extract_markdown_spec(self) -> None:
        res = extract_document_text("spec.md", "# Title\n- Rule 1".encode("utf-8"), "text/markdown")
        self.assertTrue(res["ok"])
        self.assertIn("# Title", res["extractedText"])


if __name__ == "__main__":
    unittest.main()
