"""TestSprite-Parity Conversational Project Testing Agent Orchestrator."""
from __future__ import annotations

import logging
import re
from typing import Any
from urllib.parse import urlparse
from .auth_discovery import attempt_auto_signup_and_login, build_exploration_markdown
from .browser_agent import _run_pw_command
from .github_context import fetch_github_code_summary, retrieve_github_code
from .model import NvidiaModel
from .product_memory import select_relevant_memory
from .project_planner import (
    analyze_project_and_ask_questions,
    build_exploration_notes,
    compute_plan_diff,
    generate_dynamic_test_plan,
    refine_test_plan,
)
from .safety import SecretRedactor, wrap_untrusted_observation

logger = logging.getLogger(__name__)


def _crawl_target(url: str, allowed_hosts: list[str], max_pages: int = 8, auth_roles: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    parsed = urlparse(url)
    hosts = list(dict.fromkeys([*(allowed_hosts or []), *([parsed.hostname] if parsed.hostname else [])]))
    results = list(_run_pw_command({
        "action": "exploratory_walkthrough",
        "url": url,
        "maxPages": max_pages,
        "allowedHosts": hosts,
        "authProfiles": auth_roles or [],
    }))
    if not results:
        return {"ok": False, "error": "Không nhận được phản hồi từ trình duyệt Chromium"}
    return results[-1]


ACTION_VERBS = (
    "quét", "khám phá", "crawl", "lập kế hoạch", "tạo kế hoạch", "kế hoạch", "sinh test",
    "plan", "test", "kiểm thử", "chạy", "run", "thêm", "bớt", "xóa", "bỏ", "sửa",
    "chỉnh", "đổi", "add ", "remove ", "update ", "lỗi", "bug", "triage", "fix prompt",
    "nguyên nhân", "khắc phục", "báo cáo",
)

GREETING_WORDS = (
    "hi", "hello", "hey", "helo", "alo", "yo", "xin chào", "chào", "chào bạn",
    "chao ban", "chao", "xin chao", "ok", "oke", "okay", "cảm ơn", "cam on",
    "thanks", "thank you", "tks", "bạn là ai", "ban la ai", "giúp gì", "giup gi",
)


def _is_greeting_or_conversational(norm: str) -> bool:
    clean = re.sub(r"[?!.,~`\"']+", "", norm).strip()
    if not clean:
        return True
    if clean in GREETING_WORDS:
        return True
    if any(k in clean for k in ("xin chào", "xin chao", "chào bạn", "chao ban", "cảm ơn", "cam on", "thank")):
        if not any(v in clean for v in ACTION_VERBS):
            return True
    words = clean.split()
    if len(words) <= 6 and not any(v in clean for v in ACTION_VERBS):
        return True
    return False


QUESTION_PATTERNS = (
    "là gì", "la gi", "thế nào", "the nao", "như thế nào", "nhu the nao",
    "làm sao", "lam sao", "tại sao", "tai sao", "giải thích", "giai thich",
    "hướng dẫn", "huong dan", "mới học", "moi hoc", "người mới", "nguoi moi",
    "bắt đầu", "bat dau", "có làm hỏng", "co lam hong", "có thay đổi dữ liệu",
    "nên kiểm tra gì", "cần chuẩn bị gì", "bước tiếp theo", "quy trình",
    "what is", "how does", "how do i", "why ", "explain", "new to testing",
)


def _is_question_or_learning(
    norm: str,
    *,
    has_plan: bool = False,
    has_run: bool = False,
) -> bool:
    if not norm:
        return True
    if norm.startswith(("/setup", "/explore", "/plan", "/run", "/failures", "/triage", "/new")):
        return False
    if has_plan and any(k in norm for k in (
        "thêm ", "bớt ", "xóa ", "sửa case", "thay thế", "thay đổi kế hoạch",
        "cập nhật kế hoạch", "chỉ giữ", "chỉ tạo", "đổi sang",
        "add test", "remove test", "replace plan", "update plan", "keep only",
    )):
        return False
    if has_run and any(k in norm for k in ("triage", "fix prompt", "nguyên nhân lỗi", "tại sao fail")):
        return False
    if "?" in norm or norm.endswith("?"):
        return True
    return any(p in norm for p in QUESTION_PATTERNS)


ALLOWED_INTENT_ACTIONS = (
    "PROPOSE_SETUP",
    "SETUP_AND_RECON",
    "EXPLORE_AND_GENERATE_PLAN",
    "MODIFY_PLAN_BY_CHAT",
    "EXECUTE_TESTS",
    "TRIAGE_FAILURES_AND_FIX_PROMPT",
    "PROJECT_QA_CONVERSATION",
)


def _classify_intent_with_llm(
    *,
    message: str,
    project_state: dict[str, Any],
    latest_run: dict[str, Any] | None,
    model: NvidiaModel,
    redactor: SecretRedactor | None = None,
) -> dict[str, Any] | None:
    """Structured Intent Router using the fast LLM tier with closed enum guardrails."""
    if not model.is_configured() or not (message or "").strip():
        return None
    has_plan = bool(project_state.get("proposedPlan") or project_state.get("committedCases"))
    has_notes = bool(project_state.get("explorationNotes"))
    has_run = bool(latest_run and (latest_run.get("totalCases", 0) > 0 or latest_run.get("findings")))
    is_draft = (project_state.get("onboardingStatus") or "DRAFT") == "DRAFT"
    has_requirements = bool(project_state.get("requirements"))
    lifecycle_stage = (
        "EXECUTED" if has_run
        else "PLAN_APPROVED" if bool(project_state.get("committedCases"))
        else "EXPLORED" if has_notes
        else "REQUIREMENTS_REVIEW" if has_requirements
        else "INTAKE"
    )

    schema = {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": list(ALLOWED_INTENT_ACTIONS)},
            "mode": {"type": "string", "enum": ["ALL", "FAILED_ONLY"]},
            "enableLoadProbe": {"type": "boolean"},
        },
        "required": ["action", "mode", "enableLoadProbe"],
    }
    instruction = (
        "Bạn là bộ phân loại ý định (Intent Router) cho QA Agent. Chọn ĐÚNG MỘT `action` từ enum. "
        "Quy tắc an toàn:\n"
        "- Nếu chỉ hỏi đáp/giải thích/hướng dẫn → `PROJECT_QA_CONVERSATION`.\n"
        "- Nếu dự án đang ở trạng thái DRAFT chưa có explorationNotes → KHÔNG chọn `SETUP_AND_RECON` tự động; chọn `PROPOSE_SETUP` hoặc `PROJECT_QA_CONVERSATION`.\n"
        "- Chỉ chọn `MODIFY_PLAN_BY_CHAT` khi `hasPlan=true` và người dùng yêu cầu thêm/bớt/sửa/thay kế hoạch.\n"
        "- Chỉ chọn `EXECUTE_TESTS` khi người dùng rõ ràng yêu cầu chạy test.\n"
        "- Chỉ chọn `TRIAGE_FAILURES_AND_FIX_PROMPT` khi `hasRun=true` và hỏi về lỗi/nguyên nhân/fix."
    )
    try:
        res = model.generate(
            instruction,
            {
                "message": message[:600],
                "hasPlan": has_plan,
                "hasNotes": has_notes,
                "hasRun": has_run,
                "isDraft": is_draft,
                "lifecycleStage": lifecycle_stage,
                "hasRequirements": has_requirements,
                "hasBaseUrl": bool(str(project_state.get("baseUrl") or "").strip()),
            },
            schema,
            max_tokens=200,
            tier="fast",
            redactor=redactor,
        )
        act = str(res.get("action") or "").upper()
        if act not in ALLOWED_INTENT_ACTIONS:
            return None
        # Hard guardrails regardless of model output
        if is_draft and not has_notes and act == "SETUP_AND_RECON":
            act = "PROPOSE_SETUP"
        if not has_plan and act == "MODIFY_PLAN_BY_CHAT":
            act = "EXPLORE_AND_GENERATE_PLAN" if has_notes else "PROPOSE_SETUP"
        if not has_run and act == "TRIAGE_FAILURES_AND_FIX_PROMPT":
            act = "PROJECT_QA_CONVERSATION"
        return {
            "action": act,
            "mode": str(res.get("mode") or "ALL").upper() if str(res.get("mode") or "").upper() in ("ALL", "FAILED_ONLY") else "ALL",
            "enableLoadProbe": bool(res.get("enableLoadProbe", False)),
        }
    except Exception as exc:
        logger.debug("Structured intent router fallback to heuristic: %s", exc)
        return None


