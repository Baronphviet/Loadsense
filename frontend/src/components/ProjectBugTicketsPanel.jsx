import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, date, resolveMediaUrl } from '../api'
import { BugIcon, CopyIcon, PlayIcon, RefreshIcon, TrashIcon, XIcon } from './Icons'

const STATUS_LABELS = {
  ALL: 'Tất cả',
  OPEN: 'Mở (OPEN)',
  IN_PROGRESS: 'Đang xử lý',
  RESOLVED: 'Đã sửa',
  IGNORED: 'Bỏ qua',
}

const SEVERITY_LABELS = {
  ALL: 'Mọi mức độ',
  CRITICAL: 'Critical',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
}

function buildMarkdownReport(t) {
  const steps = (t.stepsToReproduce || []).map((s, i) => `${i + 1}. ${s}`).join('\n') || '—'
  return [
    `## ${t.ticketCode}: ${t.title}`,
    `- **Mức độ:** ${t.severity} | **Trạng thái:** ${t.status}`,
    `- **Test Case:** \`${t.caseId}\` ${t.caseName ? `(${t.caseName})` : ''}`,
    `- **Môi trường:** ${t.environmentName || 'default'} | **URL:** ${t.targetUrl || '—'}`,
    '',
    '### Nguyên nhân gốc (Root Cause)',
    t.rootCause || '—',
    '',
    '### Hướng khắc phục (Proposed Fix)',
    t.proposedFix || '—',
    '',
    '### Các bước tái hiện',
    steps,
    '',
    `- **Kỳ vọng:** ${t.expectedResult || '—'}`,
    `- **Thực tế:** ${t.actualResult || '—'}`,
  ].join('\n')
}

