"""Help Center Knowledge Base & Intent-Routed Vietnamese AI Docs Assistant."""
from __future__ import annotations

import json
import logging
import math
import re
import unicodedata
from pathlib import Path
from typing import Any
from .model import NvidiaModel

logger = logging.getLogger(__name__)

MIN_DOC_SCORE = 1.8
MIN_NON_DOMAIN_SCORE = 6.5

STOPWORDS = frozenset({
    "va", "la", "co", "de", "cho", "voi", "trong", "nay", "nao", "the", "hom",
    "cach", "nhung", "mot", "cac", "ban", "toi", "minh", "nhu", "khi", "sau",
    "ve", "tu", "den", "tai", "tren", "duoi", "sao", "gi", "dau", "ai", "thi",
    "ma", "hay", "hoac", "neu", "duoc", "bi", "bi", "roi", "nhe", "nha", "nhieu",
    "and", "or", "the", "is", "are", "was", "were", "to", "in", "of", "on", "for",
    "with", "how", "what", "why", "when", "where", "can", "you", "your",
})

GREETING_EXACT = frozenset({
    "hi", "hello", "hey", "helo", "alo", "yo", "chao", "xin chao", "chao ban",
    "chao ad", "chao tro ly", "good morning", "good afternoon", "good evening",
    "cam on", "cam on ban", "thank", "thanks", "thank you", "tks", "ty",
    "ok", "oke", "okay", "uk", "vang", "da", "tot", "hay qua", "tuyet",
    "tam biet", "bye", "goodbye", "see you", "ban khoe khong", "khoe khong",
    "ban la ai", "ban la gi", "ban lam duoc gi", "ban giup gi duoc",
})

GREETING_PREFIX_RE = re.compile(
    r"^(hi+|hello+|hey+|alo+|xin chao|chao(\s+ban|\s+ad|\s+bot|\s+tro ly)?|cam on|thank(s|\s+you)?|ok(e|ay)?|bye|goodbye)[\s!.,?~]*$",
    re.IGNORECASE,
)

LOADSENSE_DOMAIN_HINTS = (
    "loadsense", "test", "kiem thu", "project", "du an", "url", "prompt", "uc",
    "github", "repo", "pat", "token", "rbac", "phan quyen", "dang nhap", "login",
    "thong luong", "diem nghen", "bottleneck", "rps", "p95", "p99", "latency", "do tre",
    "http", "400", "401", "403", "404", "422", "429", "500", "502", "503", "bad request",
    "soft error", "header", "csp", "cookie", "cors", "xss", "canary", "bao mat", "owasp",
    "playwright", "browser", "chromium", "bao cao", "report", "fix prompt", "diff card",
    "secret card", "exploration", "normalized spec", "localhost", "docker", "captcha",
    "waf", "api", "endpoint", "form", "bieu mau", "yaml", "json", "csv", "history",
    "lich su", "so sanh", "baseline", "cai dat", "nguong", "anomaly", "dead click",
    "tai lieu", "doc", "docs", "assertion", "testsprite", "secret", "dark mode",
    "bright mode", "theme", "sidebar", "selector", "status", "screenshot", "rate limit",
)

TROUBLESHOOT_HINTS = (
    "loi", "error", "bi chan", "khong vao duoc", "failed", "that bai", "400", "401",
    "403", "404", "422", "429", "500", "502", "503", "timeout", "captcha", "waf",
    "refused", "econnrefused", "cors", "unauthorized", "khong ket noi", "422 unprocessable",
)


def _strip_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFD", text or "")
    stripped = "".join(ch for ch in nfkd if unicodedata.category(ch) != "Mn")
    return stripped.replace("đ", "d").replace("Đ", "D").lower()


def _tokenize(text: str) -> list[str]:
    norm = _strip_accents(text)
    return [tok for tok in re.findall(r"[a-z0-9_]+", norm) if len(tok) >= 2 and tok not in STOPWORDS]


def _load_articles_payload() -> dict[str, Any]:
    candidates = [
        Path(__file__).resolve().parent / "data" / "help_articles.json",
        Path(__file__).resolve().parents[2] / "docs" / "help-center" / "articles.json",
    ]
    for path in candidates:
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    return {"version": "3.0.0", "categories": [], "articles": []}


