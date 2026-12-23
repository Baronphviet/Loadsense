"""Authentication Discovery, Safe Auto Sign-Up & Exploration Markdown Doc Builder."""
from __future__ import annotations

import secrets
import string
from typing import Any
from urllib.parse import urlparse

from .browser_agent import _run_pw_command


def generate_test_account() -> dict[str, str]:
    alphabet = string.ascii_lowercase + string.digits
    tok = "".join(secrets.choice(alphabet) for _ in range(6))
    return {
        "roleName": "user",
        "username": f"ls_qa_{tok}",
        "email": f"ls_qa_{tok}@example.com",
        "password": f"LsQa!{tok.capitalize()}9",
        "fullName": "LoadSense QA",
    }


def attempt_auto_signup_and_login(
    target_url: str,
    allowed_hosts: list[str],
    signup_url: str | None = None,
) -> dict[str, Any]:
    """Attempt safe self-registration + login verification. Stops immediately on CAPTCHA/OTP."""
    parsed = urlparse(target_url)
    hosts = list(dict.fromkeys([*(allowed_hosts or []), *([parsed.hostname] if parsed.hostname else [])]))
    account = generate_test_account()
    results = list(_run_pw_command({
        "action": "auto_signup",
        "targetUrl": target_url,
        "signupUrl": signup_url or target_url,
        "candidateAccount": account,
        "allowedHosts": hosts,
    }))
    if not results:
        return {
            "ok": False,
            "status": "WORKER_ERROR",
            "reason": "Không nhận được phản hồi từ trình duyệt Chromium khi thử đăng ký.",
            "screenshot": "",
        }
    res = results[-1]
    if res.get("ok"):
        return {
            "ok": True,
            "status": "SUCCESS",
            "account": {
                "roleName": "user",
                "loginUrl": res.get("loginUrl") or target_url,
                "username": account["username"],
                "email": account["email"],
                "password": account["password"],
                "autoRegistered": True,
            },
            "postLoginUrl": res.get("postLoginUrl") or target_url,
            "screenshot": res.get("screenshot") or "",
            "message": f"Đã tự đăng ký và đăng nhập thành công tài khoản `{account['email']}`.",
        }
    return {
        "ok": False,
        "status": str(res.get("status") or "SIGNUP_FAILED"),
        "reason": str(res.get("reason") or res.get("error") or "Đăng ký tài khoản tự động thất bại."),
        "attemptedAccount": {"username": account["username"], "email": account["email"]},
        "screenshot": res.get("screenshot") or "",
    }


def build_exploration_markdown(
    base_url: str,
    notes: dict[str, Any],
    walkthrough_steps: list[dict[str, Any]] | None = None,
    code_summary: dict[str, Any] | None = None,
    auth_wall: dict[str, Any] | None = None,
) -> str:
    """Build a concise Vietnamese Markdown exploration document for the Overview panel."""
    lines = [
        f"# Tổng quan Khám phá: {urlparse(base_url).netloc or base_url}",
        "",
        f"**URL đích:** `{base_url}`",
        "",
        "## 1. Tổng quan Trang Đích",
        str(notes.get("appOverview") or "Đã truy cập và phân tích cấu trúc giao diện ứng dụng."),
        "",
    ]

    if walkthrough_steps:
        lines.append("## 2. Hành trình Chạy thử Luồng Đầu tiên")
        for idx, st in enumerate(walkthrough_steps, start=1):
            label = str(st.get("actionLabel") or st.get("label") or f"Bước {idx}")
            url = str(st.get("url") or base_url)
            title = str(st.get("title") or "").strip()
            suffix = f" — *{title}*" if title else ""
            lines.append(f"{idx}. **{label}** (`{url}`){suffix}")
        lines.append("")

    pages = notes.get("pagesVisited") or []
    forms = notes.get("formsFound") or []
    apis = notes.get("apisObserved") or []
    lines.append("## 3. Cấu trúc Trang, Biểu mẫu & API Đã Ghi nhận")
    lines.append(f"- **Trang đã mở:** {len(pages)}")
    lines.append(f"- **Biểu mẫu phát hiện:** {len(forms)}")
    lines.append(f"- **API XHR/Fetch ngầm:** {len(apis)}")
    if forms:
        lines.append("")
        lines.append("### Biểu mẫu nổi bật")
        for f in forms[:6]:
            lines.append(f"- `{f.get('method', 'POST')} {f.get('action') or f.get('page') or '/'}` ({f.get('inputCount', 0)} trường nhập liệu)")
    if apis:
        lines.append("")
        lines.append("### API XHR/Fetch")
        for a in apis[:8]:
            lines.append(f"- `{a.get('endpoint', '')}` (HTTP {a.get('status', 200)})")
    lines.append("")

    lines.append("## 4. Xác thực & Phân quyền")
    if auth_wall and auth_wall.get("detected"):
        lines.append(f"- **Phát hiện cổng đăng nhập (Login Wall)** tại `{auth_wall.get('loginUrl') or base_url}`.")
        if auth_wall.get("signupCandidates"):
            lines.append(f"- Tìm thấy {len(auth_wall['signupCandidates'])} đường dẫn/nút đăng ký tài khoản.")
        lines.append("- Cần cung cấp tài khoản test hoặc cho phép Agent tự đăng ký để kiểm thử sâu bên trong.")
    else:
        roles = ", ".join(notes.get("detectedRoles") or ["guest"])
        lines.append(f"- Không phát hiện Login Wall ở trang gốc. Vai trò nhận diện: `{roles}`.")

    if code_summary and code_summary.get("connected"):
        lines.append("")
        lines.append("## 5. Ngữ cảnh Mã nguồn GitHub")
        lines.append(f"- Kho mã: `{code_summary.get('repoFullName', '')}`")
        if code_summary.get("frameworks"):
            lines.append(f"- Framework: {', '.join(code_summary['frameworks'])}")

    return "\n".join(lines).strip()