def _classify_agent_action(
    *,
    message: str,
    card_action: dict[str, Any] | None,
    has_new_attachments: bool,
    project_state: dict[str, Any],
    latest_run: dict[str, Any] | None,
    new_url_from_message: bool = False,
    model: NvidiaModel | None = None,
    redactor: SecretRedactor | None = None,
) -> str:
    if card_action and card_action.get("type"):
        t = str(card_action["type"]).upper()
        if t in (
            "SETUP_AND_RECON",
            "CONFIRM_SETUP_AND_EXPLORE",
            "PROPOSE_SETUP",
            "EXPLORE_AND_GENERATE_PLAN",
            "MODIFY_PLAN_BY_CHAT",
            "EXECUTE_TESTS",
            "TRIAGE_FAILURES_AND_FIX_PROMPT",
            "PROJECT_QA_CONVERSATION",
            "AUTO_SIGNUP_AND_LOGIN",
            "CONTINUE_PUBLIC_ONLY",
        ):
            return t

    norm = (message or "").lower().strip()
    if norm.startswith("/setup"):
        return "PROPOSE_SETUP"
    if norm.startswith("/explore"):
        return "SETUP_AND_RECON"
    if norm.startswith("/plan"):
        return "EXPLORE_AND_GENERATE_PLAN"
    if norm.startswith("/run"):
        return "EXECUTE_TESTS"
    if norm.startswith("/failures") or norm.startswith("/triage"):
        return "TRIAGE_FAILURES_AND_FIX_PROMPT"

    has_plan = bool(project_state.get("proposedPlan") or project_state.get("committedCases"))
    has_notes = bool(project_state.get("explorationNotes"))
    has_run = bool(latest_run and (latest_run.get("totalCases", 0) > 0 or latest_run.get("findings")))
    is_draft = (project_state.get("onboardingStatus") or "DRAFT") == "DRAFT"
    has_requirements = bool(project_state.get("requirements"))
    lifecycle_stage = (
        "EXECUTED" if has_run
        else "PLAN_APPROVED" if bool(project_state.get("committedCases"))
        else "EXPLORED" if has_notes
        else "REQUIREMENTS_REVIEW" if has_requirements
        else "INTAKE"
    )
    existing_base_url = str(project_state.get("baseUrl") or "").strip()

    if has_new_attachments:
        return "SETUP_AND_RECON"

    if is_draft and not existing_base_url and new_url_from_message:
        return "PROPOSE_SETUP"

    if _is_greeting_or_conversational(norm) or _is_question_or_learning(norm, has_plan=has_plan, has_run=has_run):
        return "PROJECT_QA_CONVERSATION"

    if not has_notes:
        if not (existing_base_url or new_url_from_message):
            return "PROJECT_QA_CONVERSATION"
        if is_draft:
            return "PROPOSE_SETUP"
        return "SETUP_AND_RECON"

    # State-Aware LLM-First routing when model is configured (heuristics below are offline fallback only)
    if model is not None and model.is_configured():
        routed = _classify_intent_with_llm(
            message=message,
            project_state=project_state,
            latest_run=latest_run,
            model=model,
            redactor=redactor,
        )
        if routed and routed.get("action"):
            return str(routed["action"])

    if any(k in norm for k in ("chạy lại", "rerun", "run failed", "test lại case lỗi")):
        return "EXECUTE_TESTS"

    if any(k in norm for k in ("chạy ngay", "bắt đầu chạy", "run test", "apply and run", "thực thi", "đo thông lượng", "chạy kiểm thử")):
        if has_plan:
            return "EXECUTE_TESTS"
        return "EXPLORE_AND_GENERATE_PLAN"

    if any(k in norm for k in ("lập kế hoạch", "tạo kế hoạch", "sinh test case", "khám phá lại", "generate plan")):
        return "EXPLORE_AND_GENERATE_PLAN"

    if has_plan and any(k in norm for k in (
        "thêm", "bớt", "xóa", "bỏ", "sửa", "chỉnh", "đổi", "thay thế",
        "cập nhật kế hoạch", "chỉ giữ", "chỉ tạo", "add ", "remove ", "update ", "replace ",
    )):
        return "MODIFY_PLAN_BY_CHAT"

    if has_run and any(k in norm for k in ("lỗi", "bug", "tại sao fail", "triage", "fix prompt", "nguyên nhân", "báo cáo", "khắc phục")):
        return "TRIAGE_FAILURES_AND_FIX_PROMPT"

    if is_draft and not has_plan:
        return "PROPOSE_SETUP"

    return "PROJECT_QA_CONVERSATION"