export default function ProjectBugTicketsPanel({
  project,
  token,
  onOpenRunCase,
  onCopyText,
  onTicketsCountChange,
}) {
  const [tickets, setTickets] = useState([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [error, setError] = useState('')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [severityFilter, setSeverityFilter] = useState('ALL')
  const [query, setQuery] = useState('')
  const [expandedId, setExpandedId] = useState(null)
  const [zoomSrc, setZoomSrc] = useState('')

  const loadTickets = useCallback(async () => {
    if (!project?.id || !token) return
    setLoading(true)
    setError('')
    try {
      const data = await api(`/projects/${project.id}/bugs`, { token })
      const list = Array.isArray(data) ? data : []
      setTickets(list)
      onTicketsCountChange?.(list.length)
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [project?.id, token, onTicketsCountChange])

  useEffect(() => {
    void loadTickets()
  }, [loadTickets])

  const counts = useMemo(() => {
    const c = { total: tickets.length, OPEN: 0, IN_PROGRESS: 0, RESOLVED: 0, IGNORED: 0 }
    for (const t of tickets) {
      if (c[t.status] != null) c[t.status] += 1
    }
    return c
  }, [tickets])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return tickets.filter(t => {
      if (statusFilter !== 'ALL' && t.status !== statusFilter) return false
      if (severityFilter !== 'ALL' && t.severity !== severityFilter) return false
      if (q && !`${t.ticketCode} ${t.title} ${t.caseId} ${t.caseName || ''} ${t.targetUrl || ''}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [tickets, statusFilter, severityFilter, query])

  async function updateTicketStatus(ticketId, nextStatus) {
    setBusyId(ticketId)
    setError('')
    try {
      const updated = await api(`/projects/${project.id}/bugs/${ticketId}`, {
        token,
        method: 'PATCH',
        body: { status: nextStatus },
      })
      setTickets(prev => prev.map(t => (t.id === ticketId ? updated : t)))
    } catch (e) {
      setError(e.message)
    } finally {
      setBusyId(null)
    }
  }

  async function deleteTicket(ticketId) {
    setBusyId(ticketId)
    setError('')
    try {
      await api(`/projects/${project.id}/bugs/${ticketId}`, { token, method: 'DELETE' })
      setTickets(prev => {
        const next = prev.filter(t => t.id !== ticketId)
        onTicketsCountChange?.(next.length)
        return next
      })
    } catch (e) {
      setError(e.message)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="tab-panel-stack">
      <div className="kpi-strip">
        <div className="kpi-tile">
          <span>Tổng Bug Tickets</span>
          <strong>{counts.total}</strong>
          <small>Lưu thủ công theo Dự án</small>
        </div>
        <div className="kpi-tile">
          <span>Mở (OPEN)</span>
          <strong>{counts.OPEN}</strong>
          <small>Cần xử lý</small>
        </div>
        <div className="kpi-tile">
          <span>Đang xử lý</span>
          <strong>{counts.IN_PROGRESS}</strong>
          <small>In Progress</small>
        </div>
        <div className="kpi-tile">
          <span>Đã khắc phục</span>
          <strong>{counts.RESOLVED}</strong>
          <small>Resolved · {counts.IGNORED} bỏ qua</small>
        </div>
      </div>

      <section className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="card-head" style={{ marginBottom: 0 }}>
          <div>
            <h3>Kho Bug Tickets · {project?.name}</h3>
            <p>Chỉ lưu các lỗi bạn chủ động bấm nút <strong>Ticket Bug</strong> khi kiểm tra từng Test Case bị Bị chặn hoặc Thất bại.</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void loadTickets()} disabled={loading}>
            <RefreshIcon size={13} /> {loading ? 'Đang tải…' : 'Làm mới'}
          </button>
        </div>

        {error && <div className="alert-bar error" role="alert"><span>{error}</span></div>}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Tìm theo mã BUG, tiêu đề, case ID hoặc URL…"
            style={{ maxWidth: 300 }}
          />
          <div className="seg-tabs">
            {['ALL', 'OPEN', 'IN_PROGRESS', 'RESOLVED', 'IGNORED'].map(k => (
              <button key={k} type="button" className={statusFilter === k ? 'active' : ''} onClick={() => setStatusFilter(k)}>
                {STATUS_LABELS[k]}
              </button>
            ))}
          </div>
          <select
            aria-label="Lọc theo mức độ nghiêm trọng"
            value={severityFilter}
            onChange={e => setSeverityFilter(e.target.value)}
            style={{ maxWidth: 160 }}
          >
            {['ALL', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map(k => (
              <option key={k} value={k}>{SEVERITY_LABELS[k]}</option>
            ))}
          </select>
        </div>

        {filtered.length === 0 ? (
          <div className="empty-box" style={{ padding: '44px 20px' }}>
            <BugIcon size={26} />
            <strong>{tickets.length === 0 ? 'Chưa có Bug Ticket nào trong Dự án này' : 'Không có Bug Ticket khớp bộ lọc'}</strong>
            <p>Vào tab <strong>Test Runs</strong>, mở một Test Case bị <strong>Bị chặn</strong> hoặc <strong>Thất bại</strong>, rồi bấm <strong>Find the Cause</strong> / <strong>Find a Fix</strong> / <strong>Ticket Bug</strong> để lưu tại đây.</p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {filtered.map(t => {
              const isOpen = expandedId === t.id || filtered.length === 1
              return (
                <article key={t.id} className="bug-ticket-card">
                  <div className="bug-ticket-head">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                        <span className="mono-id">{t.ticketCode}</span>
                        <span className={`severity-pill ${String(t.severity || 'HIGH').toLowerCase()}`}>{t.severity}</span>
                        <span className="mono-badge subtle">{t.caseId}</span>
                        {t.environmentName && <span className="mono-badge subtle">{t.environmentName}</span>}
                        <small style={{ color: 'var(--fg-tertiary)', fontSize: 11 }}>{date(t.updatedAt || t.createdAt)}</small>
                      </div>
                      <button
                        type="button"
                        className="bug-title-btn"
                        onClick={() => setExpandedId(prev => (prev === t.id ? null : t.id))}
                      >
                        {t.title}
                      </button>
                      {t.targetUrl && (
                        <div style={{ fontSize: 11.5, color: 'var(--fg-tertiary)', fontFamily: 'var(--font-mono)', wordBreak: 'break-all', marginTop: 2 }}>
                          {t.targetUrl}
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
                      <select
                        aria-label={`Trạng thái ${t.ticketCode}`}
                        value={t.status}
                        disabled={busyId === t.id}
                        onChange={e => void updateTicketStatus(t.id, e.target.value)}
                        style={{ minWidth: 132 }}
                      >
                        <option value="OPEN">OPEN · Mở</option>
                        <option value="IN_PROGRESS">IN_PROGRESS</option>
                        <option value="RESOLVED">RESOLVED · Đã sửa</option>
                        <option value="IGNORED">IGNORED · Bỏ qua</option>
                      </select>
                      <button type="button" className="btn btn-sm" onClick={() => setExpandedId(prev => (prev === t.id ? null : t.id))}>
                        {isOpen ? 'Thu gọn' : 'Chi tiết'}
                      </button>
                      <button
                        type="button"
                        className="btn-icon btn-danger"
                        title={`Xóa ${t.ticketCode}`}
                        aria-label={`Xóa ${t.ticketCode}`}
                        disabled={busyId === t.id}
                        onClick={() => void deleteTicket(t.id)}
                      >
                        <TrashIcon size={14} />
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="bug-ticket-body">
                      <div className="bug-detail-grid">
                        <div className="investigate-result-box">
                          <strong>Nguyên nhân gốc (Find the Cause)</strong>
                          <p style={{ whiteSpace: 'pre-wrap' }}>{t.rootCause || 'Chưa cập nhật'}</p>
                        </div>
                        <div className="investigate-result-box">
                          <strong>Hướng khắc phục (Find a Fix)</strong>
                          <p style={{ whiteSpace: 'pre-wrap' }}>{t.proposedFix || 'Chưa cập nhật'}</p>
                        </div>
                      </div>

                      {(t.expectedResult || t.actualResult) && (
                        <div className="bug-detail-grid">
                          <div className="investigate-result-box">
                            <strong>Kết quả kỳ vọng</strong>
                            <p>{t.expectedResult || '—'}</p>
                          </div>
                          <div className="investigate-result-box">
                            <strong>Kết quả thực tế</strong>
                            <p>{t.actualResult || '—'}</p>
                          </div>
                        </div>
                      )}

                      {t.stepsToReproduce?.length > 0 && (
                        <div className="investigate-result-box">
                          <strong>Các bước tái hiện ({t.stepsToReproduce.length})</strong>
                          <ol style={{ margin: '6px 0 0 18px', fontSize: 12.5, lineHeight: 1.55 }}>
                            {t.stepsToReproduce.map((st, idx) => <li key={idx}>{st}</li>)}
                          </ol>
                        </div>
                      )}

                      {t.evidenceFrames?.length > 0 && (
                        <div className="investigate-result-box">
                          <strong>Ảnh bằng chứng ({t.evidenceFrames.length})</strong>
                          <div className="evidence-thumb-strip">
                            {t.evidenceFrames.map((src, idx) => {
                              const resolved = resolveMediaUrl(src, token)
                              return (
                                <button
                                  key={idx}
                                  type="button"
                                  className="evidence-thumb-btn"
                                  onClick={() => setZoomSrc(resolved)}
                                  title="Bấm để phóng to ảnh bằng chứng"
                                >
                                  <img src={resolved} alt={`Bằng chứng ${t.ticketCode} #${idx + 1}`} />
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
                        {t.fixPrompt && (
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => onCopyText?.(t.fixPrompt, `Đã sao chép Fix Prompt của ${t.ticketCode}`)}>
                            <CopyIcon size={12} /> Sao chép Fix Prompt
                          </button>
                        )}
                        <button type="button" className="btn btn-sm" onClick={() => onCopyText?.(buildMarkdownReport(t), `Đã sao chép Markdown của ${t.ticketCode}`)}>
                          <CopyIcon size={12} /> Sao chép Markdown
                        </button>
                        {t.suiteId && onOpenRunCase && (
                          <button type="button" className="btn btn-sm" onClick={() => onOpenRunCase(t.suiteId, t.caseId)}>
                            <PlayIcon size={12} /> Xem Test Case
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {zoomSrc && (
        <div className="modal-backdrop" onClick={() => setZoomSrc('')}>
          <div className="modal-card modal-wide" role="dialog" aria-modal="true" aria-label="Ảnh bằng chứng phóng to" onClick={e => e.stopPropagation()} style={{ maxWidth: 960 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 13.5 }}>Ảnh bằng chứng</strong>
              <button type="button" className="btn btn-sm" onClick={() => setZoomSrc('')}>
                <XIcon size={13} /> Đóng
              </button>
            </div>
            <img src={zoomSrc} alt="Ảnh bằng chứng phóng to" style={{ width: '100%', maxHeight: '72vh', objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border-hairline)' }} />
          </div>
        </div>
      )}
    </div>
  )
}
