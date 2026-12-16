import { useMemo, useState } from 'react'
import { AlertTriangleIcon, CheckCircleIcon, CopyIcon, ShieldAlertIcon, XCircleIcon } from './Icons'

const DOMAIN_LABELS = {
  ALL: 'Tất cả',
  HTTP_CONTRACT: 'HTTP 4xx/5xx',
  SECURITY: 'Bảo mật',
  SPA_RUNTIME: 'Runtime & UI',
  FORM_BOUNDARY: 'Biểu mẫu',
  LAYOUT_A11Y: 'Giao diện & A11y',
  PERFORMANCE: 'Hiệu năng',
}

const SEVERITY_LABELS = {
  CRITICAL: 'Nghiêm trọng',
  HIGH: 'Cao',
  MEDIUM: 'Trung bình',
  LOW: 'Thấp',
}

export default function FindingEvidencePanel({ findings = [], onCopyFixPrompt, selectedCaseId = null }) {
  const [domainFilter, setDomainFilter] = useState('ALL')
  const [onlySelectedCase, setOnlySelectedCase] = useState(false)
  const [expandedId, setExpandedId] = useState(null)

  const filtered = useMemo(() => {
    return findings.filter(f => {
      if (domainFilter !== 'ALL' && f.domain !== domainFilter) return false
      if (onlySelectedCase && selectedCaseId && f.caseId !== selectedCaseId) return false
      return true
    })
  }, [findings, domainFilter, onlySelectedCase, selectedCaseId])

  const counts = useMemo(() => {
    const c = { ALL: findings.length }
    for (const f of findings) {
      c[f.domain] = (c[f.domain] || 0) + 1
    }
    return c
  }, [findings])

  return (
    <div className="evidence-panel">
      <div className="evidence-filter-strip">
        <div className="chip-row" role="tablist" aria-label="Lọc theo nhóm lỗi">
          {Object.entries(DOMAIN_LABELS).map(([key, label]) => {
            if (key !== 'ALL' && !counts[key]) return null
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={domainFilter === key}
                className={`filter-chip ${domainFilter === key ? 'active' : ''}`}
                onClick={() => setDomainFilter(key)}
              >
                {label} <span className="mono-count">{counts[key] || 0}</span>
              </button>
            )
          })}
        </div>
        {selectedCaseId && (
          <label className="check-inline" style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>
            <input
              type="checkbox"
              checked={onlySelectedCase}
              onChange={e => setOnlySelectedCase(e.target.checked)}
            />
            <span>Chỉ case {selectedCaseId}</span>
          </label>
        )}
      </div>

      {!filtered.length ? (
        <div className="empty-box">
          <CheckCircleIcon size={20} />
          <strong>Chưa ghi nhận lỗi hay lỗ hổng nào trong phạm vi này</strong>
          <p>Agent tự động kiểm tra HTTP 400–5xx, Soft-Error 200, JS Runtime, Dead Click và Bảo mật OWASP.</p>
        </div>
      ) : (
        <div className="finding-cards">
          {filtered.map(f => {
            const isOpen = expandedId === f.findingId || filtered.length <= 2
            const sevClass = String(f.severity || 'LOW').toLowerCase()
            return (
              <article key={f.findingId} className={`evidence-card sev-${sevClass}`}>
                <button
                  type="button"
                  className="evidence-card-head"
                  onClick={() => setExpandedId(isOpen && filtered.length > 2 ? null : f.findingId)}
                >
                  <div className="evidence-head-top">
                    <span className={`sev-badge sev-${sevClass}`}>
                      {f.severity === 'CRITICAL' || f.severity === 'HIGH' ? <XCircleIcon size={12} /> : <AlertTriangleIcon size={12} />}
                      {SEVERITY_LABELS[f.severity] || f.severity}
                    </span>
                    <span className="mono-id">{f.findingId}</span>
                    {f.httpStatus ? <span className="mono-badge">HTTP {f.httpStatus}</span> : null}
                    <span className="mono-badge subtle">{DOMAIN_LABELS[f.domain] || f.domain}</span>
                  </div>
                  <h4>{f.title}</h4>
                  <code className="endpoint-line">{f.endpointOrSelector}</code>
                </button>

                {isOpen && (
                  <div className="evidence-card-body">
                    {f.reproductionSteps?.length > 0 && (
                      <div className="evidence-block">
                        <span className="block-label">Các bước tái hiện thực tế</span>
                        <ol className="repro-list">
                          {f.reproductionSteps.map((step, i) => (
                            <li key={i}>{String(step || '').replace(/^\s*\d+\.\s*/, '')}</li>
                          ))}
                        </ol>
                      </div>
                    )}

                    <div className="evidence-block">
                      <span className="block-label">Bằng chứng kỹ thuật gốc</span>
                      <pre className="mono-pre">{f.hardEvidence}</pre>
                    </div>

                    <div className="evidence-block">
                      <span className="block-label">Tác động &amp; Hướng khắc phục cụ thể</span>
                      <p className="evidence-copy">{f.impact}</p>
                      <p className="evidence-fix"><ShieldAlertIcon size={14} /> {f.concreteFix}</p>
                    </div>

                    {f.agentFixPrompt && (
                      <div className="evidence-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => onCopyFixPrompt?.(f.agentFixPrompt, f.findingId)}
                        >
                          <CopyIcon size={14} />
                          Sao chép Fix Prompt
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
