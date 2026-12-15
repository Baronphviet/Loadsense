import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import helpData from '../data/helpArticles.json'
import { ArrowUpRightIcon, BookOpenIcon, MessageSquareIcon, RefreshIcon, SendIcon } from './Icons'

const INITIAL_ASSISTANT_MSG = {
  role: 'assistant',
  content: 'Xin chào! Tôi là Trợ lý Tài liệu LoadSense. Bạn muốn hỏi cách tạo Project, thiết lập RBAC, sửa Kế hoạch Test hay đọc báo cáo lỗi?',
  citations: [],
  relatedQuestions: [
    { question: 'Khởi tạo Project với GitHub Repo & PRD như thế nào?', targetId: 'project-agent-quickstart' },
    { question: 'Cách tinh chỉnh Kế hoạch Test Case động bằng chat?', targetId: 'dynamic-plan-diff' },
    { question: 'Đo thông lượng & Dò điểm nghẽn đọc kết quả thế nào?', targetId: 'reading-knee-point' },
  ],
}

function renderInline(text) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i}>{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={i} style={{ padding: '1px 4px', borderRadius: 3, background: 'var(--bg-muted)' }}>{part.slice(1, -1)}</code>
    }
    return part
  })
}

function localDocFallback(question) {
  const norm = String(question || '').toLowerCase().trim()
  const greetings = ['hi', 'hello', 'hey', 'chao', 'xin chao', 'alo', 'cam on', 'thank', 'thanks', 'ok', 'oke', 'bye']
  if (greetings.some(g => norm === g || norm.startsWith(`${g} `)) && norm.split(/\s+/).length <= 5) {
    return {
      answer: 'Chào bạn! Mình là Trợ lý Tài liệu LoadSense. Bạn cần hướng dẫn về chức năng nào hôm nay?',
      citations: [],
      relatedQuestions: [],
      mode: 'chat_greeting',
    }
  }
  const articles = helpData.articles || []
  const matched = articles.find(a =>
    a.keywords?.some(k => norm.includes(k.toLowerCase())) || norm.includes(a.title.toLowerCase()),
  )
  if (!matched) {
    return {
      answer: 'Hiện chưa kết nối được tới AI Service và chưa có tài liệu khớp chính xác câu hỏi này. Bạn hãy thử gõ tên chức năng cụ thể (ví dụ: Project, RBAC, HTTP 400, Điểm nghẽn).',
      citations: [],
      relatedQuestions: [],
      mode: 'no_match',
    }
  }
  const firstSec = matched.sections?.[0]
  const steps = (firstSec?.steps || []).slice(0, 3).map((s, i) => `${i + 1}. ${s}`).join('\n')
  return {
    answer: `**${matched.title}**\n${matched.summary}\n${steps}`,
    citations: [{ articleId: matched.id, title: matched.title, category: matched.category }],
    relatedQuestions: (matched.relatedQuestions || []).slice(0, 2),
    mode: 'extractive_doc',
  }
}

export default function DocChatDrawer({
  open,
  initialPrompt = '',
  token,
  onClose,
  onOpenArticle,
}) {
  const [messages, setMessages] = useState([INITIAL_ASSISTANT_MSG])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const lastBubbleRef = useRef(null)

  useEffect(() => {
    if (open && initialPrompt) {
      setInput(initialPrompt)
    }
  }, [open, initialPrompt])

  useEffect(() => {
    if (open && lastBubbleRef.current) {
      lastBubbleRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [messages.length, open, busy])

  async function askQuestion(questionText) {
    const q = (questionText || input).trim()
    if (!q || busy) return
    setInput('')
    const history = messages.slice(-8).map(m => ({ role: m.role, content: m.content }))
    setMessages(prev => [...prev, { role: 'user', content: q }])
    setBusy(true)
    try {
      const res = await api('/docs/chat', {
        token,
        method: 'POST',
        body: { question: q, history },
      })
      setMessages(prev => [
        ...prev,
        {
          role: 'assistant',
          content: res.answer,
          citations: res.citations || [],
          relatedQuestions: res.relatedQuestions || [],
        },
      ])
    } catch {
      const fb = localDocFallback(q)
      setMessages(prev => [
        ...prev,
        {
          role: 'assistant',
          content: fb.answer,
          citations: fb.citations,
          relatedQuestions: fb.relatedQuestions,
        },
      ])
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="chat-drawer" role="dialog" aria-modal="true" aria-label="Trợ lý Tài liệu AI" onClick={e => e.stopPropagation()}>
        <header className="chat-drawer-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <MessageSquareIcon size={16} />
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 13.5, display: 'block' }}>Trợ lý Tài liệu AI</strong>
              <small style={{ fontSize: 11, color: 'var(--fg-tertiary)', display: 'block' }}>Hỏi đáp tự nhiên &amp; tra cứu chuẩn xác</small>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setMessages([INITIAL_ASSISTANT_MSG])}
              title="Bắt đầu cuộc trò chuyện mới"
            >
              <RefreshIcon size={12} />
              Mới
            </button>
            <button type="button" className="btn btn-sm" onClick={onClose}>Đóng</button>
          </div>
        </header>

        <div className="chat-drawer-body">
          {messages.map((m, idx) => {
            const isLast = idx === messages.length - 1
            return (
              <div key={idx} ref={isLast ? lastBubbleRef : null} className={`chat-bubble ${m.role}`}>
                <div style={{ whiteSpace: 'pre-wrap' }}>
                  {String(m.content || '').split('\n').map((line, lIdx) => (
                    <div key={lIdx} style={{ minHeight: line.trim() ? 'auto' : 6 }}>{renderInline(line)}</div>
                  ))}
                </div>

                {m.citations?.length > 0 && (
                  <div className="chat-citations">
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--fg-tertiary)' }}>Bài hướng dẫn liên quan:</span>
                    {m.citations.map(c => (
                      <button
                        key={c.articleId}
                        type="button"
                        className="citation-link"
                        onClick={() => {
                          onOpenArticle?.(c.articleId)
                          onClose()
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                          <BookOpenIcon size={12} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.title}</span>
                        </span>
                        <ArrowUpRightIcon size={12} />
                      </button>
                    ))}
                  </div>
                )}

                {m.relatedQuestions?.length > 0 && (
                  <div className="chat-citations">
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--fg-tertiary)' }}>Gợi ý hỏi tiếp:</span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {m.relatedQuestions.map((rq, rIdx) => (
                        <button
                          key={rIdx}
                          type="button"
                          className="preset-chip"
                          style={{ textAlign: 'left' }}
                          onClick={() => void askQuestion(rq.question)}
                        >
                          {rq.question}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
          {busy && (
            <div ref={lastBubbleRef} className="chat-bubble assistant">
              <span className="pulse-dot" style={{ display: 'inline-block', marginRight: 8 }} />
              Đang suy nghĩ…
            </div>
          )}
        </div>

        <form
          className="chat-drawer-foot"
          onSubmit={e => {
            e.preventDefault()
            void askQuestion(input)
          }}
        >
          <input
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder="Nhập câu hỏi hoặc lời chào…"
            aria-label="Câu hỏi cho Trợ lý Tài liệu AI"
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !input.trim()} aria-label="Gửi câu hỏi">
            <SendIcon size={14} />
          </button>
        </form>
      </aside>
    </div>
  )
}
