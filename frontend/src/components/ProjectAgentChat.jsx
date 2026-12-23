import { useEffect, useRef, useState } from 'react'
import { api, apiUpload, resolveMediaUrl, statusLabels } from '../api'
import ChatGitHubPicker from './ChatGitHubPicker'
import {
  BookOpenIcon,
  ClockIcon,
  CopyIcon,
  FileTextIcon,
  GitBranchIcon,
  GlobeIcon,
  LockIcon,
  PanelLeftIcon,
  PlayIcon,
  PlusIcon,
  SendIcon,
  SparklesIcon,
  StopIcon,
  XIcon,
} from './Icons'

function formatTimer(totalSec) {
  const s = Math.max(0, Number(totalSec || 0))
  const mm = String(Math.floor(s / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

const SLASH_COMMANDS = [
  { cmd: '/setup', desc: 'Xem & xác nhận Thiết lập Project', needsUrl: false },
  { cmd: '/explore', desc: 'Quét ứng dụng & Hỏi làm rõ (Exploration)', needsUrl: true },
  { cmd: '/plan', desc: 'Khám phá & Đề xuất Kế hoạch Test Case động', needsUrl: true },
  { cmd: '/run', desc: 'Chạy các Test Cases hiện có', needsUrl: true },
  { cmd: '/failures', desc: 'Phân loại lỗi & Tạo Master Fix Prompt', needsUrl: true },
  { cmd: '/new', desc: 'Mở Phiên Agent mới (giữ nguyên Test Cases)', needsUrl: false },
]

const PHASE_HINTS = [
  'Agent đang xử lý yêu cầu và kiểm tra ngữ cảnh Project…',
  'Đang truy cập ứng dụng bằng trình duyệt Chromium & thu thập DOM…',
  'Đang phân tích luồng nghiệp vụ, biểu mẫu & chuẩn hóa đặc tả…',
  'Đang hoàn tất đề xuất & tổng hợp thẻ tương tác…',
]

const ACTION_TRACE_LABELS = {
  ONBOARDING_GUIDE: 'Hoàn tất · Hướng dẫn bắt đầu',
  PROPOSE_SETUP: 'Hoàn tất · Chuẩn bị đề xuất Thiết lập',
  SETUP_AND_RECON: 'Hoàn tất · Khám phá màn hình & câu hỏi làm rõ',
  CONFIRM_SETUP_AND_EXPLORE: 'Hoàn tất · Khám phá trình duyệt & lập Kế hoạch',
  EXPLORE_AND_GENERATE_PLAN: 'Hoàn tất · Tổng hợp Spec & Kế hoạch Test',
  MODIFY_PLAN_BY_CHAT: 'Hoàn tất · Cập nhật Kế hoạch theo yêu cầu',
  EXECUTE_TESTS: 'Hoàn tất · Khởi chạy phiên kiểm thử',
  TRIAGE_FAILURES_AND_FIX_PROMPT: 'Hoàn tất · Phân loại nguyên nhân lỗi & Fix Prompt',
  PROJECT_QA_CONVERSATION: 'Hoàn tất · Giải đáp theo ngữ cảnh dự án',
}

function renderInline(text) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={i} style={{ padding: '1px 4px', borderRadius: 3, background: 'var(--bg-muted)' }}>{part.slice(1, -1)}</code>
    }
    return part
  })
}

function splitMdRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

function isMdTableSeparator(line) {
  const cells = splitMdRow(line)
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))
}

