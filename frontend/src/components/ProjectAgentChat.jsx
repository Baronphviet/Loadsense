import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import {
  CopyIcon,
  FileTextIcon,
  GaugeIcon,
  GitBranchIcon,
  GlobeIcon,
  LockIcon,
  PlayIcon,
  PlusIcon,
  SendIcon,
  SparklesIcon,
} from './Icons'

const SLASH_COMMANDS = [
  { cmd: '/setup', desc: 'Xem & xác nhận Thiết lập Project' },
  { cmd: '/explore', desc: 'Quét ứng dụng & Hỏi làm rõ (Exploration)' },
  { cmd: '/plan', desc: 'Khám phá & Đề xuất Kế hoạch Test Case động' },
  { cmd: '/run', desc: 'Chạy các Test Cases hiện có' },
  { cmd: '/failures', desc: 'Phân loại lỗi & Tạo Master Fix Prompt' },
  { cmd: '/new', desc: 'Mở Phiên Agent mới (giữ nguyên Test Cases)' },
]

const PHASE_HINTS = [
  'Agent đang xử lý yêu cầu và kiểm tra ngữ cảnh Project…',
  'Đang truy cập ứng dụng bằng trình duyệt Chromium & thu thập DOM…',
  'Đang phân tích luồng nghiệp vụ, biểu mẫu & chuẩn hóa đặc tả…',
  'Đang hoàn tất đề xuất & tổng hợp thẻ tương tác…',
]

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

