"""TestSprite-Parity Conversational Project Testing Agent Orchestrator."""
from __future__ import annotations

import logging
import re
from typing import Any
from urllib.parse import urlparse
from .browser_agent import _run_pw_command
from .github_context import fetch_github_code_summary
from .model import NvidiaModel
from .project_planner import (
    analyze_project_and_ask_questions,
    build_exploration_notes,
    compute_plan_diff,
    generate_dynamic_test_plan,
    refine_test_plan,
)

logger = logging.getLogger(__name__)


def _crawl_target(url: str, allowed_hosts: list[str], max_pages: int = 12) -> dict[str, Any]:
    parsed = urlparse(url)
    hosts = list(dict.fromkeys([*(allowed_hosts or []), *([parsed.hostname] if parsed.hostname else [])]))
    results = list(_run_pw_command({
        "action": "crawl",
        "url": url,
        "maxPages": max_pages,
        "allowedHosts": hosts,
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


def _classify_agent_action(
    *,
    message: str,
    card_action: dict[str, Any] | None,
    has_new_attachments: bool,
    project_state: dict[str, Any],
    latest_run: dict[str, Any] | None,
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

    if has_new_attachments:
        return "SETUP_AND_RECON"

    if _is_greeting_or_conversational(norm):
        return "PROJECT_QA_CONVERSATION"

    if not has_notes:
        return "SETUP_AND_RECON"

    if any(k in norm for k in ("chạy lại", "rerun", "run failed", "test lại case lỗi")):
        return "EXECUTE_TESTS"

    if any(k in norm for k in ("chạy ngay", "bắt đầu chạy", "run test", "apply and run", "thực thi", "đo thông lượng", "chạy kiểm thử")):
        if has_plan:
            return "EXECUTE_TESTS"
        return "EXPLORE_AND_GENERATE_PLAN"

    if any(k in norm for k in ("lập kế hoạch", "tạo kế hoạch", "sinh test case", "khám phá lại", "generate plan")):
        return "EXPLORE_AND_GENERATE_PLAN"

    if has_plan and any(k in norm for k in ("thêm", "bớt", "xóa", "bỏ", "sửa", "chỉnh", "đổi", "add ", "remove ", "update ")):
        return "MODIFY_PLAN_BY_CHAT"

    if has_run and any(k in norm for k in ("lỗi", "bug", "tại sao fail", "triage", "fix prompt", "nguyên nhân", "báo cáo", "khắc phục")):
        return "TRIAGE_FAILURES_AND_FIX_PROMPT"

    if project_state.get("onboardingStatus") == "DRAFT" and not has_plan:
        return "CONFIRM_SETUP_AND_EXPLORE"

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
    auth_roles = attachments.get("authRoles") if attachments.get("authRoles") is not None else (project_state.get("authRoles") or [])

    # Detect URL pasted straight in chat if project doesn't have one yet
    url_in_msg = re.search(r"https?://[^\s]+", message)
    if url_in_msg and ("github.com/" not in url_in_msg.group(0).lower()):
        if not base_url:
            base_url = url_in_msg.group(0).rstrip(".,)")

    has_new_attachments = bool(
        attachments.get("targetUrl")
        or attachments.get("githubRepoUrl")
        or attachments.get("docsContext")
        or attachments.get("authRoles")
    )

    action = _classify_agent_action(
        message=message,
        card_action=card_action,
        has_new_attachments=has_new_attachments,
        project_state=project_state,
        latest_run=latest_run,
    )

    updated_state: dict[str, Any] = {
        "baseUrl": base_url,
        "githubRepoUrl": github_repo_url,
        "githubBranch": github_branch,
        "docsContext": docs_context,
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
        if github_repo_url and (attachments.get("githubRepoUrl") or not code_summary.get("connected")):
            code_summary = fetch_github_code_summary(github_repo_url, github_branch, github_token)
            updated_state["codeSummary"] = code_summary

        crawl_data = _crawl_target(base_url, allowed_hosts, max_pages=10)
        if not crawl_data.get("ok"):
            return {
                "assistantMessage": f"Không thể truy cập trình duyệt tới `{base_url}`: {crawl_data.get('error', 'Lỗi kết nối')}. Hãy kiểm tra lại URL hoặc danh sách Allowed Hosts.",
                "actionType": "SETUP_AND_RECON",
                "cardType": None,
                "cardPayload": None,
                "updatedState": updated_state,
                "triggerRun": None,
            }

        recon = analyze_project_and_ask_questions(
            base_url=base_url,
            crawl_data=crawl_data,
            code_summary=code_summary,
            docs_context=docs_context,
            model=model,
        )
        notes = recon["explorationNotes"]
        questions = recon["clarificationQuestions"]
        updated_state["explorationNotes"] = notes
        updated_state["clarificationQuestions"] = questions
        updated_state["onboardingStatus"] = "ANALYZED"

        pages_cnt = len(notes.get("pagesVisited") or [])
        forms_cnt = len(notes.get("formsFound") or [])
        msg_text = (
            f"Mình đã quét xong **{pages_cnt} trang** và **{forms_cnt} biểu mẫu** tại `{base_url}`"
            + (f" cùng mã nguồn `{code_summary.get('repoFullName')}`" if code_summary.get("connected") else "")
            + ". Trước khi mình lập Kế hoạch Test Case chi tiết, bạn giúp mình làm rõ nhanh các điểm dưới đây (hoặc bấm Bỏ qua & Lập kế hoạch luôn):"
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
        return {
            "assistantMessage": f"Đã ghi nhận cấu hình cho `{base_url}`. Bấm **Khám phá & Lập Kế hoạch** khi bạn sẵn sàng để Agent rà soát toàn bộ trang và đề xuất Test Plan.",
            "actionType": "PROPOSE_SETUP",
            "cardType": "SETUP_PROPOSAL",
            "cardPayload": {
                "baseUrl": base_url,
                "githubRepoUrl": github_repo_url,
                "hasDocs": bool(docs_context),
                "roles": [r.get("roleName") for r in auth_roles if r.get("roleName")],
                "detectedRoles": notes.get("detectedRoles", ["guest"]),
                "readyToExplore": bool(base_url),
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

        crawl_data = _crawl_target(base_url, allowed_hosts, max_pages=10)
        if not crawl_data.get("ok"):
            return {
                "assistantMessage": f"Không thể truy cập trình duyệt tới `{base_url}`: {crawl_data.get('error', 'Lỗi kết nối')}. Hãy kiểm tra lại URL hoặc danh sách Allowed Hosts.",
                "actionType": "SETUP_AND_RECON",
                "cardType": None,
                "cardPayload": None,
                "updatedState": updated_state,
                "triggerRun": None,
            }

        notes = build_exploration_notes(base_url, crawl_data, code_summary)
        qa_answers = (card_action or {}).get("answers") or project_state.get("clarificationQa") or []
        prompt_scope = re.sub(r"^/(plan|explore)\s*", "", str((card_action or {}).get("promptScope") or message or "").strip(), flags=re.IGNORECASE).strip()
        if prompt_scope.lower() in ("xác nhận & khám phá ngay", "khám phá & lập kế hoạch", "confirm"):
            prompt_scope = ""

        baseline_cases = project_state.get("committedCases") or project_state.get("proposedPlan") or []
        spec, groups, diff = generate_dynamic_test_plan(
            base_url=base_url,
            crawl_data=crawl_data,
            exploration_notes=notes,
            code_summary=code_summary,
            docs_context=docs_context,
            clarification_qa=qa_answers,
            auth_roles=auth_roles,
            prompt_scope=prompt_scope,
            model=model,
            previous_groups=baseline_cases,
        )
        updated_state["explorationNotes"] = notes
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
        crawl_data = _crawl_target(base_url, allowed_hosts, max_pages=12)
        notes = project_state.get("explorationNotes") or {}
        if crawl_data.get("ok"):
            fresh_notes = build_exploration_notes(base_url, crawl_data, project_state.get("codeSummary"))
            notes = {**fresh_notes, **{k: v for k, v in notes.items() if k in ("appOverview", "detectedRoles", "whatCountsAsCorrect") and v}}
        else:
            crawl_data = {"ok": True, "pages": (notes.get("pagesVisited") or [])}

        qa_answers = (card_action or {}).get("answers") or project_state.get("clarificationQa") or []
        prompt_scope = re.sub(r"^/plan\s*", "", str((card_action or {}).get("promptScope") or message or "").strip(), flags=re.IGNORECASE).strip()
        if prompt_scope.lower() in ("lập kế hoạch", "tạo kế hoạch", "khám phá & lập kế hoạch", "bỏ qua"):
            prompt_scope = ""

        spec, groups, diff = generate_dynamic_test_plan(
            base_url=base_url,
            crawl_data=crawl_data,
            exploration_notes=notes,
            code_summary=project_state.get("codeSummary"),
            docs_context=docs_context,
            clarification_qa=qa_answers,
            auth_roles=auth_roles,
            prompt_scope=prompt_scope,
            model=model,
            previous_groups=project_state.get("committedCases") or project_state.get("proposedPlan"),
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
        )
        updated_state["proposedPlan"] = new_groups
        updated_state["onboardingStatus"] = "PLAN_PROPOSED"
        return {
            "assistantMessage": ai_msg,
            "actionType": "MODIFY_PLAN_BY_CHAT",
            "cardType": "PLAN_DIFF",
            "cardPayload": {
                "diff": diff,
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
                            "content": f"Câu hỏi: {message or 'Phân tích lỗi phiên chạy gần nhất'}\nClusters: {clusters[:6]}\nFailed cases: {failed_cases[:8]}",
                        },
                    ],
                    temperature=0.3,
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
    committed_cnt = sum(len(g.get("testCases") or []) for g in (project_state.get("committedCases") or []))
    proposed_cnt = sum(len(g.get("testCases") or []) for g in (project_state.get("proposedPlan") or []))
    status_stage = project_state.get("onboardingStatus") or "DRAFT"
    if model.is_configured():
        try:
            system_prompt = (
                "Bạn là Project Testing Agent của LoadSense (hoạt động giống Agent của TestSprite). "
                "Nếu người dùng chào hỏi, hãy đáp ngắn gọn thân thiện 1-2 câu và nhắc bước tiếp theo phù hợp nhất theo onboardingStatus: "
                "DRAFT -> xác nhận Thiết lập & bấm Khám phá; ANALYZED -> gõ /plan để sinh Test Cases; "
                "PLAN_PROPOSED -> rà soát tab Đề xuất Kế hoạch rồi bấm Chỉ lưu hoặc Áp dụng & Chạy; READY -> gõ /run hoặc /failures. "
                "Trả lời tự nhiên bằng tiếng Việt, tuyệt đối KHÔNG spam danh sách dài và KHÔNG dùng từ 'công tắc'."
            )
            ctx_blob = (
                f"URL: {base_url}\nStage: {status_stage}\nOverview: {notes.get('appOverview', 'Chưa khám phá')}\n"
                f"Detected Roles: {notes.get('detectedRoles', [])}\n"
                f"CommittedCases: {committed_cnt}, PendingProposalCases: {proposed_cnt}, LatestRun: {bool(latest_run)}"
            )
            reply = model.generate_chat(
                system_prompt + "\n\nNgữ cảnh Project:\n" + ctx_blob,
                [*(recent_messages[-6:] if recent_messages else []), {"role": "user", "content": message or "Xin chào"}],
                temperature=0.35,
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

    if status_stage == "DRAFT" and not notes:
        next_hint = "Hãy bấm **Xác nhận & Khám phá ngay** ở banner phía dưới (hoặc tab **Thiết lập & Nguồn**) để mình quét ứng dụng và đề xuất bộ Test Case."
    elif proposed_cnt > 0:
        next_hint = f"Hiện đang có **{proposed_cnt} Test Cases** chờ duyệt ở tab **Đề xuất Kế hoạch** — bạn có thể bỏ tick, chỉnh sửa rồi bấm **Áp dụng & Chạy**."
    elif committed_cnt > 0:
        next_hint = f"Project đã có **{committed_cnt} Test Cases** sẵn sàng. Bạn có thể gõ `/run` để chạy hoặc `/plan` để đề xuất thêm ca mới."
    else:
        next_hint = "Bạn có thể gõ `/plan` để mình đề xuất bộ Test Case động hoặc bấm nút **+** để đính kèm GitHub/PRD/RBAC."

    return {
        "assistantMessage": f"Chào bạn! Mình đang phụ trách Project `{base_url}`. {next_hint}",
        "actionType": "PROJECT_QA_CONVERSATION",
        "cardType": None,
        "cardPayload": None,
        "updatedState": updated_state,
        "triggerRun": None,
    }