function renderMessageContent(text) {
  const lines = String(text || '').split('\n')
  const blocks = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (
      line.trim().startsWith('|') &&
      i + 1 < lines.length &&
      lines[i + 1].trim().startsWith('|') &&
      isMdTableSeparator(lines[i + 1])
    ) {
      const headers = splitMdRow(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitMdRow(lines[i]))
        i += 1
      }
      blocks.push({ type: 'table', headers, rows })
      continue
    }
    blocks.push({ type: 'line', text: line })
    i += 1
  }

  return blocks.map((b, bIdx) => {
    if (b.type === 'table') {
      return (
        <div key={bIdx} className="chat-md-table-wrap">
          <table className="mono-table chat-md-table">
            <thead>
              <tr>
                {b.headers.map((h, hIdx) => <th key={hIdx}>{renderInline(h)}</th>)}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, rIdx) => (
                <tr key={rIdx}>
                  {b.headers.map((_, cIdx) => (
                    <td key={cIdx}>{renderInline(r[cIdx] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    return <div key={bIdx} style={{ minHeight: b.text.trim() ? 'auto' : 5 }}>{renderInline(b.text)}</div>
  })
}

export default function ProjectAgentChat({
  project,
  token,
  githubAccountsVersion = 0,
  onOpenSettings,
  latestRun = null,
  activeRun = null,
  isRunning = false,
  externalPrompt = null,
  rightPanelVisible = true,
  onToggleRightPanel,
  onProjectUpdated,
  onRunStarted,
  onSelectTab,
  onApplyPlan,
  onRejectPlan,
  onNewSession,
  onCopyText,
  onBusyChange = null,
}) {
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [busySeconds, setBusySeconds] = useState(0)
  const [pendingUserText, setPendingUserText] = useState('')
  const [queuedMessages, setQueuedMessages] = useState([])
  const [error, setError] = useState('')
  const [infoNotice, setInfoNotice] = useState('')
  const [attachOpen, setAttachOpen] = useState(false)
  const [attachMode, setAttachMode] = useState('github') // 'github' | 'docs' | 'rbac' | 'url'

  // Temporary attachment drafts (cleared after send so secrets never linger)
  const [attUrl, setAttUrl] = useState('')
  const [attDocs, setAttDocs] = useState('')
  const [uploadingDoc, setUploadingDoc] = useState(false)
  const [attRoles, setAttRoles] = useState([{ roleName: 'admin', loginUrl: '', username: '', password: '' }])

  // Interactive card state
  const [clarifyAnswers, setClarifyAnswers] = useState({})

  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  const bottomRef = useRef(null)
  const inputRef = useRef(null)
  const lastExternalTsRef = useRef(null)
  const abortControllerRef = useRef(null)
  const cancelledByUserRef = useRef(false)
  const nextImmediateRef = useRef(null)

  const messages = project?.messages || []
  const proposedGroups = project?.proposedPlan || []
  const pendingProposalCount = proposedGroups.reduce((sum, g) => sum + (g.testCases?.length || 0), 0)
  const hasUrl = Boolean(project?.baseUrl && project.baseUrl.trim())
  const activeSession = (project?.sessions || []).find(s => s.sessionId === project?.activeSessionId)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [messages.length, pendingUserText, busy])

  useEffect(() => {
    if (!busy) {
      setBusySeconds(0)
      return
    }
    const timer = setInterval(() => setBusySeconds(s => s + 1), 1000)
    return () => clearInterval(timer)
  }, [busy])

  async function sendToAgent(
    { message = '', cardAction = null, attachments = null } = {},
    { switchTabAfter = null, enqueueIfBusy = true } = {},
  ) {
    if (!project?.id) return
    const trimmed = String(message || '').trim()
    if (trimmed === '/new' && !busy) {
      setInput('')
      await onNewSession?.()
      return
    }

    if (busy) {
      if (enqueueIfBusy && (trimmed || attachments || cardAction)) {
        const qItem = {
          id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          message: trimmed,
          cardAction,
          attachments,
          switchTabAfter,
          label: trimmed || (cardAction?.type ? `Thao tác: ${cardAction.type}` : 'Ngữ cảnh đính kèm'),
        }
        setQueuedMessages(prev => [...prev, qItem])
        setInput('')
        setAttachOpen(false)
        setInfoNotice('Đã thêm yêu cầu vào hàng đợi. Agent sẽ tự gửi sau lượt hiện tại (hoặc bấm Ngắt & gửi ngay).')
      }
      return
    }

    const controller = new AbortController()
    abortControllerRef.current = controller
    cancelledByUserRef.current = false
    setBusy(true)
    setError('')
    setInfoNotice('')
    setPendingUserText(trimmed || (cardAction?.type ? `Thao tác: ${cardAction.type}` : ''))
    try {
      const res = await api(`/projects/${project.id}/agent/chat`, {
        token,
        method: 'POST',
        signal: controller.signal,
        body: {
          message: trimmed,
          cardAction,
          attachments,
        },
      })
      if (res.project) onProjectUpdated?.(res.project)
      if (res.startedRun) {
        onRunStarted?.(res.startedRun)
        onSelectTab?.('runs')
      } else if (switchTabAfter) {
        onSelectTab?.(switchTabAfter)
      } else if (res.assistantMessage?.cardType === 'PLAN_DIFF') {
        onSelectTab?.('plan')
      } else if (res.assistantMessage?.cardType === 'CLARIFICATION') {
        onSelectTab?.('exploration')
      } else if (res.assistantMessage?.cardType === 'SETUP_PROPOSAL') {
        onSelectTab?.('setup')
      } else if (res.assistantMessage?.cardType === 'RUN_TRIAGE') {
        onSelectTab?.('insights')
      }
      setInput('')
      setAttachOpen(false)
      setAttRoles([{ roleName: 'admin', loginUrl: project?.baseUrl || '', username: '', password: '' }])
    } catch (e) {
      if (cancelledByUserRef.current || e?.name === 'AbortError' || String(e?.message || '').includes('Đã ngắt')) {
        setInfoNotice('Đã ngắt lượt xử lý hiện tại.')
      } else {
        setError(e.message)
      }
    } finally {
      abortControllerRef.current = null
      cancelledByUserRef.current = false
      setPendingUserText('')
      setBusy(false)
    }
  }

  async function interruptCurrentRun(queuedItem = null) {
    if (!project?.id) return
    if (queuedItem) {
      nextImmediateRef.current = queuedItem
      setQueuedMessages(prev => prev.filter(x => x.id !== queuedItem.id))
    }
    cancelledByUserRef.current = true
    abortControllerRef.current?.abort()
    try {
      await api(`/projects/${project.id}/agent/cancel`, { token, method: 'POST' })
    } catch {
      // Ignore network/cancel race errors
    }
  }

  const sendToAgentRef = useRef(sendToAgent)
  sendToAgentRef.current = sendToAgent

  // Auto-drain queued messages (prioritizing any item chosen via "Ngắt & gửi ngay")
  useEffect(() => {
    if (busy) return
    if (nextImmediateRef.current) {
      const next = nextImmediateRef.current
      nextImmediateRef.current = null
      void sendToAgentRef.current(
        { message: next.message, cardAction: next.cardAction, attachments: next.attachments },
        { switchTabAfter: next.switchTabAfter, enqueueIfBusy: false },
      )
      return
    }
    if (queuedMessages.length > 0) {
      const [first, ...rest] = queuedMessages
      setQueuedMessages(rest)
      void sendToAgentRef.current(
        { message: first.message, cardAction: first.cardAction, attachments: first.attachments },
        { switchTabAfter: first.switchTabAfter, enqueueIfBusy: false },
      )
    }
  }, [busy, queuedMessages])

  // Receive prompts triggered from ProjectDocsPanel ("Hỏi Agent về mục này ->")
  useEffect(() => {
    if (!externalPrompt?.ts || externalPrompt.ts === lastExternalTsRef.current) return
    lastExternalTsRef.current = externalPrompt.ts
    if (externalPrompt.autoSend) {
      void sendToAgentRef.current({ message: externalPrompt.text })
    } else {
      setInput(externalPrompt.text || '')
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [externalPrompt])

  function submitAttachments() {
    const payload = {}
    if (attachMode === 'url' && attUrl.trim()) payload.targetUrl = attUrl.trim()
    if (attachMode === 'docs' && attDocs.trim()) payload.docsContext = attDocs.trim()
    if (attachMode === 'rbac') {
      const valid = attRoles.filter(r => r.roleName.trim() && r.username.trim())
      if (valid.length) payload.authRoles = valid
    }
    if (Object.keys(payload).length === 0) {
      setAttachOpen(false)
      return
    }
    void sendToAgent({
      message: input.trim() || 'Đã đính kèm ngữ cảnh mới cho Project, hãy phân tích giúp tôi.',
      attachments: payload,
    })
  }

  async function handleDocFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 10 * 1024 * 1024) {
      setError('Tài liệu vượt quá giới hạn tối đa 10 MB.')
      return
    }
    setUploadingDoc(true)
    setError('')
    try {
      const res = await apiUpload(`/projects/${project.id}/docs/upload`, { token, file })
      const updated = await api(`/projects/${project.id}`, { token })
      onProjectUpdated?.(updated)
      setInfoNotice(`Đã nạp ${res?.docMeta?.filename || file.name} (${res?.docMeta?.pageCount || 1} trang).`)
      setAttachOpen(false)
    } catch (err) {
      setError(err.message)
    } finally {
      setUploadingDoc(false)
    }
  }

  const showSlashMenu = input.startsWith('/') && !input.includes(' ')
  const slashMatches = SLASH_COMMANDS.filter(s => s.cmd.startsWith(input.toLowerCase()))
  const phaseHint = PHASE_HINTS[Math.min(PHASE_HINTS.length - 1, Math.floor(busySeconds / 6))]

  const quickCommands = !hasUrl
    ? ['Quy trình kiểm thử diễn ra thế nào?', 'Chạy test có làm hỏng dữ liệu không?']
    : project?.onboardingStatus === 'DRAFT'
      ? ['/setup', 'Khi bấm khám phá thì Agent làm gì?']
      : pendingProposalCount > 0
        ? ['Giải thích các Test Case đang đề xuất', 'Thêm 1 case kiểm tra biên dữ liệu']
        : latestRun
          ? ['/failures', '/run', 'Thêm 1 case kiểm tra dữ liệu biên']
          : ['/run', '/plan']

  const statusTag = !hasUrl
    ? 'Bản nháp · Hỏi đáp'
    : pendingProposalCount > 0
      ? `+${pendingProposalCount} chờ duyệt`
      : project?.onboardingStatus === 'DRAFT'
        ? 'Chờ tạo dự án'
        : project?.onboardingStatus || 'READY'

  return (
    <aside className="agent-chat-rail" aria-label="AI Testing Agent của Project">
      <header className="agent-chat-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <SparklesIcon size={15} />
          <div style={{ minWidth: 0 }}>
            <strong style={{ fontSize: 13, display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {activeSession?.title || 'Project Testing Agent'}
            </strong>
            <small style={{ fontSize: 11, color: 'var(--fg-tertiary)', display: 'block' }}>
              {hasUrl ? project.baseUrl : 'Chưa gắn URL · Có thể hỏi đáp trước'}
            </small>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span className="mono-badge">{statusTag}</span>
          {onNewSession && (
            <button type="button" className="btn btn-sm" onClick={() => void onNewSession()} title="Mở Phiên Agent mới">
              <PlusIcon size={12} /> Mới
            </button>
          )}
          {!rightPanelVisible && onToggleRightPanel && (
            <button type="button" className="btn btn-sm" onClick={onToggleRightPanel}>
              <PanelLeftIcon size={12} /> Mở khung phải
            </button>
          )}
        </div>
      </header>

      <div className="agent-chat-body">
        {messages.map((m, idx) => (
          <div key={m.id || idx} className={`agent-msg ${m.role}`}>
            {m.role === 'assistant' && m.actionType && ACTION_TRACE_LABELS[m.actionType] && (
              <details className="step-trace">
                <summary>{ACTION_TRACE_LABELS[m.actionType]}</summary>
                <div className="step-trace-body">
                  <span>Hành động: <code>{m.actionType}</code></span>
                  {m.cardPayload?.stepsSummary?.length > 0 && (
                    <ul>
                      {m.cardPayload.stepsSummary.map((st, sIdx) => <li key={sIdx}>{st}</li>)}
                    </ul>
                  )}
                </div>
              </details>
            )}

            <div style={{ whiteSpace: 'pre-wrap' }}>
              {renderMessageContent(m.content)}
            </div>

            {m.cardType === 'ONBOARDING_GUIDE' && m.cardPayload?.suggestedPrompts?.length > 0 && (
              <div className="agent-card">
                <div className="agent-card-head">
                  <strong style={{ fontSize: 12 }}>Câu hỏi thường gặp cho người mới</strong>
                  <button type="button" className="btn btn-sm" onClick={() => onSelectTab?.('docs')}>
                    <BookOpenIcon size={12} /> Xem Tài liệu
                  </button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {m.cardPayload.suggestedPrompts.map(sp => (
                    <button
                      key={sp}
                      type="button"
                      className="preset-chip"
                      disabled={busy}
                      onClick={() => void sendToAgent({ message: sp })}
                    >
                      {sp}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {m.cardType === 'SETUP_PROPOSAL' && m.cardPayload && (
              <div className="agent-card">
                <div className="agent-card-head">
                  <strong style={{ fontSize: 12.5 }}>Đề xuất Thiết lập Dự án</strong>
                  <span className="mono-badge subtle">
                    {m.cardPayload.projectType || project?.projectType || 'UI'} · {m.cardPayload.environmentType || project?.environmentType || 'STAGING'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>
                  <code>{m.cardPayload.baseUrl || project?.baseUrl || 'Chưa có URL'}</code>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-sm" onClick={() => onSelectTab?.('setup')}>
                    Kiểm tra Thiết lập
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => onSelectTab?.('docs')}>
                    <BookOpenIcon size={12} /> Đọc Tài liệu
                  </button>
                </div>
              </div>
            )}

            {m.cardType === 'AUTH_CHOICE' && m.cardPayload && (
              <div className="agent-card">
                <div className="agent-card-head">
                  <strong style={{ fontSize: 12.5 }}>Phát hiện Cổng Đăng nhập (Login Wall)</strong>
                  <span className="status-pill blocked">Cần xác thực</span>
                </div>
                <p style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>
                  Ứng dụng có màn hình đăng nhập tại <code>{m.cardPayload.loginUrl || project?.baseUrl}</code>.
                  Bạn muốn cung cấp tài khoản test, để Agent tự đăng ký rồi đăng nhập, hay chỉ kiểm thử phần công khai?
                </p>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => { setAttachMode('rbac'); setAttachOpen(true) }}
                  >
                    <LockIcon size={12} /> Nhập tài khoản có sẵn
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => void sendToAgent({
                      message: 'Cho phép Agent tự đăng ký tài khoản test và đăng nhập thử',
                      cardAction: {
                        type: 'AUTO_SIGNUP_AND_LOGIN',
                        signupUrl: m.cardPayload.signupCandidates?.[0]?.href || m.cardPayload.loginUrl || null,
                      },
                    })}
                  >
                    Tự đăng ký &amp; Đăng nhập
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => void sendToAgent({
                      message: 'Bỏ qua đăng nhập, chỉ kiểm thử các trang công khai',
                      cardAction: { type: 'CONTINUE_PUBLIC_ONLY' },
                    })}
                  >
                    Chỉ test công khai
                  </button>
                </div>
              </div>
            )}

            {m.cardType === 'AUTO_SIGNUP_RESULT' && m.cardPayload && (
              <div className="agent-card">
                <div className="agent-card-head">
                  <strong style={{ fontSize: 12.5 }}>Kết quả Tự đăng ký Tài khoản</strong>
                  <span className={`status-pill ${m.cardPayload.ok ? 'passed' : 'blocked'}`}>
                    {m.cardPayload.ok ? 'Thành công' : (m.cardPayload.status || 'Thất bại')}
                  </span>
                </div>
                {m.cardPayload.ok && m.cardPayload.account ? (
                  <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div><strong>Email / User:</strong> <code>{m.cardPayload.account.email}</code></div>
                    <div><strong>Password:</strong> <code>{m.cardPayload.account.password}</code></div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onCopyText?.(`${m.cardPayload.account.email}\n${m.cardPayload.account.password}`, 'Đã sao chép tài khoản test')}
                      >
                        <CopyIcon size={12} /> Sao chép
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() => void sendToAgent({
                          message: 'Lập kế hoạch kiểm thử sau khi đã đăng nhập',
                          cardAction: { type: 'EXPLORE_AND_GENERATE_PLAN' },
                        }, { switchTabAfter: 'plan' })}
                      >
                        Sinh Kế hoạch Test
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--fg-secondary)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div>{m.cardPayload.reason}</div>
                    {m.cardPayload.screenshot && (
                      <img
                        src={resolveMediaUrl(m.cardPayload.screenshot, token)}
                        alt="Ảnh màn hình đăng ký lỗi"
                        style={{ width: '100%', borderRadius: 6, border: '1px solid var(--border-hairline)' }}
                      />
                    )}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn-sm" onClick={() => { setAttachMode('rbac'); setAttachOpen(true) }}>
                        <LockIcon size={12} /> Cung cấp tài khoản có sẵn
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={() => void sendToAgent({
                          message: 'Chỉ kiểm thử công khai',
                          cardAction: { type: 'CONTINUE_PUBLIC_ONLY' },
                        })}
                      >
                        Chỉ test công khai
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {m.cardType === 'CLARIFICATION' && m.cardPayload && (
              <div className="agent-card">
                <div className="agent-card-head">
                  <strong style={{ fontSize: 12.5 }}>Câu hỏi Làm rõ trước khi Lập Kế hoạch</strong>
                  <span className="mono-badge subtle">{(m.cardPayload.detectedRoles || []).join(', ')}</span>
                </div>
                {(m.cardPayload.questions || []).map(q => (
                  <div key={q.id} style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6, borderTop: '1px solid var(--border-hairline)' }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span className="triage-pill">{q.category}</span>
                      <strong style={{ fontSize: 12 }}>{q.question}</strong>
                    </div>
                    <small style={{ fontSize: 11, color: 'var(--fg-tertiary)' }}>{q.whyItMatters}</small>
                    {q.options?.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                        {q.options.map(opt => (
                          <button
                            key={opt}
                            type="button"
                            className={`filter-chip ${clarifyAnswers[q.id] === opt ? 'active' : ''}`}
                            onClick={() => setClarifyAnswers(prev => ({ ...prev, [q.id]: opt }))}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    )}
                    {q.inputType === 'secret_rbac' ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ alignSelf: 'flex-start' }}
                        onClick={() => { setAttachMode('rbac'); setAttachOpen(true) }}
                      >
                        <LockIcon size={12} />
                        Mở Secret Card nhập tài khoản RBAC
                      </button>
                    ) : (
                      <input
                        type="text"
                        placeholder={q.defaultAnswer || 'Nhập câu trả lời ngắn…'}
                        value={clarifyAnswers[q.id] || ''}
                        onChange={e => setClarifyAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
                      />
                    )}
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => void sendToAgent({
                      message: 'Gửi câu trả lời làm rõ và lập kế hoạch Test Case động',
                      cardAction: {
                        type: 'EXPLORE_AND_GENERATE_PLAN',
                        answers: (m.cardPayload.questions || []).map(q => ({
                          id: q.id,
                          question: q.question,
                          answer: clarifyAnswers[q.id] || q.defaultAnswer || '',
                        })),
                      },
                    }, { switchTabAfter: 'plan' })}
                  >
                    Xác nhận &amp; Sinh Kế hoạch
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => void sendToAgent({ cardAction: { type: 'EXPLORE_AND_GENERATE_PLAN' } }, { switchTabAfter: 'plan' })}
                  >
                    Bỏ qua &amp; Lập kế hoạch luôn
                  </button>
                </div>
              </div>
            )}

            {m.cardType === 'PLAN_DIFF' && m.cardPayload && (
              <div className="agent-card">
                <div className="agent-card-head">
                  <strong style={{ fontSize: 12.5 }}>Đề xuất Kế hoạch Động</strong>
                  <span className="mono-badge">{m.cardPayload.diff?.totalCases || 0} Test Cases</span>
                </div>
                <div className="diff-pill-row">
                  {m.cardPayload.diff?.addedCount > 0 && <span className="diff-pill add">+{m.cardPayload.diff.addedCount} mới</span>}
                  {m.cardPayload.diff?.updatedCount > 0 && <span className="diff-pill upd">~{m.cardPayload.diff.updatedCount} cập nhật</span>}
                  {m.cardPayload.diff?.removedCount > 0 && <span className="diff-pill rem">-{m.cardPayload.diff.removedCount} bỏ</span>}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {(m.cardPayload.useCases || []).slice(0, 4).map(g => (
                    <div key={g.slug} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, gap: 8 }}>
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.useCase}</span>
                      <span className="mono-count">{g.testCases?.length || 0}</span>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => onSelectTab?.('plan')}
                >
                  Xem chi tiết ở tab Kế hoạch →
                </button>
              </div>
            )}

            {m.cardType === 'RUN_TRIAGE' && m.cardPayload && (
              <div className="agent-card">
                <div className="agent-card-head">
                  <strong style={{ fontSize: 12.5 }}>Tổng kết Phiên chạy &amp; Triage</strong>
                  {m.cardPayload.qualityScore != null && (
                    <span className="mono-badge">{m.cardPayload.qualityScore}/100 điểm</span>
                  )}
                </div>
                {(m.cardPayload.clusters || []).slice(0, 3).map(c => (
                  <div key={c.clusterId} style={{ fontSize: 11.5, borderTop: '1px solid var(--border-hairline)', paddingTop: 6 }}>
                    <span className="triage-pill">{c.triageLabel}</span>{' '}
                    <strong>{c.title}</strong>
                    {c.endpoint && (
                      <div style={{ fontSize: 11, color: 'var(--fg-secondary)', marginTop: 2, fontFamily: 'JetBrains Mono, monospace', wordBreak: 'break-all' }}>
                        {c.endpoint}
                      </div>
                    )}
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {m.cardPayload.failedCaseIds?.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => void sendToAgent({
                        message: 'Chạy lại các test case đang lỗi',
                        cardAction: { type: 'EXECUTE_TESTS', mode: 'FAILED_ONLY', caseIds: m.cardPayload.failedCaseIds },
                      })}
                    >
                      Chạy lại {m.cardPayload.failedCaseIds.length} case lỗi
                    </button>
                  )}
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => onSelectTab?.('runs')}>
                    Mở Test Runs
                  </button>
                  {m.cardPayload.masterFixPrompt && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onCopyText?.(m.cardPayload.masterFixPrompt, 'Đã sao chép Master Fix Prompt')}
                    >
                      <CopyIcon size={12} />
                      Fix Prompt
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}

        {pendingUserText && (
          <div className="agent-msg user">
            <div style={{ whiteSpace: 'pre-wrap' }}>{pendingUserText}</div>
          </div>
        )}

        {busy && (
          <div className="agent-msg assistant agent-running-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="agent-spinner" aria-hidden="true" />
              <span style={{ flex: 1, minWidth: 0 }}>{phaseHint}</span>
              <span className="mono-badge subtle" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ClockIcon size={11} /> {formatTimer(busySeconds)}
              </span>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => void interruptCurrentRun(null)}
                title="Ngắt lượt xử lý hiện tại"
              >
                <StopIcon size={11} /> Ngắt
              </button>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Gate 1A: Draft with URL ready to create & explore */}
      {project?.onboardingStatus === 'DRAFT' && hasUrl && pendingProposalCount === 0 && (
        <div className="sticky-confirm-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12.5 }}>Sẵn sàng tạo dự án {project.name}</strong>
            <span className="mono-badge subtle">DRAFT</span>
          </div>
          <small style={{ fontSize: 11.5, color: 'var(--fg-secondary)' }}>
            <code>{project.baseUrl}</code> · {project.authRoles?.length ? `${project.authRoles.length} tài khoản RBAC` : 'Chưa gắn tài khoản đăng nhập'}
          </small>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={() => onSelectTab?.('setup')}>
              Xem Thiết lập
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => {
                onSelectTab?.('exploration')
                void sendToAgent(
                  { message: 'Xác nhận tạo dự án & Khám phá ứng dụng', cardAction: { type: 'CONFIRM_SETUP_AND_EXPLORE' } },
                  { switchTabAfter: 'plan' },
                )
              }}
            >
              <SparklesIcon size={13} />
              Tạo Dự án &amp; Khám phá
            </button>
          </div>
        </div>
      )}

      {/* Gate 1B: Draft without URL yet (learning mode) */}
      {project?.onboardingStatus === 'DRAFT' && !hasUrl && pendingProposalCount === 0 && (
        <div className="sticky-confirm-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12 }}>Đang ở chế độ Bản nháp · Chưa có bài test nào chạy</strong>
            <button type="button" className="btn btn-sm" onClick={() => onSelectTab?.('docs')}>
              <BookOpenIcon size={12} /> Mở Tài liệu
            </button>
          </div>
          <small style={{ fontSize: 11.5, color: 'var(--fg-secondary)' }}>
            Hỏi đáp thoải mái hoặc dán URL ứng dụng (ví dụ <code>http://localhost:3000</code>) vào khung chat bên dưới khi sẵn sàng.
          </small>
        </div>
      )}

      {/* Gate 2: Plan Diff awaiting review */}
      {pendingProposalCount > 0 && (
        <div className="sticky-confirm-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12.5 }}>{pendingProposalCount} thay đổi trong Kế hoạch Kiểm thử</strong>
            <button type="button" className="btn btn-sm" onClick={() => onSelectTab?.('plan')}>
              Xem tab Kế hoạch
            </button>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void onRejectPlan?.('')}>
              Từ chối
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void onApplyPlan?.({ selectedCaseIds: null, runImmediately: false })}
            >
              Chỉ lưu
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => void onApplyPlan?.({
                selectedCaseIds: null,
                runImmediately: true,
                enableLoadProbe: false,
                loadProbeLevel: 'STANDARD',
              })}
            >
              <PlayIcon size={12} />
              Áp dụng &amp; Chạy ({pendingProposalCount})
            </button>
          </div>
        </div>
      )}

      {isRunning && activeRun && (() => {
        const cases = activeRun.cases || activeRun.caseItems || []
        const doneCount =
          activeRun.doneCount ??
          (Array.isArray(cases) && cases.length > 0
            ? cases.filter((c) => ['PASSED', 'FAILED', 'ERROR', 'SKIPPED'].includes(c.status)).length
            : (activeRun.passedCases || 0) + (activeRun.failedCases || 0))
        return (
          <div className="sticky-run-bar">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>
                Đang chạy {doneCount}/{activeRun.totalCases || '?'} tests
              </div>
              <div className="text-muted" style={{ fontSize: 11 }}>
                {statusLabels[activeRun.runStatus] || activeRun.runStatus || 'Đang xử lý'}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onSelectTab?.('runs')}
            >
              Xem trực tiếp
            </button>
          </div>
        )
      })()}

      <div className="agent-composer-wrap">
        {error && (
          <div className="alert-bar error" style={{ marginBottom: 4, padding: '6px 10px', fontSize: 12 }}>
            <span>{error}</span>
            <button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button>
          </div>
        )}

        {infoNotice && (
          <div className="alert-bar success" style={{ marginBottom: 4, padding: '6px 10px', fontSize: 12 }}>
            <span>{infoNotice}</span>
            <button type="button" className="btn btn-sm" onClick={() => setInfoNotice('')}>Đóng</button>
          </div>
        )}

        {queuedMessages.length > 0 && (
          <div className="agent-queue-tray" role="status" aria-label="Hàng đợi yêu cầu">
            {queuedMessages.map(item => (
              <div key={item.id} className="agent-queue-item">
                <span className="mono-badge subtle">Đang chờ</span>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.label}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void interruptCurrentRun(item)}
                  title="Ngắt lượt hiện tại và gửi ngay yêu cầu này"
                >
                  Ngắt &amp; gửi ngay
                </button>
                <button
                  type="button"
                  className="btn-icon"
                  aria-label="Xóa yêu cầu khỏi hàng đợi"
                  onClick={() => setQueuedMessages(prev => prev.filter(x => x.id !== item.id))}
                >
                  <XIcon size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="prompt-stats-bar" aria-label="Thống kê kết quả kiểm thử dự án" style={{ marginBottom: 4 }}>
          <span className="prompt-stat pass">{project?.caseStats?.passed || 0} pass</span>
          <span className="prompt-stat block">{project?.caseStats?.blocked || 0} block</span>
          <span className="prompt-stat fail">{project?.caseStats?.failed || 0} fail</span>
        </div>

        {showSlashMenu && slashMatches.length > 0 && (
          <div className="slash-popover" role="listbox" aria-label="Lệnh nhanh cho Agent">
            {slashMatches.map(item => {
              const disabled = item.needsUrl && !hasUrl
              return (
                <button
                  key={item.cmd}
                  type="button"
                  className="slash-item"
                  disabled={disabled}
                  onClick={() => {
                    setInput('')
                    void sendToAgent({ message: item.cmd })
                  }}
                >
                  <code>{item.cmd}</code>
                  <span>{disabled ? 'Cần có URL ứng dụng trước' : item.desc}</span>
                </button>
              )
            })}
          </div>
        )}

        {attachOpen && (
          <div className="attach-popover" role="dialog" aria-label="Đính kèm ngữ cảnh vào Project">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 12.5 }}>Đính kèm Ngữ cảnh &amp; Secret Card</strong>
              <button type="button" className="btn btn-sm" onClick={() => setAttachOpen(false)}>Đóng</button>
            </div>
            <div className="seg-tabs">
              <button type="button" className={attachMode === 'github' ? 'active' : ''} onClick={() => setAttachMode('github')}>
                <GitBranchIcon size={12} /> GitHub
              </button>
              <button type="button" className={attachMode === 'docs' ? 'active' : ''} onClick={() => setAttachMode('docs')}>
                <FileTextIcon size={12} /> Docs/PRD
              </button>
              <button type="button" className={attachMode === 'rbac' ? 'active' : ''} onClick={() => setAttachMode('rbac')}>
                <LockIcon size={12} /> RBAC
              </button>
              <button type="button" className={attachMode === 'url' ? 'active' : ''} onClick={() => setAttachMode('url')}>
                <GlobeIcon size={12} /> URL
              </button>
            </div>

            {attachMode === 'github' && (
              <ChatGitHubPicker
                token={token}
                accountsVersion={githubAccountsVersion}
                onOpenSettings={onOpenSettings}
                busy={busy || uploadingDoc}
                onBindRepo={async ({ connectionId, repoFullName, branch }) => {
                  setUploadingDoc(true)
                  setError('')
                  try {
                    const res = await api(`/projects/${project.id}/github/bind`, {
                      token,
                      method: 'POST',
                      body: { connectionId, repoFullName, branch },
                    })
                    const updated = await api(`/projects/${project.id}`, { token })
                    onProjectUpdated?.(updated)
                    setAttachOpen(false)
                    if (res?.connected) {
                      setInfoNotice(`Đã gắn & đồng bộ ${repoFullName} (${res?.codeSummary?.filesIndexed || 0} file).`)
                    } else {
                      setError(res?.syncError || 'Đồng bộ repository thất bại.')
                    }
                  } catch (err) {
                    setError(err.message)
                  } finally {
                    setUploadingDoc(false)
                  }
                }}
                onImportFiles={async ({ connectionId, repoFullName, branch, paths }) => {
                  setUploadingDoc(true)
                  setError('')
                  try {
                    const res = await api(`/projects/${project.id}/github/import-files`, {
                      token,
                      method: 'POST',
                      body: { connectionId, repoFullName, ref: branch, paths },
                    })
                    const updated = await api(`/projects/${project.id}`, { token })
                    onProjectUpdated?.(updated)
                    setAttachOpen(false)
                    setInfoNotice(`Đã lấy ${paths.length} file từ ${repoFullName} (${res?.charCount || 0} ký tự).`)
                  } catch (err) {
                    setError(err.message)
                  } finally {
                    setUploadingDoc(false)
                  }
                }}
              />
            )}

            {attachMode === 'docs' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label className="field-label">
                  Tải PRD (PDF / MD / OpenAPI · tối đa 10 MB)
                  <input type="file" accept=".pdf,.md,.txt,.json,.yaml,.yml" onChange={e => void handleDocFile(e)} disabled={uploadingDoc} />
                </label>
                {uploadingDoc && <small style={{ fontSize: 11.5, color: 'var(--fg-secondary)' }}>Đang trích xuất tài liệu…</small>}
                <label className="field-label">
                  Hoặc dán nội dung đặc tả
                  <textarea rows={4} placeholder="Dán PRD hoặc OpenAPI…" value={attDocs} onChange={e => setAttDocs(e.target.value)} />
                </label>
              </div>
            )}

            {attachMode === 'rbac' && (
              <div className="secret-card-box">
                <span style={{ fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <LockIcon size={12} /> Tài khoản RBAC
                </span>
                {attRoles.map((role, rIdx) => (
                  <div key={rIdx} style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: rIdx ? 6 : 0, borderTop: rIdx ? '1px solid var(--border-hairline)' : 0 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 6 }}>
                      <input placeholder="Vai trò" value={role.roleName} onChange={e => setAttRoles(prev => prev.map((x, i) => i === rIdx ? { ...x, roleName: e.target.value } : x))} />
                      <input placeholder="URL đăng nhập" value={role.loginUrl} onChange={e => setAttRoles(prev => prev.map((x, i) => i === rIdx ? { ...x, loginUrl: e.target.value } : x))} />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <input placeholder="Tài khoản" value={role.username} onChange={e => setAttRoles(prev => prev.map((x, i) => i === rIdx ? { ...x, username: e.target.value } : x))} />
                      <input type="password" placeholder="Mật khẩu" value={role.password} onChange={e => setAttRoles(prev => prev.map((x, i) => i === rIdx ? { ...x, password: e.target.value } : x))} />
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => setAttRoles(prev => [...prev, { roleName: 'user', loginUrl: project?.baseUrl || '', username: '', password: '' }])}
                >
                  + Thêm vai trò RBAC
                </button>
              </div>
            )}

            {attachMode === 'url' && (
              <label className="field-label">
                URL Website / Môi trường mới
                <input type="url" placeholder="https://staging.example.com" value={attUrl} onChange={e => setAttUrl(e.target.value)} />
              </label>
            )}

            {attachMode !== 'github' && (
              <button type="button" className="btn btn-primary btn-sm" onClick={submitAttachments} disabled={busy}>
                Đính kèm &amp; Yêu cầu Agent phân tích
              </button>
            )}
          </div>
        )}

        <div className="preset-row">
          {quickCommands.map(cmd => (
            <button key={cmd} type="button" className="preset-chip" disabled={busy} onClick={() => void sendToAgent({ message: cmd })}>
              {cmd}
            </button>
          ))}
        </div>

        <form
          style={{ display: 'flex', gap: 6, alignItems: 'center' }}
          onSubmit={e => {
            e.preventDefault()
            if (!input.trim()) return
            void sendToAgent({ message: input })
          }}
        >
          <button
            type="button"
            className="btn-icon"
            onClick={() => setAttachOpen(o => !o)}
            title="Đính kèm URL, GitHub Repo + PAT, Tài liệu PRD hoặc Tài khoản RBAC"
            aria-label="Đính kèm ngữ cảnh"
          >
            <PlusIcon size={15} />
          </button>
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder={busy ? 'Thêm yêu cầu vào hàng đợi…' : 'Nhắn Agent hoặc gõ / …'}
            aria-label="Tin nhắn cho Project Testing Agent"
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={!input.trim()}
            title={busy ? 'Xếp hàng chờ gửi sau lượt hiện tại' : 'Gửi tin nhắn cho Agent'}
            aria-label={busy ? 'Xếp hàng yêu cầu' : 'Gửi tin nhắn cho Agent'}
          >
            {busy ? <ClockIcon size={13} /> : <SendIcon size={14} />}
          </button>
        </form>
      </div>
    </aside>
  )
}