def handle_project_agent_chat(payload: dict[str, Any], model: NvidiaModel | None = None) -> dict[str, Any]:
    model = model or NvidiaModel()
    message = str(payload.get("message") or "").strip()
    card_action = payload.get("cardAction") or None
    attachments = payload.get("attachments") or {}
    project_state = dict(payload.get("projectState") or {})
    recent_messages = payload.get("recentMessages") or []
    latest_run = payload.get("latestRun") or None
    allowed_hosts = payload.get("allowedHosts") or []

    base_url = str(attachments.get("targetUrl") or project_state.get("baseUrl") or "").strip()
    github_repo_url = str(attachments.get("githubRepoUrl") or project_state.get("githubRepoUrl") or "").strip()
    github_branch = attachments.get("githubBranch") or project_state.get("githubBranch")
    github_token = attachments.get("githubToken")
    docs_context = str(attachments.get("docsContext") or project_state.get("docsContext") or "").strip()
    agent_docs_context = docs_context
    auth_roles = attachments.get("authRoles") if attachments.get("authRoles") is not None else (project_state.get("authRoles") or [])
    knowledge_items = project_state.get("knowledgeItems") or []

    # Detect URL pasted straight in chat if project doesn't have one yet
    url_in_msg = re.search(r"https?://[^\s]+", message)
    new_url_from_message = False
    if url_in_msg and ("github.com/" not in url_in_msg.group(0).lower()):
        if not base_url:
            base_url = url_in_msg.group(0).rstrip(".,)")
            new_url_from_message = True

    has_new_attachments = bool(
        attachments.get("targetUrl")
        or attachments.get("githubRepoUrl")
        or attachments.get("docsContext")
        or attachments.get("authRoles")
    )

    redactor = SecretRedactor.from_context(auth_roles=auth_roles, github_token=github_token)
    action = _classify_agent_action(
        message=message,
        card_action=card_action,
        has_new_attachments=has_new_attachments,
        project_state=project_state,
        latest_run=latest_run,
        new_url_from_message=new_url_from_message,
        model=model,
        redactor=redactor,
    )

    updated_state: dict[str, Any] = {
        "baseUrl": base_url,
        "githubRepoUrl": github_repo_url,
        "githubBranch": github_branch,
        "docsContext": docs_context,
    }

    if action == "CONTINUE_PUBLIC_ONLY":
        return handle_project_agent_chat(
            {**payload, "cardAction": {"type": "SETUP_AND_RECON", "ignoreAuthWall": True}},
            model=model,
        )

    if action == "AUTO_SIGNUP_AND_LOGIN":
        if not base_url:
            return {
                "assistantMessage": "Dự án chưa có URL đích để thử đăng ký tài khoản.",
                "actionType": "PROPOSE_SETUP",
                "cardType": None,
                "cardPayload": None,
                "updatedState": updated_state,
                "triggerRun": None,
            }
        signup_res = attempt_auto_signup_and_login(
            base_url,
            allowed_hosts,
            signup_url=(card_action or {}).get("signupUrl"),
        )
        if signup_res.get("ok"):
            updated_state["autoRegisteredAccount"] = signup_res["account"]
            msg_text = (
                f"Đã **tự đăng ký và đăng nhập thành công** vào `{base_url}`!\n"
                f"- **Email / Username:** `{signup_res['account']['email']}`\n"
                f"- **Mật khẩu:** `{signup_res['account']['password']}`\n"
                "Tài khoản đã được mã hóa lưu vào **Environment** của dự án. Bạn có thể bấm **Lập Kế hoạch Test** để kiểm thử sâu bên trong."
            )
        else:
            msg_text = (
                f"Chưa thể tự đăng ký tài khoản tại `{base_url}`: **{signup_res.get('reason')}** "
                "Bạn có thể cung cấp tài khoản test có sẵn qua nút **+** → **RBAC**, hoặc chọn chỉ kiểm thử phần công khai."
            )
        return {
            "assistantMessage": msg_text,
            "actionType": "AUTO_SIGNUP_AND_LOGIN",
            "cardType": "AUTO_SIGNUP_RESULT",
            "cardPayload": signup_res,
            "updatedState": updated_state,
            "triggerRun": None,
        }

    if action == "SETUP_AND_RECON":
        if not base_url:
            return {
                "assistantMessage": "Hãy gửi URL website bạn muốn kiểm thử (hoặc bấm nút **+** để đính kèm GitHub Repository, tài liệu PRD và tài khoản phân quyền RBAC).",
                "actionType": "PROPOSE_SETUP",
                "cardType": "SETUP_PROPOSAL",
                "cardPayload": {
                    "baseUrl": "",
                    "githubRepoUrl": github_repo_url,
                    "hasDocs": bool(docs_context),
                    "roles": [r.get("roleName") for r in auth_roles if r.get("roleName")],
                    "readyToExplore": False,
                },
                "updatedState": updated_state,
                "triggerRun": None,
            }

        code_summary = project_state.get("codeSummary") or {}
        if github_repo_url and (attachments.get("githubRepoUrl") or attachments.get("githubToken") or not code_summary.get("connected")):
            code_summary = fetch_github_code_summary(github_repo_url, github_branch, github_token)
            updated_state["codeSummary"] = code_summary
        if github_repo_url and code_summary.get("connected"):
            retrieval = retrieve_github_code(
                str(code_summary.get("repoFullName") or ""),
                str(code_summary.get("commitSha") or github_branch or ""),
                message,
                limit=5,
                github_token=github_token,
            )
            if retrieval.get("context"):
                agent_docs_context += ("\n\n" if agent_docs_context else "") + "GitHub code context (retrieved for this request):\n" + retrieval["context"]
            if retrieval.get("issues"):
                agent_docs_context += "\nGitHub read limitations: " + "; ".join(retrieval["issues"])

        crawl_data = _crawl_target(base_url, allowed_hosts, max_pages=10, auth_roles=auth_roles)
        if not crawl_data.get("ok"):
            return {
                "assistantMessage": f"Không thể truy cập trình duyệt tới `{base_url}`: {crawl_data.get('error', 'Lỗi kết nối')}. Hãy kiểm tra lại URL hoặc danh sách Allowed Hosts.",
                "actionType": "AUTH_REQUIRED_CHOICE" if auth_roles else "SETUP_AND_RECON",
                "cardType": None,
                "cardPayload": None,
                "updatedState": updated_state,
                "triggerRun": None,
            }

        recon = analyze_project_and_ask_questions(
            base_url=base_url,
            crawl_data=crawl_data,
            code_summary=code_summary,
            docs_context=agent_docs_context,
            model=model,
        )
        notes = recon["explorationNotes"]
        questions = recon["clarificationQuestions"]
        walkthrough_steps = crawl_data.get("walkthroughSteps") or []
        auth_wall = crawl_data.get("authWall") or {}
        ai_doc_md = build_exploration_markdown(base_url, notes, walkthrough_steps, code_summary, auth_wall)
        updated_state["explorationNotes"] = notes
        updated_state["explorationRecord"] = {
            "targetUrl": base_url,
            "rootScreenshot": crawl_data.get("rootScreenshot", ""),
            "walkthroughSteps": walkthrough_steps,
            "aiDocMarkdown": ai_doc_md,
            "authWall": auth_wall,
        }
        updated_state["clarificationQuestions"] = questions
        updated_state["onboardingStatus"] = "ANALYZED"

        if auth_wall.get("detected") and not auth_roles and not (card_action or {}).get("ignoreAuthWall"):
            return {
                "assistantMessage": (
                    f"Mình đã mở `{base_url}` và phát hiện **màn hình đăng nhập (Login Wall)** tại `{auth_wall.get('loginUrl') or base_url}` "
                    "(đã lưu ảnh chụp trang đầu tiên vào mục **Exploration**). "
                    "Để kiểm thử sâu các tính năng bên trong, bạn muốn mình xử lý đăng nhập thế nào?"
                ),
                "actionType": "AUTH_REQUIRED_CHOICE",
                "cardType": "AUTH_CHOICE",
                "cardPayload": {
                    "baseUrl": base_url,
                    "loginUrl": auth_wall.get("loginUrl") or base_url,
                    "signupCandidates": auth_wall.get("signupCandidates") or [],
                    "appOverview": notes.get("appOverview", ""),
                },
                "updatedState": updated_state,
                "triggerRun": None,
            }

        pages_cnt = len(notes.get("pagesVisited") or [])
        forms_cnt = len(notes.get("formsFound") or [])
        msg_text = (
            f"Mình đã mở trình duyệt chạy thử 1 luồng, quét xong **{pages_cnt} trang** và **{forms_cnt} biểu mẫu** tại `{base_url}`"
            + (f" cùng mã nguồn `{code_summary.get('repoFullName')}`" if code_summary.get("connected") else "")
            + " (đã lưu tài liệu tổng quan & ảnh trang đầu ở tab **Khám phá**). "
            "Trước khi mình sinh Test Case chi tiết, bạn giúp mình làm rõ nhanh các điểm dưới đây:"
        )
        return {
            "assistantMessage": msg_text,
            "actionType": "SETUP_AND_RECON",
            "cardType": "CLARIFICATION",
            "cardPayload": {
                "appOverview": notes.get("appOverview", ""),
                "detectedRoles": notes.get("detectedRoles", ["guest"]),
                "questions": questions,
                "codeSummary": code_summary,
            },
            "updatedState": updated_state,
            "triggerRun": None,
        }

    if action == "PROPOSE_SETUP":
        notes = project_state.get("explorationNotes") or {}
        inferred_type = str(project_state.get("projectType") or "UI").upper()
        if any(k in (message + " " + base_url).lower() for k in ("/api", "openapi", "swagger", "backend", "endpoint")):
            inferred_type = "API"
        inferred_env = str(project_state.get("environmentType") or "STAGING").upper()
        if any(k in message.lower() for k in ("production", "prod ")):
            inferred_env = "PRODUCTION"
        updated_state["projectType"] = inferred_type
        updated_state["environmentType"] = inferred_env

        if not base_url:
            return {
                "assistantMessage": "Hiện dự án chưa có URL đích. Bạn có thể đọc **Khung Tài liệu** bên phải hoặc dán URL (ví dụ `http://localhost:3000`) vào khung chat khi sẵn sàng nhé.",
                "actionType": "PROPOSE_SETUP",
                "cardType": "SETUP_PROPOSAL",
                "cardPayload": {
                    "baseUrl": "",
                    "projectType": inferred_type,
                    "environmentType": inferred_env,
                    "githubRepoUrl": github_repo_url,
                    "hasDocs": bool(docs_context),
                    "roles": [r.get("roleName") for r in auth_roles if r.get("roleName")],
                    "detectedRoles": notes.get("detectedRoles", ["guest"]),
                    "readyToExplore": False,
                    "stepsSummary": ["Kiểm tra ngữ cảnh dự án", "Chờ cung cấp URL ứng dụng"],
                },
                "updatedState": updated_state,
                "triggerRun": None,
            }

        return {
            "assistantMessage": (
                f"Mình đã chuẩn bị đề xuất Thiết lập cho `{base_url}` (Loại: **{inferred_type}**, Môi trường: **{inferred_env}**). "
                "Chưa có trình duyệt hay bài kiểm thử nào tự chạy cả — bạn hãy rà soát ở tab **Thiết lập** hoặc hỏi thêm ở **Tài liệu** bên phải, rồi bấm **Tạo Dự án & Khám phá** khi sẵn sàng."
            ),
            "actionType": "PROPOSE_SETUP",
            "cardType": "SETUP_PROPOSAL",
            "cardPayload": {
                "baseUrl": base_url,
                "projectType": inferred_type,
                "environmentType": inferred_env,
                "githubRepoUrl": github_repo_url,
                "hasDocs": bool(docs_context),
                "roles": [r.get("roleName") for r in auth_roles if r.get("roleName")],
                "detectedRoles": notes.get("detectedRoles", ["guest"]),
                "readyToExplore": True,
                "stepsSummary": ["Trích xuất URL & thông số đề xuất", "Chuẩn bị thẻ xác nhận tạo dự án"],
            },
            "updatedState": updated_state,
            "triggerRun": None,
        }

    if action == "CONFIRM_SETUP_AND_EXPLORE":
        if not base_url:
            return {
                "assistantMessage": "Project chưa có URL đích. Hãy nhập URL website ở tab Thiết lập trước khi khám phá.",
                "actionType": "PROPOSE_SETUP",
                "cardType": None,
                "cardPayload": None,
                "updatedState": updated_state,
                "triggerRun": None,
            }
        code_summary = project_state.get("codeSummary") or {}
        if github_repo_url and not code_summary.get("connected"):
            code_summary = fetch_github_code_summary(github_repo_url, github_branch, github_token)
            updated_state["codeSummary"] = code_summary
        if github_repo_url and code_summary.get("connected"):
            retrieval_query = message or str((card_action or {}).get("promptScope") or "test case")
            retrieval = retrieve_github_code(
                str(code_summary.get("repoFullName") or ""),
                str(code_summary.get("commitSha") or github_branch or ""),
                retrieval_query,
                limit=5,
                github_token=github_token,
            )
            if retrieval.get("context"):
                agent_docs_context += ("\n\n" if agent_docs_context else "") + "GitHub code context (retrieved for this request):\n" + retrieval["context"]
            if retrieval.get("issues"):
                agent_docs_context += "\nGitHub read limitations: " + "; ".join(retrieval["issues"])

        crawl_data = _crawl_target(base_url, allowed_hosts, max_pages=10, auth_roles=auth_roles)
        if not crawl_data.get("ok"):
            return {
                "assistantMessage": f"Không thể truy cập trình duyệt tới `{base_url}`: {crawl_data.get('error', 'Lỗi kết nối')}. Hãy kiểm tra lại URL hoặc danh sách Allowed Hosts.",
                "actionType": "AUTH_REQUIRED_CHOICE" if auth_roles else "SETUP_AND_RECON",
                "cardType": None,
                "cardPayload": None,
                "updatedState": updated_state,
                "triggerRun": None,
            }

        notes = build_exploration_notes(base_url, crawl_data, code_summary)
        walkthrough_steps = crawl_data.get("walkthroughSteps") or []
        auth_wall = crawl_data.get("authWall") or {}
        ai_doc_md = build_exploration_markdown(base_url, notes, walkthrough_steps, code_summary, auth_wall)
        updated_state["explorationNotes"] = notes
        updated_state["explorationRecord"] = {
            "targetUrl": base_url,
            "rootScreenshot": crawl_data.get("rootScreenshot", ""),
            "walkthroughSteps": walkthrough_steps,
            "aiDocMarkdown": ai_doc_md,
            "authWall": auth_wall,
        }

        # Explore-First by default: ask user for context / auth before generating Test Cases
        if not (card_action or {}).get("generatePlanNow"):
            updated_state["onboardingStatus"] = "ANALYZED"
            if auth_wall.get("detected") and not auth_roles and not (card_action or {}).get("ignoreAuthWall"):
                return {
                    "assistantMessage": (
                        f"Mình đã mở `{base_url}` và phát hiện **màn hình đăng nhập (Login Wall)** tại `{auth_wall.get('loginUrl') or base_url}` "
                        "(đã lưu ảnh trang đầu tiên và tài liệu tổng quan vào **Exploration**). "
                        "Bạn muốn cung cấp tài khoản test, để mình **tự đăng ký rồi đăng nhập**, hay chỉ test phần công khai?"
                    ),
                    "actionType": "AUTH_REQUIRED_CHOICE",
                    "cardType": "AUTH_CHOICE",
                    "cardPayload": {
                        "baseUrl": base_url,
                        "loginUrl": auth_wall.get("loginUrl") or base_url,
                        "signupCandidates": auth_wall.get("signupCandidates") or [],
                        "appOverview": notes.get("appOverview", ""),
                    },
                    "updatedState": updated_state,
                    "triggerRun": None,
                }
            recon = analyze_project_and_ask_questions(
                base_url=base_url,
                crawl_data=crawl_data,
                code_summary=code_summary,
                docs_context=agent_docs_context,
                model=model,
            )
            questions = recon["clarificationQuestions"]
            updated_state["clarificationQuestions"] = questions
            pages_cnt = len(notes.get("pagesVisited") or [])
            forms_cnt = len(notes.get("formsFound") or [])
            return {
                "assistantMessage": (
                    f"Mình đã truy cập `{base_url}`, chạy thử 1 luồng khám phá (**{pages_cnt} trang, {forms_cnt} biểu mẫu**) "
                    "và lưu tổng quan + ảnh trang đầu tiên vào **Exploration**. "
                    "Mình **chưa sinh Test Case vội** — bạn bổ sung giúp các thông tin dưới đây để bộ kiểm thử sâu và sát nghiệp vụ nhất nhé:"
                ),
                "actionType": "SETUP_AND_RECON",
                "cardType": "CLARIFICATION",
                "cardPayload": {
                    "appOverview": notes.get("appOverview", ""),
                    "detectedRoles": notes.get("detectedRoles", ["guest"]),
                    "questions": questions,
                    "codeSummary": code_summary,
                },
                "updatedState": updated_state,
                "triggerRun": None,
            }

        qa_answers = (card_action or {}).get("answers") or project_state.get("clarificationQa") or []
        prompt_scope = re.sub(r"^/(plan|explore)\s*", "", str((card_action or {}).get("promptScope") or message or "").strip(), flags=re.IGNORECASE).strip()
        if prompt_scope.lower() in ("xác nhận & khám phá ngay", "khám phá & lập kế hoạch", "confirm") or prompt_scope.lower().startswith("xác nhận"):
            prompt_scope = ""
        if not prompt_scope:
            for rm in recent_messages:
                if rm.get("role") == "user":
                    cand = str(rm.get("content") or "").strip()
                    low = cand.lower()
                    if cand and not low.startswith(("/", "thao tác:", "xác nhận", "gửi câu trả lời")):
                        prompt_scope = cand
                        break

        baseline_cases = project_state.get("committedCases") or project_state.get("proposedPlan") or []
        spec, groups, diff = generate_dynamic_test_plan(
            base_url=base_url,
            crawl_data=crawl_data,
            exploration_notes=notes,
            code_summary=code_summary,
            docs_context=agent_docs_context,
            clarification_qa=qa_answers,
            auth_roles=auth_roles,
            prompt_scope=prompt_scope,
            model=model,
            previous_groups=baseline_cases,
            knowledge_items=knowledge_items,
            case_registry=project_state.get("caseRegistry"),
        )
        updated_state["clarificationQa"] = qa_answers
        updated_state["normalizedSpec"] = spec
        updated_state["proposedPlan"] = groups
        updated_state["onboardingStatus"] = "PLAN_PROPOSED"

        pages_cnt = len(notes.get("pagesVisited") or [])
        forms_cnt = len(notes.get("formsFound") or [])
        total_cases = sum(len(g.get("testCases") or []) for g in groups)
        return {
            "assistantMessage": (
                f"Đã khám phá xong **{pages_cnt} trang, {forms_cnt} biểu mẫu** tại `{base_url}` và chuẩn bị xong **{total_cases} Test Cases** "
                f"chia theo {len(groups)} Use Case ({diff['summaryText']}). "
                f"Bạn hãy rà soát hoặc bỏ chọn ở tab **Đề xuất Kế hoạch**, sau đó bấm **Chỉ lưu** hoặc **Áp dụng & Chạy** nhé!"
            ),
            "actionType": "CONFIRM_SETUP_AND_EXPLORE",
            "cardType": "PLAN_DIFF",
            "cardPayload": {
                "diff": diff,
                "gateReport": diff.get("gateReport"),
                "useCases": groups,
                "normalizedSpec": spec,
                "enableLoadProbe": bool((card_action or {}).get("enableLoadProbe", False)),
                "loadProbeLevel": str((card_action or {}).get("loadProbeLevel") or "STANDARD"),
            },
            "updatedState": updated_state,
            "triggerRun": None,
        }

    if action == "EXPLORE_AND_GENERATE_PLAN":
        if not base_url:
            return {
                "assistantMessage": "Project chưa có URL đích. Hãy nhập URL website trước khi lập kế hoạch.",
                "actionType": "PROPOSE_SETUP",
                "cardType": None,
                "cardPayload": None,
                "updatedState": updated_state,
                "triggerRun": None,
            }
        plan_code_summary = project_state.get("codeSummary") or {}
        if github_repo_url and plan_code_summary.get("connected"):
            retrieval_query = message or str((card_action or {}).get("promptScope") or "test case")
            retrieval = retrieve_github_code(
                str(plan_code_summary.get("repoFullName") or ""),
                str(plan_code_summary.get("commitSha") or github_branch or ""),
                retrieval_query,
                limit=5,
                github_token=github_token,
            )
            if retrieval.get("context"):
                agent_docs_context += ("\n\n" if agent_docs_context else "") + "GitHub code context (retrieved for this request):\n" + retrieval["context"]
            if retrieval.get("issues"):
                agent_docs_context += "\nGitHub read limitations: " + "; ".join(retrieval["issues"])
        crawl_data = _crawl_target(base_url, allowed_hosts, max_pages=12, auth_roles=auth_roles)
        if auth_roles and not crawl_data.get("ok"):
            return {
                "assistantMessage": f"Chưa thể đăng nhập để lập test case: {crawl_data.get('error', 'Đăng nhập thất bại.')} Hãy kiểm tra tài khoản hoặc xử lý CAPTCHA/MFA nếu có.",
                "actionType": "AUTH_REQUIRED_CHOICE",
                "cardType": None,
                "cardPayload": None,
                "updatedState": updated_state,
                "triggerRun": None,
            }
        notes = project_state.get("explorationNotes") or {}
        if crawl_data.get("ok"):
            fresh_notes = build_exploration_notes(base_url, crawl_data, project_state.get("codeSummary"))
            notes = {**fresh_notes, **{k: v for k, v in notes.items() if k in ("appOverview", "detectedRoles", "whatCountsAsCorrect") and v}}
        else:
            crawl_data = {"ok": True, "pages": (notes.get("pagesVisited") or [])}

        qa_answers = (card_action or {}).get("answers") or project_state.get("clarificationQa") or []
        prompt_scope = re.sub(r"^/plan\s*", "", str((card_action or {}).get("promptScope") or message or "").strip(), flags=re.IGNORECASE).strip()
        if prompt_scope.lower() in ("lập kế hoạch", "tạo kế hoạch", "khám phá & lập kế hoạch", "bỏ qua") or prompt_scope.lower().startswith("xác nhận"):
            prompt_scope = ""
        if not prompt_scope:
            for rm in recent_messages:
                if rm.get("role") == "user":
                    cand = str(rm.get("content") or "").strip()
                    low = cand.lower()
                    if cand and not low.startswith(("/", "thao tác:", "xác nhận", "gửi câu trả lời")):
                        prompt_scope = cand
                        break

        spec, groups, diff = generate_dynamic_test_plan(
            base_url=base_url,
            crawl_data=crawl_data,
            exploration_notes=notes,
            code_summary=project_state.get("codeSummary"),
            docs_context=agent_docs_context,
            clarification_qa=qa_answers,
            auth_roles=auth_roles,
            prompt_scope=prompt_scope,
            model=model,
            previous_groups=project_state.get("committedCases") or project_state.get("proposedPlan"),
            knowledge_items=knowledge_items,
            case_registry=project_state.get("caseRegistry"),
        )
        updated_state["explorationNotes"] = notes
        updated_state["clarificationQa"] = qa_answers
        updated_state["normalizedSpec"] = spec
        updated_state["proposedPlan"] = groups
        updated_state["onboardingStatus"] = "PLAN_PROPOSED"

        total_cases = sum(len(g.get("testCases") or []) for g in groups)
        return {
            "assistantMessage": (
                f"Mình đã tổng hợp **Normalized Spec** và đề xuất bộ kế hoạch **{total_cases} Test Cases** "
                f"chia theo {len(groups)} Use Case ({diff['summaryText']}). "
                f"Bạn có thể chat để yêu cầu mình thêm/bớt/sửa kịch bản, hoặc bấm **Lưu kế hoạch** / **Áp dụng & Chạy** ngay bên dưới."
            ),
            "actionType": "EXPLORE_AND_GENERATE_PLAN",
            "cardType": "PLAN_DIFF",
            "cardPayload": {
                "diff": diff,
                "gateReport": diff.get("gateReport"),
                "useCases": groups,
                "normalizedSpec": spec,
                "enableLoadProbe": bool((card_action or {}).get("enableLoadProbe", False)),
                "loadProbeLevel": str((card_action or {}).get("loadProbeLevel") or "STANDARD"),
            },
            "updatedState": updated_state,
            "triggerRun": None,
        }

    if action == "MODIFY_PLAN_BY_CHAT":
        curr_plan = project_state.get("proposedPlan") or project_state.get("committedCases") or []
        if not curr_plan:
            return handle_project_agent_chat({**payload, "cardAction": {"type": "EXPLORE_AND_GENERATE_PLAN"}}, model=model)
        new_groups, diff, ai_msg = refine_test_plan(
            base_url=base_url,
            current_groups=curr_plan,
            normalized_spec=project_state.get("normalizedSpec") or {},
            exploration_notes=project_state.get("explorationNotes") or {},
            user_feedback=message,
            auth_roles=auth_roles,
            model=model,
            knowledge_items=knowledge_items,
        )
        updated_state["proposedPlan"] = new_groups
        updated_state["onboardingStatus"] = "PLAN_PROPOSED"
        return {
            "assistantMessage": ai_msg,
            "actionType": "MODIFY_PLAN_BY_CHAT",
            "cardType": "PLAN_DIFF",
            "cardPayload": {
                "diff": diff,
                "gateReport": diff.get("gateReport"),
                "useCases": new_groups,
                "normalizedSpec": project_state.get("normalizedSpec") or {},
                "enableLoadProbe": False,
                "loadProbeLevel": "STANDARD",
            },
            "updatedState": updated_state,
            "triggerRun": None,
        }

    if action == "EXECUTE_TESTS":
        curr_plan = project_state.get("committedCases") or project_state.get("proposedPlan") or []
        all_tcs = [tc for g in curr_plan for tc in (g.get("testCases") or []) if tc.get("selected", True)]
        ca = card_action or {}
        mode = str(ca.get("mode") or ("FAILED_ONLY" if any(k in message.lower() for k in ("lỗi", "failed")) else "ALL")).upper()
        case_ids: list[str] = list(ca.get("caseIds") or [])

        if mode == "FAILED_ONLY" and not case_ids and latest_run:
            case_ids = [
                tc["id"]
                for g in (latest_run.get("useCases") or [])
                for tc in (g.get("testCases") or [])
                if tc.get("status") == "FAILED"
            ]
        if not case_ids:
            case_ids = [tc["id"] for tc in all_tcs]

        enable_probe = bool(ca.get("enableLoadProbe") or ("thông lượng" in message.lower() or "điểm nghẽn" in message.lower()))
        probe_level = str(ca.get("loadProbeLevel") or "STANDARD")
        updated_state["onboardingStatus"] = "READY"
        return {
            "assistantMessage": (
                f"Đang khởi chạy **{len(case_ids)} Test Cases** song song trên Chromium Context Pool"
                + (f" kèm **Đo thông lượng & Dò điểm nghẽn ({probe_level})**" if enable_probe else "")
                + ". Bạn theo dõi trực tiếp màn hình Browser và bằng chứng ở khung bên phải nhé!"
            ),
            "actionType": "EXECUTE_TESTS",
            "cardType": None,
            "cardPayload": None,
            "updatedState": updated_state,
            "triggerRun": {
                "mode": mode,
                "caseIds": case_ids,
                "enableLoadProbe": enable_probe,
                "loadProbeLevel": probe_level,
            },
        }

    if action == "TRIAGE_FAILURES_AND_FIX_PROMPT":
        ai_report = (latest_run or {}).get("aiReport") or {}
        clusters = ai_report.get("issueClusters") or []
        failed_cases = [
            tc for g in ((latest_run or {}).get("useCases") or [])
            for tc in (g.get("testCases") or [])
            if tc.get("status") == "FAILED"
        ]
        triage_summary = ai_report.get("executiveSummary") or (
            f"Phiên gần nhất có {len(failed_cases)} kịch bản lỗi và {len(clusters)} cụm nguyên nhân gốc."
        )
        master_fix = ai_report.get("masterFixPrompt") or ""
        if model.is_configured() and (clusters or failed_cases):
            try:
                system_prompt = (
                    "Bạn là Senior QA Agent giống TestSprite đang giải thích kết quả chạy test cho người dùng bằng tiếng Việt. "
                    "Hãy phân loại rõ đâu là lỗi ứng dụng (App Bug), đâu là lỗ hổng bảo mật/RBAC, và đâu là kịch bản/selector cần chỉnh. "
                    "Trả lời súc tích, thực tế theo dữ liệu bằng chứng và không dùng từ 'công tắc'."
                )
                triage_summary = model.generate_chat(
                    system_prompt,
                    [
                        *(recent_messages[-4:] if recent_messages else []),
                        {
                            "role": "user",
                            "content": f"Câu hỏi: {message or 'Phân tích lỗi phiên chạy gần nhất'}\n{wrap_untrusted_observation(f'Clusters: {clusters[:6]}\nFailed cases: {failed_cases[:8]}', 'run failure evidence')}",
                        },
                    ],
                    temperature=0.3,
                    tier="fast",
                    redactor=redactor,
                )
            except Exception as exc:
                logger.warning("Triage chat LLM fallback: %s", exc)

        return {
            "assistantMessage": triage_summary,
            "actionType": "TRIAGE_FAILURES_AND_FIX_PROMPT",
            "cardType": "RUN_TRIAGE",
            "cardPayload": {
                "suiteId": (latest_run or {}).get("id"),
                "qualityScore": ai_report.get("qualityScore"),
                "releaseReadiness": ai_report.get("releaseReadiness"),
                "clusters": clusters[:5],
                "failedCaseIds": [tc["id"] for tc in failed_cases],
                "masterFixPrompt": master_fix,
            },
            "updatedState": updated_state,
            "triggerRun": None,
        }

    # PROJECT_QA_CONVERSATION
    notes = project_state.get("explorationNotes") or {}
    committed_cases = project_state.get("committedCases") or []
    proposed_plan = project_state.get("proposedPlan") or []
    committed_cnt = sum(len(g.get("testCases") or []) for g in committed_cases)
    proposed_cnt = sum(len(g.get("testCases") or []) for g in proposed_plan)
    status_stage = project_state.get("onboardingStatus") or "DRAFT"
    if model.is_configured():
        try:
            system_prompt = (
                "Bạn là Senior QA Coach thân thiện của LoadSense (phong cách TestSprite QA Agent). "
                "Người dùng có thể là người mới học kiểm thử đang tìm hiểu trước khi tạo dự án hoặc trước khi bấm chạy test. "
                "Nguyên tắc trả lời:\n"
                "1. Nếu chưa có bước chạy nào vừa kích hoạt, trấn an rõ: 'Chưa có bài kiểm thử nào tự chạy cả — hệ thống chỉ thực thi khi bạn bấm nút xác nhận.'\n"
                "2. Giải thích dễ hiểu bằng tiếng Việt đời thường, tránh nhồi nhét thuật ngữ khó, nêu ví dụ cụ thể từ các Test Case hiện có (nếu đã có).\n"
                "3. Nhắc người dùng có thể xem song song tab **Tài liệu**, **Thiết lập** hoặc **Kế hoạch** cố định ở khung bên phải.\n"
                "4. Tuyệt đối KHÔNG dùng từ 'công tắc' và không bịa dữ liệu chưa quan sát.\n"
                "5. Bạn đang ở chế độ HỎI ĐÁP (chỉ đọc) — TUYỆT ĐỐI KHÔNG tuyên bố 'Đã cập nhật Kế hoạch Test Case' hay bịa bảng danh sách Test Case đã lưu; nếu người dùng muốn thay đổi kế hoạch, hãy nhắc họ gửi yêu cầu cụ thể như 'Thay kế hoạch bằng...' hoặc dùng `/plan`."
            )
            sample_cases = [
                f"{tc.get('id')}: {tc.get('name')}"
                for g in (proposed_plan or committed_cases)[:3]
                for tc in (g.get("testCases") or [])[:3]
            ]
            ctx_blob = (
                f"URL: {base_url or 'Chưa gắn URL'}\nStage: {status_stage}\nOverview: {notes.get('appOverview', 'Chưa khám phá')}\n"
                f"Detected Roles: {notes.get('detectedRoles', [])}\n"
                f"CommittedCases: {committed_cnt}, PendingProposalCases: {proposed_cnt}, SampleCases: {sample_cases}, LatestRun: {bool(latest_run)}"
            )
            mem_sel = select_relevant_memory(knowledge_items, [base_url] if base_url else None, message)
            mem_ctx = wrap_untrusted_observation(mem_sel["brief"], "product memory") if mem_sel["brief"] else None
            reply = model.generate_chat(
                system_prompt + "\n\nNgữ cảnh Project:\n" + wrap_untrusted_observation(ctx_blob, "project context"),
                [*(recent_messages[-6:] if recent_messages else []), {"role": "user", "content": message or "Xin chào"}],
                temperature=0.35,
                tier="fast",
                context_block=mem_ctx,
                redactor=redactor,
            )
            return {
                "assistantMessage": reply,
                "actionType": "PROJECT_QA_CONVERSATION",
                "cardType": None,
                "cardPayload": None,
                "updatedState": updated_state,
                "triggerRun": None,
            }
        except Exception as exc:
            logger.warning("Project QA LLM fallback: %s", exc)

    norm_q = message.lower()
    if any(k in norm_q for k in ("hỏng", "dữ liệu", "production", "an toàn", "xóa dữ liệu")):
        coaching = (
            "Chưa có bài kiểm thử nào tự chạy cả — Agent chỉ chạy khi bạn bấm nút xác nhận.\n\n"
            "- Khi khám phá (`Khám phá`), trình duyệt chỉ đọc giao diện, đường dẫn và biểu mẫu.\n"
            "- Khi chạy test thật, các ca tạo dữ liệu thường dùng nhãn riêng (ví dụ tiền tố kiểm thử) hoặc chạy trên môi trường **Staging / Local**. Nếu là **Production**, bạn nên chọn chế độ Production ở tab **Thiết lập** hoặc bỏ chọn các ca ghi/xóa dữ liệu ở tab **Kế hoạch**."
        )
        return {
            "assistantMessage": coaching,
            "actionType": "PROJECT_QA_CONVERSATION",
            "cardType": None,
            "cardPayload": None,
            "updatedState": updated_state,
            "triggerRun": None,
        }

    if any(k in norm_q for k in ("quy trình", "hoạt động thế nào", "bắt đầu", "chuẩn bị gì", "như thế nào")):
        coaching = (
            "Chưa có bài kiểm thử nào chạy cả. Quy trình chuẩn gồm 4 bước nhẹ nhàng:\n"
            "1. **Thiết lập**: Bạn dán URL ứng dụng (và đính kèm PRD / tài khoản test nếu có).\n"
            "2. **Khám phá**: Bạn bấm xác nhận để Agent duyệt trang và ghi chú cấu trúc.\n"
            "3. **Duyệt Kế hoạch**: Agent đề xuất danh sách Test Case ở tab **Kế hoạch** bên phải để bạn đọc, hỏi lại từng dòng assertion hoặc bỏ chọn.\n"
            "4. **Chạy & Báo cáo**: Chỉ khi bạn bấm **Áp dụng & Chạy**, Agent mới thực thi và giải thích nguyên nhân lỗi.\n\n"
            "Bạn có thể xem thêm hướng dẫn chi tiết ở **Khung Tài liệu** ngay bên phải!"
        )
        return {
            "assistantMessage": coaching,
            "actionType": "PROJECT_QA_CONVERSATION",
            "cardType": None,
            "cardPayload": None,
            "updatedState": updated_state,
            "triggerRun": None,
        }

    if any(k in norm_q for k in ("test case", "assertion", "kế hoạch", "kiểm chứng", "bước")):
        coaching = (
            "Mỗi **Test Case** trong tab **Kế hoạch** hoặc **Test Cases** gồm 3 phần:\n"
            "- **Mục tiêu**: Kịch bản cần kiểm chứng (ví dụ đăng nhập, thêm dữ liệu, kiểm tra phân quyền).\n"
            "- **Các bước thao tác**: Trình tự Agent mở trang, nhập liệu, bấm nút.\n"
            "- **Kiểm chứng (Assertion)**: Điều kiện đúng/sai để đánh dấu `PASSED` hay `FAILED`.\n\n"
            "Bạn có thể hỏi trực tiếp tên một Test Case bất kỳ hoặc yêu cầu mình thêm/bớt bằng chat!"
        )
        return {
            "assistantMessage": coaching,
            "actionType": "PROJECT_QA_CONVERSATION",
            "cardType": None,
            "cardPayload": None,
            "updatedState": updated_state,
            "triggerRun": None,
        }

    if not base_url:
        next_hint = "Hiện dự án đang ở chế độ **Bản nháp (Draft)** chưa gắn URL. Bạn có thể hỏi thêm về quy trình ở đây, xem **Khung Tài liệu** bên phải, hoặc dán URL ứng dụng (ví dụ `http://localhost:3000`) khi sẵn sàng."
    elif status_stage == "DRAFT" and not notes:
        next_hint = "Chưa có kiểm thử nào tự chạy. Bạn hãy kiểm tra tab **Thiết lập** bên phải rồi bấm **Tạo Dự án & Khám phá** ở thẻ xác nhận phía dưới khi sẵn sàng."
    elif proposed_cnt > 0:
        next_hint = f"Hiện đang có **{proposed_cnt} Test Cases** chờ duyệt ở tab **Kế hoạch** — bạn có thể đọc từng bước, bỏ tick, chỉnh sửa rồi bấm **Chỉ lưu** hoặc **Áp dụng & Chạy**."
    elif committed_cnt > 0:
        next_hint = f"Project đã có **{committed_cnt} Test Cases** sẵn sàng. Bạn có thể gõ `/run` để chạy hoặc `/plan` để đề xuất thêm ca mới."
    else:
        next_hint = "Bạn có thể gõ `/plan` để mình đề xuất bộ Test Case động hoặc bấm nút **+** để đính kèm GitHub/PRD/RBAC."

    target_label = f"`{base_url}`" if base_url else "Bản nháp mới"
    return {
        "assistantMessage": f"Chào bạn! Mình đang phụ trách {target_label}. {next_hint}",
        "actionType": "PROJECT_QA_CONVERSATION",
        "cardType": None,
        "cardPayload": None,
        "updatedState": updated_state,
        "triggerRun": None,
    }