class DocKnowledgeBase:
    """Indexes Help Center articles and runs an Intent-Routed Vietnamese AI Assistant."""

    def __init__(self) -> None:
        self.payload = _load_articles_payload()
        self.categories: list[dict[str, Any]] = self.payload.get("categories", [])
        self.articles: list[dict[str, Any]] = self.payload.get("articles", [])
        self.cat_map = {c["id"]: c for c in self.categories}
        self.article_map = {a["id"]: a for a in self.articles}
        self._doc_freq: dict[str, int] = {}
        self._article_tokens: dict[str, dict[str, list[str]]] = {}
        self._build_index()

    def _build_index(self) -> None:
        self._doc_freq.clear()
        self._article_tokens.clear()
        for art in self.articles:
            aid = art["id"]
            title_toks = _tokenize(art.get("title", "") + " " + art.get("summary", ""))
            sample_toks = _tokenize(" ".join(art.get("sampleQuestions", [])))
            kw_toks = _tokenize(" ".join(art.get("keywords", [])))
            body_parts: list[str] = []
            for sec in art.get("sections", []):
                body_parts.append(sec.get("heading", ""))
                body_parts.append(sec.get("body", ""))
                body_parts.extend(sec.get("steps", []) or [])
                if sec.get("promptSample"):
                    body_parts.append(sec["promptSample"])
            body_toks = _tokenize(" ".join(body_parts))
            self._article_tokens[aid] = {
                "title": title_toks,
                "samples": sample_toks,
                "keywords": kw_toks,
                "body": body_toks,
            }
            for tok in set(title_toks + sample_toks + kw_toks + body_toks):
                self._doc_freq[tok] = self._doc_freq.get(tok, 0) + 1

    def _score_article(self, query: str, aid: str) -> float:
        q_tokens = _tokenize(query)
        if not q_tokens:
            return 0.0
        n_docs = max(1, len(self.articles))
        fields = self._article_tokens.get(aid, {})
        weights = {"title": 3.2, "samples": 2.6, "keywords": 2.2, "body": 1.0}
        score = 0.0
        for tok in q_tokens:
            df = self._doc_freq.get(tok, 0)
            idf = math.log(1.0 + (n_docs - df + 0.5) / (df + 0.5))
            for fname, w in weights.items():
                f_toks = fields.get(fname, [])
                if f_toks:
                    tf = f_toks.count(tok)
                    if tf > 0:
                        score += w * idf * (1.0 + math.log(1.0 + tf))
        art = self.article_map[aid]
        q_norm = _strip_accents(query).strip()
        title_norm = _strip_accents(art.get("title", ""))
        if q_norm and q_norm in title_norm:
            score += 6.0
        return score

    def search_docs(self, query: str, limit: int = 8) -> dict[str, Any]:
        q = (query or "").strip()
        if not q:
            items = [self._to_search_hit(a, 1.0) for a in self.articles[:limit]]
            return {"query": "", "results": items, "suggestions": []}

        scored = []
        for art in self.articles:
            s = self._score_article(q, art["id"])
            if s > 0:
                scored.append((s, art))
        scored.sort(key=lambda pair: pair[0], reverse=True)
        results = [self._to_search_hit(art, round(score, 2)) for score, art in scored[:limit]]
        suggestions = []
        if not results:
            suggestions = [
                {"id": a["id"], "title": a["title"], "category": self.cat_map.get(a["category"], {}).get("title", a["category"])}
                for a in self.articles[:4]
            ]
        return {"query": q, "results": results, "suggestions": suggestions}

    def _to_search_hit(self, art: dict[str, Any], score: float) -> dict[str, Any]:
        cat_title = self.cat_map.get(art.get("category", ""), {}).get("title", art.get("category", ""))
        return {
            "id": art["id"],
            "category": art["category"],
            "categoryTitle": cat_title,
            "title": art["title"],
            "summary": art.get("summary", ""),
            "readingTime": art.get("readingTime", "2 phút đọc"),
            "score": score,
            "relatedQuestions": art.get("relatedQuestions", []),
        }

    def classify_intent(self, question: str) -> str:
        norm = re.sub(r"\s+", " ", _strip_accents(question)).strip()
        clean = norm.strip(" ?!.,~`\"'")
        if not clean:
            return "GREETING_SMALLTALK"
        if clean in GREETING_EXACT or GREETING_PREFIX_RE.match(clean):
            return "GREETING_SMALLTALK"

        words = clean.split()
        has_domain = any(
            (re.search(rf"\b{re.escape(hint)}\b", clean) is not None) if len(hint) <= 3 else (hint in clean)
            for hint in LOADSENSE_DOMAIN_HINTS
        )
        if len(words) <= 5 and not has_domain and any(
            w in words for w in ("hi", "hello", "hey", "chao", "alo", "cam", "thank", "thanks", "ok", "oke", "bye")
        ):
            return "GREETING_SMALLTALK"

        if any(h in clean for h in TROUBLESHOOT_HINTS) and has_domain:
            return "APP_TROUBLESHOOT"

        if has_domain:
            return "DOC_QA"

        search_res = self.search_docs(question, limit=1)
        top_hit = search_res["results"][0] if search_res["results"] else None
        if top_hit and float(top_hit.get("score", 0.0)) >= MIN_NON_DOMAIN_SCORE:
            art = self.article_map.get(top_hit["id"], {})
            q_acc = {w for w in re.findall(r"[^\W\d_]{3,}", (question or "").lower()) if _strip_accents(w) not in STOPWORDS}
            meta_txt = " ".join([
                art.get("title", ""),
                " ".join(art.get("keywords", []) or []),
                " ".join(art.get("sampleQuestions", []) or []),
            ]).lower()
            meta_acc = set(re.findall(r"[^\W\d_]{3,}", meta_txt))
            if len(q_acc & meta_acc) >= 2:
                return "DOC_QA"

        # Short conversational follow-ups or general "how does this work" stay helpful
        if len(words) <= 8 and any(w in clean for w in ("huong dan", "cach dung", "bat dau", "tinh nang", "giup")):
            return "DOC_QA"

        return "OUT_OF_SCOPE"

    def _greeting_reply(self, question: str, history: list[dict[str, str]], model: NvidiaModel) -> dict[str, Any]:
        clean = _strip_accents(question).strip(" ?!.,~")
        is_thanks_or_bye = any(k in clean for k in ("cam on", "thank", "tks", "bye", "tam biet", "ok", "oke"))
        suggested = [] if is_thanks_or_bye else [
            {"question": "Tạo Project mới & gắn GitHub Repo như thế nào?", "targetId": "project-agent-quickstart"},
            {"question": "Làm sao bật Đo thông lượng & Dò điểm nghẽn?", "targetId": "throughput-bottleneck-guide"},
        ]

        if model.is_configured():
            try:
                system_prompt = (
                    "Bạn là Trợ lý LoadSense thân thiện, nói tiếng Việt tự nhiên như đồng nghiệp QA. "
                    "Người dùng vừa chào hỏi hoặc xã giao ngắn. Hãy đáp lại thật ngắn gọn trong 1–2 câu, lịch sự, tự nhiên "
                    "và hỏi xem họ cần hỗ trợ tính năng gì trên LoadSense. KHÔNG liệt kê tài liệu dài dòng, KHÔNG dùng từ 'công tắc'."
                )
                msgs = [*(history[-4:] if history else []), {"role": "user", "content": question}]
                reply = model.generate_chat(system_prompt, msgs, temperature=0.4, max_tokens=256)
                if reply:
                    return {
                        "answer": reply.strip(),
                        "citations": [],
                        "relatedQuestions": suggested,
                        "mode": "chat_llm",
                        "intent": "GREETING_SMALLTALK",
                    }
            except Exception as exc:
                logger.warning("Greeting LLM fallback triggered: %s", exc)

        if any(k in clean for k in ("cam on", "thank", "tks")):
            text = "Không có chi! Khi nào bạn cần tra cứu cách tạo Project, thiết lập RBAC hay đọc báo cáo lỗi trên LoadSense cứ nhắn mình nhé."
        elif any(k in clean for k in ("bye", "tam biet")):
            text = "Chào tạm biệt bạn! Chúc phiên kiểm thử trên LoadSense diễn ra suôn sẻ."
        elif "la ai" in clean or "lam duoc gi" in clean:
            text = "Chào bạn! Mình là Trợ lý Tài liệu LoadSense — mình có thể hướng dẫn cách tạo Project kiểm thử với Agent, cấu hình GitHub/RBAC, giải mã lỗi HTTP/bảo mật và đọc biểu đồ điểm nghẽn."
        else:
            text = "Chào bạn! Mình có thể giúp gì cho bạn về cách dùng LoadSense hoặc đọc kết quả kiểm thử hôm nay?"

        return {
            "answer": text,
            "citations": [],
            "relatedQuestions": suggested,
            "mode": "chat_greeting",
            "intent": "GREETING_SMALLTALK",
        }

    def _out_of_scope_reply(self, question: str, model: NvidiaModel) -> dict[str, Any]:
        if model.is_configured():
            try:
                system_prompt = (
                    "Bạn là Trợ lý Tài liệu LoadSense. Câu hỏi của người dùng nằm ngoài phạm vi LoadSense và kiểm thử web/API. "
                    "Hãy từ chối lịch sự trong 1–2 câu tiếng Việt tự nhiên và gợi ý ngắn gọn những gì bạn hỗ trợ tốt trên LoadSense. "
                    "Tuyệt đối không bịa tài liệu và không dùng từ 'công tắc'."
                )
                reply = model.generate_chat(system_prompt, [{"role": "user", "content": question}], temperature=0.3, max_tokens=256)
                if reply:
                    return {
                        "answer": reply.strip(),
                        "citations": [],
                        "relatedQuestions": [],
                        "mode": "chat_llm",
                        "intent": "OUT_OF_SCOPE",
                    }
            except Exception as exc:
                logger.warning("Out-of-scope LLM fallback triggered: %s", exc)

        return {
            "answer": "Xin lỗi, mình là Trợ lý chuyên hỗ trợ sử dụng LoadSense (tạo Project kiểm thử tự hành, kết nối GitHub/RBAC, đọc lỗi HTTP/OWASP và đo điểm nghẽn) nên chưa thể trả lời câu hỏi ngoài phạm vi này. Bạn cần hướng dẫn về phần nào trong LoadSense cứ hỏi mình nhé!",
            "citations": [],
            "relatedQuestions": [],
            "mode": "out_of_scope",
            "intent": "OUT_OF_SCOPE",
        }

    def answer_question(self, question: str, history: list[dict[str, str]], model: NvidiaModel) -> dict[str, Any]:
        intent = self.classify_intent(question)
        if intent == "GREETING_SMALLTALK":
            return self._greeting_reply(question, history, model)
        if intent == "OUT_OF_SCOPE":
            return self._out_of_scope_reply(question, model)

        search_res = self.search_docs(question, limit=4)
        relevant_hits = [r for r in search_res["results"] if float(r.get("score", 0)) >= MIN_DOC_SCORE]
        matched_articles = [self.article_map[r["id"]] for r in relevant_hits[:3] if r["id"] in self.article_map]

        context_chunks = []
        for art in matched_articles:
            sec_texts = []
            for sec in art.get("sections", []):
                steps_txt = "\n".join(f"- {s}" for s in (sec.get("steps") or []))
                prompt_txt = f"\nMẫu Prompt: {sec['promptSample']}" if sec.get("promptSample") else ""
                sec_texts.append(f"### {sec.get('heading')}\n{sec.get('body')}\n{steps_txt}{prompt_txt}")
            context_chunks.append({
                "articleId": art["id"],
                "title": art["title"],
                "summary": art.get("summary", ""),
                "content": "\n".join(sec_texts),
            })

        if model.is_configured():
            try:
                schema = {
                    "type": "object",
                    "properties": {
                        "answer": {"type": "string"},
                        "citedArticleIds": {"type": "array", "items": {"type": "string"}},
                    },
                    "required": ["answer", "citedArticleIds"],
                }
                instruction = (
                    "Bạn là Trợ lý Tài liệu & Chuyên gia QA của nền tảng LoadSense. "
                    "Hãy trả lời câu hỏi của người dùng bằng tiếng Việt tự nhiên, súc tích, đúng trọng tâm (không xả văn bản dài dòng thừa thãi). "
                    "Nếu có 'contextChunks' phù hợp, ưu tiên bám sát hướng dẫn thực tế trong tài liệu LoadSense; "
                    "nếu câu hỏi về xử lý lỗi kỹ thuật (intent=APP_TROUBLESHOOT), kết hợp thêm chẩn đoán kỹ thuật chuẩn xác. "
                    "Trong 'citedArticleIds', CHỈ liệt kê tối đa 2 articleId bạn thực sự trích dẫn từ contextChunks (để [] nếu không dùng bài nào). "
                    "Không bịa tên nút/màn hình không có trong tài liệu và không sử dụng từ 'công tắc' (hãy gọi là tùy chọn hoặc nút bật/tắt)."
                )
                llm_out = model.generate(
                    instruction,
                    {
                        "intent": intent,
                        "question": question,
                        "recentHistory": history[-8:] if history else [],
                        "contextChunks": context_chunks,
                    },
                    schema,
                )
                answer_text = str(llm_out.get("answer", "")).strip()
                if answer_text:
                    raw_cited = llm_out.get("citedArticleIds") or []
                    valid_cited = [aid for aid in raw_cited if isinstance(aid, str) and aid in self.article_map][:2]
                    citations = [
                        {
                            "articleId": aid,
                            "title": self.article_map[aid]["title"],
                            "category": self.cat_map.get(self.article_map[aid]["category"], {}).get("title", self.article_map[aid]["category"]),
                        }
                        for aid in valid_cited
                    ]
                    related: list[dict[str, str]] = []
                    seen_q: set[str] = set()
                    for aid in valid_cited:
                        for rq in self.article_map[aid].get("relatedQuestions", []):
                            q_text = rq.get("question", "")
                            if q_text and q_text not in seen_q:
                                seen_q.add(q_text)
                                related.append({"question": q_text, "targetId": rq.get("targetId", aid)})
                            if len(related) >= 3:
                                break
                        if len(related) >= 3:
                            break
                    return {
                        "answer": answer_text,
                        "citations": citations,
                        "relatedQuestions": related[:3],
                        "mode": "rag_llm",
                        "intent": intent,
                    }
            except Exception as exc:
                logger.warning("Doc QA LLM failed, falling back cleanly: %s", exc)

        if matched_articles:
            primary = matched_articles[0]
            lines = [f"**{primary['title']}**", primary.get("summary", "")]
            for sec in primary.get("sections", [])[:2]:
                lines.append(f"\n**{sec.get('heading', '')}**")
                if sec.get("body"):
                    lines.append(sec["body"])
                for idx, step in enumerate((sec.get("steps") or [])[:4], start=1):
                    lines.append(f"{idx}. {step}")
                if sec.get("promptSample"):
                    lines.append(f"\nMẫu tham khảo:\n`{sec['promptSample']}`")
            return {
                "answer": "\n".join(line for line in lines if line),
                "citations": [{
                    "articleId": primary["id"],
                    "title": primary["title"],
                    "category": self.cat_map.get(primary["category"], {}).get("title", primary["category"]),
                }],
                "relatedQuestions": (primary.get("relatedQuestions") or [])[:2],
                "mode": "extractive_doc",
                "intent": intent,
            }

        return {
            "answer": "Mình chưa tìm thấy mục tài liệu nào khớp sát câu hỏi của bạn. Bạn có thể mô tả rõ hơn tên chức năng (ví dụ: tạo Project với GitHub, cấu hình tài khoản RBAC, sửa kế hoạch Diff Card hay đọc biểu đồ điểm nghẽn) để mình hướng dẫn chính xác nhé!",
            "citations": [],
            "relatedQuestions": [],
            "mode": "no_match",
            "intent": intent,
        }