export default function ProjectAgentChat({
  project,
  token,
  latestRun = null,
  onProjectUpdated,
  onRunStarted,
  onSelectTab,
  onApplyPlan,
  onRejectPlan,
  onNewSession,
  onCopyText,
}) {
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [busySeconds, setBusySeconds] = useState(0)
  const [pendingUserText, setPendingUserText] = useState('')
  const [error, setError] = useState('')
  const [attachOpen, setAttachOpen] = useState(false)
  const [attachMode, setAttachMode] = useState('github') // 'github' | 'docs' | 'rbac' | 'url'

  // Temporary attachment drafts (cleared after send so secrets never linger)
  const [attUrl, setAttUrl] = useState('')
  const [attGithubUrl, setAttGithubUrl] = useState('')
  const [attGithubBranch, setAttGithubBranch] = useState('')
  const [attGithubPat, setAttGithubPat] = useState('')
  const [attDocs, setAttDocs] = useState('')
  const [attRoles, setAttRoles] = useState([{ roleName: 'admin', loginUrl: '', username: '', password: '' }])

  // Interactive card state
  const [clarifyAnswers, setClarifyAnswers] = useState({})
  const [cardEnableProbe, setCardEnableProbe] = useState(false)
  const [cardProbeLevel, setCardProbeLevel] = useState('STANDARD')

  const bottomRef = useRef(null)
  const messages = project?.messages || []
  const proposedGroups = project?.proposedPlan || []
  const pendingProposalCount = proposedGroups.reduce((sum, g) => sum + (g.testCases?.length || 0), 0)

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
    { switchTabAfter = null } = {},
  ) {
    if (!project?.id || busy) return
    const trimmed = String(message || '').trim()
    if (trimmed === '/new') {
      setInput('')
      await onNewSession?.()
      return
    }

    setBusy(true)
    setError('')
    setPendingUserText(trimmed || (cardAction?.type ? `Thao tác: ${cardAction.type}` : ''))
    try {
      const res = await api(`/projects/${project.id}/agent/chat`, {
        token,
        method: 'POST',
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
      } else if (res.assistantMessage?.cardType === 'RUN_TRIAGE') {
        onSelectTab?.('insights')
      }
      setInput('')
      setAttachOpen(false)
      setAttGithubPat('')
      setAttRoles([{ roleName: 'admin', loginUrl: project?.baseUrl || '', username: '', password: '' }])
    } catch (e) {
      setError(e.message)
    } finally {
      setPendingUserText('')
      setBusy(false)
    }
  }

  function submitAttachments() {
    const payload = {}
    if (attachMode === 'url' && attUrl.trim()) payload.targetUrl = attUrl.trim()
    if (attachMode === 'github' && attGithubUrl.trim()) {
      payload.githubRepoUrl = attGithubUrl.trim()
      if (attGithubBranch.trim()) payload.githubBranch = attGithubBranch.trim()
      if (attGithubPat.trim()) payload.githubToken = attGithubPat.trim()
    }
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

  function handleDocFile(e) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => setAttDocs(String(reader.result || '').slice(0, 22000))
    reader.readAsText(file)
  }

  const showSlashMenu = input.startsWith('/') && !input.includes(' ')
  const slashMatches = SLASH_COMMANDS.filter(s => s.cmd.startsWith(input.toLowerCase()))
  const phaseHint = PHASE_HINTS[Math.min(PHASE_HINTS.length - 1, Math.floor(busySeconds / 6))]

  const quickCommands =
    project?.onboardingStatus === 'DRAFT'
      ? ['/explore', '/plan']
      : pendingProposalCount > 0
        ? ['Thêm 2 case kiểm tra bảo mật / phân quyền', '/plan']
        : latestRun
          ? ['/failures', '/run', 'Thêm 1 case kiểm tra dữ liệu biên']
          : ['/run', '/plan']

  return (
    <aside className="agent-chat-rail" aria-label="AI Testing Agent của Project">
      <header className="agent-chat-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <SparklesIcon size={15} />
          <div style={{ minWidth: 0 }}>
            <strong style={{ fontSize: 13, display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              Project Testing Agent
            </strong>
            <small style={{ fontSize: 11, color: 'var(--fg-tertiary)', display: 'block' }}>
              Khám phá · Kế hoạch Động · Thực thi · Triage
            </small>
          </div>
        </div>
        <span className="mono-badge">{project?.onboardingStatus || 'DRAFT'}</span>
      </header>

      <div className="agent-chat-body">
        {messages.map((m, idx) => (
          <div key={m.id || idx} className={`agent-msg ${m.role}`}>
            <div style={{ whiteSpace: 'pre-wrap' }}>
              {String(m.content || '').split('\n').map((line, lIdx) => (
                <div key={lIdx} style={{ minHeight: line.trim() ? 'auto' : 5 }}>{renderInline(line)}</div>
              ))}
            </div>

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
                  Xem chi tiết &amp; Chỉnh sửa ở tab Đề xuất Kế hoạch →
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
                    Mở Báo cáo AI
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
          <div className="agent-msg assistant">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="pulse-dot" />
              <span style={{ flex: 1 }}>{phaseHint}</span>
              <span className="mono-badge subtle">{busySeconds}s</span>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* TestSprite-Style Sticky Confirmation Card Above Composer */}
      {project?.onboardingStatus === 'DRAFT' && pendingProposalCount === 0 && (
        <div className="sticky-confirm-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12.5 }}>Sẵn sàng khám phá &amp; lập kế hoạch</strong>
            <span className="mono-badge subtle">DRAFT</span>
          </div>
          <small style={{ fontSize: 11.5, color: 'var(--fg-secondary)' }}>
            Kiểm tra URL/RBAC/PRD ở tab <strong>Thiết lập &amp; Nguồn</strong> hoặc xác nhận để Agent chạy khám phá ngay.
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
                  { message: 'Xác nhận & Khám phá ngay', cardAction: { type: 'CONFIRM_SETUP_AND_EXPLORE' } },
                  { switchTabAfter: 'plan' },
                )
              }}
            >
              <SparklesIcon size={13} />
              Xác nhận &amp; Khám phá ngay
            </button>
          </div>
        </div>
      )}

      {pendingProposalCount > 0 && (
        <div className="sticky-confirm-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12.5 }}>{pendingProposalCount} thay đổi trong Đề xuất Kế hoạch</strong>
            <button type="button" className="btn btn-sm" onClick={() => onSelectTab?.('plan')}>
              Xem tab Plan
            </button>
          </div>
          <label className="check-inline" style={{ fontSize: 11.5 }}>
            <input type="checkbox" checked={cardEnableProbe} onChange={e => setCardEnableProbe(e.target.checked)} />
            <GaugeIcon size={12} />
            <span>Kèm Đo thông lượng &amp; Dò điểm nghẽn</span>
          </label>
          {cardEnableProbe && (
            <div className="level-pills">
              {[['QUICK', 'Nhanh'], ['STANDARD', 'Tiêu chuẩn'], ['DEEP', 'Chuyên sâu']].map(([v, lbl]) => (
                <button key={v} type="button" className={cardProbeLevel === v ? 'active' : ''} onClick={() => setCardProbeLevel(v)}>
                  {lbl}
                </button>
              ))}
            </div>
          )}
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
                enableLoadProbe: cardEnableProbe,
                loadProbeLevel: cardProbeLevel,
              })}
            >
              <PlayIcon size={12} />
              Áp dụng &amp; Chạy ({pendingProposalCount})
            </button>
          </div>
        </div>
      )}

      <div className="agent-composer-wrap">
        {error && (
          <div className="alert-bar error" style={{ marginBottom: 4, padding: '6px 10px', fontSize: 12 }}>
            <span>{error}</span>
            <button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button>
          </div>
        )}

        {showSlashMenu && slashMatches.length > 0 && (
          <div className="slash-popover" role="listbox" aria-label="Lệnh nhanh cho Agent">
            {slashMatches.map(item => (
              <button
                key={item.cmd}
                type="button"
                className="slash-item"
                onClick={() => {
                  setInput('')
                  void sendToAgent({ message: item.cmd })
                }}
              >
                <code>{item.cmd}</code>
                <span>{item.desc}</span>
              </button>
            ))}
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label className="field-label">
                  GitHub Repository URL
                  <input type="url" placeholder="https://github.com/org/repo" value={attGithubUrl} onChange={e => setAttGithubUrl(e.target.value)} />
                </label>
                <label className="field-label">
                  Branch (tùy chọn)
                  <input type="text" placeholder="main" value={attGithubBranch} onChange={e => setAttGithubBranch(e.target.value)} />
                </label>
                <div className="secret-card-box">
                  <span style={{ fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <LockIcon size={12} /> Secret Card · GitHub PAT (chỉ cần cho repo Private)
                  </span>
                  <input
                    type="password"
                    placeholder="ghp_... (mã hóa AES-256-GCM, bỏ trống nếu public)"
                    value={attGithubPat}
                    onChange={e => setAttGithubPat(e.target.value)}
                  />
                </div>
              </div>
            )}

            {attachMode === 'docs' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label className="field-label">
                  Tải file PRD / OpenAPI (.md, .txt, .json, .yaml)
                  <input type="file" accept=".md,.txt,.json,.yaml,.yml" onChange={handleDocFile} />
                </label>
                <label className="field-label">
                  Hoặc dán nội dung đặc tả nghiệp vụ / API
                  <textarea rows={5} placeholder="Mô tả các tính năng, quy tắc nghiệp vụ, tài liệu API…" value={attDocs} onChange={e => setAttDocs(e.target.value)} />
                </label>
              </div>
            )}

            {attachMode === 'rbac' && (
              <div className="secret-card-box">
                <span style={{ fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <LockIcon size={12} /> Secret Card · Tài khoản Phân quyền RBAC
                </span>
                {attRoles.map((role, rIdx) => (
                  <div key={rIdx} style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: rIdx ? 6 : 0, borderTop: rIdx ? '1px solid var(--border-hairline)' : 0 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 6 }}>
                      <input placeholder="Vai trò (admin / user)" value={role.roleName} onChange={e => setAttRoles(prev => prev.map((x, i) => i === rIdx ? { ...x, roleName: e.target.value } : x))} />
                      <input placeholder="Login URL (http://.../login)" value={role.loginUrl} onChange={e => setAttRoles(prev => prev.map((x, i) => i === rIdx ? { ...x, loginUrl: e.target.value } : x))} />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <input placeholder="Username / Email test" value={role.username} onChange={e => setAttRoles(prev => prev.map((x, i) => i === rIdx ? { ...x, username: e.target.value } : x))} />
                      <input type="password" placeholder="Mật khẩu (che kín)" value={role.password} onChange={e => setAttRoles(prev => prev.map((x, i) => i === rIdx ? { ...x, password: e.target.value } : x))} />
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

            <button type="button" className="btn btn-primary btn-sm" onClick={submitAttachments} disabled={busy}>
              Đính kèm &amp; Yêu cầu Agent phân tích
            </button>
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
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder="Nhắn với Agent hoặc gõ / để chọn lệnh (/plan, /run, /failures)…"
            aria-label="Tin nhắn cho Project Testing Agent"
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !input.trim()} aria-label="Gửi tin nhắn cho Agent">
            <SendIcon size={14} />
          </button>
        </form>
      </div>
    </aside>
  )
}
