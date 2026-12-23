import { number } from '../api'
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CopyIcon,
  DownloadIcon,
  ShieldAlertIcon,
  SparklesIcon,
  XCircleIcon,
} from './Icons'

const READINESS_LABELS = {
  READY: 'Sẵn sàng phát hành',
  NEEDS_FIX: 'Cần xử lý lỗi trước',
  INCOMPLETE: 'Chưa đủ kết luận',
  BLOCKED: 'Không đạt ngưỡng phát hành',
}

const TRIAGE_LABELS = {
  APP_BUG: 'Lỗi Ứng dụng (App Bug)',
  SECURITY_RISK: 'Rủi ro Bảo mật',
  RBAC_GAP: 'Lỗ hổng Phân quyền RBAC',
  PERF_BOTTLENECK: 'Điểm nghẽn Hiệu năng',
  TEST_ADJUSTMENT: 'Cần chỉnh Kịch bản Test',
  AUTH_OR_ENV_BLOCKED: 'Bị chặn Quyền / Môi trường',
}

const COVERAGE_LABELS = {
  COVERED_PASS: 'Đạt 100%',
  PARTIAL_GAP: 'Đạt một phần',
  FAILED: 'Thất bại',
}

function buildPrintableHtml(suite, report) {
  const esc = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  const clustersHtml = (report.issueClusters || []).map(c => `
    <div class="card">
      <div><strong>[${esc(c.severity)}] ${esc(c.title)}</strong> — <span>${esc(TRIAGE_LABELS[c.triageLabel] || c.triageLabel)}</span></div>
      <div class="mono">${esc(c.endpoint)} · Ảnh hưởng: ${esc((c.affectedCaseIds || []).join(', '))}</div>
      <p><b>Nguyên nhân gốc:</b> ${esc(c.rootCause)}</p>
      <p><b>Hướng khắc phục:</b> ${esc(c.concreteFix)}</p>
    </div>
  `).join('')

  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>LoadSense AI Report - ${esc(suite?.name || '')}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #141417; margin: 32px; line-height: 1.55; }
    h1, h2 { margin-bottom: 6px; }
    .meta { color: #52525b; font-size: 13px; margin-bottom: 20px; }
    .kpi { display: flex; gap: 16px; margin-bottom: 20px; }
    .box { border: 1px solid #d4d4d8; border-radius: 6px; padding: 12px 16px; flex: 1; }
    .card { border: 1px solid #e4e4e7; border-radius: 6px; padding: 12px; margin-bottom: 10px; }
    .mono { font-family: monospace; font-size: 12px; color: #52525b; margin: 4px 0; }
    pre { background: #f4f4f5; padding: 12px; border-radius: 6px; white-space: pre-wrap; font-size: 12px; }
    @media print { body { margin: 12mm; } }
  </style>
</head>
<body>
  <h1>Báo cáo Kiểm thử AI LoadSense</h1>
  <div class="meta">Mục tiêu: ${esc(suite?.targetUrl)} · Tạo lúc: ${esc(new Date().toLocaleString('vi-VN'))}</div>
  <div class="kpi">
    <div class="box"><div>Điểm Chất lượng</div><strong>${report.qualityScore ?? 0}/100</strong></div>
    <div class="box"><div>Tỷ lệ Đạt</div><strong>${report.passRate ?? 0}% (${report.passedCases}/${report.totalCases})</strong></div>
    <div class="box"><div>Mức Sẵn sàng</div><strong>${esc(READINESS_LABELS[report.releaseReadiness] || report.releaseReadiness)}</strong></div>
  </div>
  <h2>Tóm tắt Điều hành</h2>
  <p>${esc(report.executiveSummary)}</p>
  <h2>Cụm Nguyên nhân gốc (${(report.issueClusters || []).length})</h2>
  ${clustersHtml || '<p>Không phát hiện cụm lỗi nào.</p>'}
  <h2>Master Fix Prompt cho AI Coding Agent</h2>
  <pre>${esc(report.masterFixPrompt)}</pre>
</body>
</html>`
}

export default function AiRunReportPanel({ suite, onCopyText }) {
  const report = suite?.aiReport
  if (!report) {
    return (
      <div className="empty-box" style={{ padding: '40px 20px' }}>
        <SparklesIcon size={24} />
        <strong>Báo cáo AI sẽ tự động tổng hợp sau khi phiên chạy hoàn tất</strong>
        <p>Hệ thống sử dụng mô hình AI chuyên sâu để gom cụm nguyên nhân gốc, đánh giá độ phủ Use Case/RBAC và xuất Master Fix Prompt.</p>
      </div>
    )
  }

  const total = Math.max(1, report.totalCases || 0)
  const passPct = Math.round(((report.passedCases || 0) / total) * 100)
  const failPct = Math.round(((report.failedCases || 0) / total) * 100)
  const r = 36
  const circ = 2 * Math.PI * r
  const passDash = (passPct / 100) * circ
  const failDash = (failPct / 100) * circ

  function exportPrintableReport() {
    const html = buildPrintableHtml(suite, report)
    const blob = new Blob([html], { type: 'text/html;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `loadsense-ai-report-${(suite?.id || 'run').slice(0, 8)}.html`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="ai-report-layout">
      <div className="report-hero-grid">
        <section className="donut-card" aria-label="Biểu đồ phân bổ kết quả">
          <svg width="96" height="96" viewBox="0 0 96 96" aria-hidden="true">
            <circle cx="48" cy="48" r={r} fill="none" stroke="var(--border-hairline)" strokeWidth="10" />
            <circle
              cx="48"
              cy="48"
              r={r}
              fill="none"
              stroke="var(--status-pass)"
              strokeWidth="10"
              strokeDasharray={`${passDash} ${circ}`}
              transform="rotate(-90 48 48)"
            />
            {failPct > 0 && (
              <circle
                cx="48"
                cy="48"
                r={r}
                fill="none"
                stroke="var(--status-fail)"
                strokeWidth="10"
                strokeDasharray={`${failDash} ${circ}`}
                strokeDashoffset={-passDash}
                transform="rotate(-90 48 48)"
              />
            )}
            <text x="48" y="52" textAnchor="middle" fill="var(--fg-primary)" fontSize="16" fontWeight="700" fontFamily="JetBrains Mono, monospace">
              {report.qualityScore ?? 0}
            </text>
          </svg>
          <span className="mono-badge">/100 ĐIỂM CHẤT LƯỢNG</span>
          <small style={{ fontSize: 11.5, color: 'var(--fg-secondary)', textAlign: 'center' }}>
            {report.passedCases}/{report.totalCases} đạt · {report.failedCases} lỗi
          </small>
        </section>

        <section className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="card-head" style={{ marginBottom: 0, flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span className={`status-pill ${report.releaseReadiness === 'READY' ? 'passed' : 'failed'}`}>
                {report.releaseReadiness === 'READY' ? <CheckCircleIcon size={12} /> : <AlertTriangleIcon size={12} />}
                {READINESS_LABELS[report.releaseReadiness] || report.releaseReadiness}
              </span>
              {report.aiGenerated && (
                <span className="mono-badge">
                  <SparklesIcon size={11} />
                  {report.modelName || 'AI Model'}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <button type="button" className="btn btn-sm" style={{ whiteSpace: 'nowrap' }} onClick={exportPrintableReport}>
                <DownloadIcon size={13} />
                Xuất HTML / In PDF
              </button>
            </div>
          </div>

          <p style={{ fontSize: 13.5, lineHeight: 1.6, color: 'var(--fg-primary)' }}>
            {report.executiveSummary}
          </p>

          {(report.verdictCounts || report.flakyCases > 0 || report.inconclusiveCases > 0 || report.testErrorCases > 0) && (() => {
            const vc = report.verdictCounts || {
              PASSED: report.passedCases || 0,
              APP_BUG: report.failedCases || 0,
              BLOCKED: report.blockedCases || 0,
              INCONCLUSIVE: report.inconclusiveCases || 0,
              TEST_ERROR: report.testErrorCases || 0,
              FLAKY: report.flakyCases || 0,
            }
            return (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', borderTop: '1px solid var(--border-hairline)', paddingTop: 8 }}>
                <span className="status-pill passed">Đạt: {vc.PASSED ?? 0}</span>
                <span className="status-pill failed">Lỗi ứng dụng: {vc.APP_BUG ?? 0}</span>
                <span className="status-pill blocked">Bị chặn: {vc.BLOCKED ?? 0}</span>
                <span className="status-pill inconclusive">Chưa đủ bằng chứng: {vc.INCONCLUSIVE ?? 0}</span>
                <span className="status-pill test_error">Lỗi kịch bản: {vc.TEST_ERROR ?? 0}</span>
                <span className="status-pill flaky">Chập chờn: {vc.FLAKY ?? 0}</span>
              </div>
            )
          })()}

          {(suite?.regressionDiff?.hasBaseline || report?.regressionDiff?.hasBaseline) && (() => {
            const rd = suite?.regressionDiff?.hasBaseline ? suite.regressionDiff : report.regressionDiff
            return (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', borderTop: '1px solid var(--border-hairline)', paddingTop: 8 }}>
                <span className="block-label" style={{ marginRight: 4 }}>So sánh hồi quy:</span>
                <span className={`status-pill ${(rd.newFailures?.length || 0) > 0 ? 'failed' : 'passed'}`}>
                  Mới lỗi: {rd.newFailures?.length || 0}
                </span>
                <span className="status-pill passed">Đã khắc phục: {rd.fixedCases?.length || 0}</span>
                <span className="mono-badge subtle">Lỗi lặp lại: {rd.persistentFailures?.length || 0}</span>
                {rd.summaryText && <span style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>{rd.summaryText}</span>}
              </div>
            )
          })()}

          {(suite?.telemetry || report?.telemetry) && (() => {
            const tm = suite?.telemetry || report.telemetry
            const hitRate = tm?.cache?.hitRate ?? tm?.cacheHitRate ?? 0
            const healed = tm?.healedSteps ?? 0
            const tokens = tm?.totalTokens ?? 0
            const fastCalls = tm?.callsByTier?.fast ?? 0
            const plannerCalls = tm?.callsByTier?.planner ?? 0
            return (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', borderTop: '1px solid var(--border-hairline)', paddingTop: 8 }}>
                <span className="block-label">Hiệu quả AI:</span>
                <span className="mono-badge">Cache Hit: {number(hitRate, 1)}%</span>
                <span className="mono-badge">Self-Healed: {number(healed)}</span>
                <span className="mono-badge subtle">Tokens: {number(tokens)}</span>
                <span className="mono-badge subtle">Calls: fast={fastCalls} · planner={plannerCalls}</span>
              </div>
            )
          })()}

          {report.nextRecommendations?.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 8 }}>
              <span className="block-label">Khuyến nghị hành động</span>
              <ul className="repro-list">
                {report.nextRecommendations.map((rec, i) => <li key={i}>{rec}</li>)}
              </ul>
            </div>
          )}
        </section>
      </div>

      {/* Root-Cause Issue Clusters */}
      <section className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="card-head" style={{ marginBottom: 0 }}>
          <div>
            <h3>Cụm Nguyên nhân Gốc (Root-Cause Issue Clusters · {report.issueClusters?.length || 0})</h3>
            <p>Các lỗi liên quan được gom lại theo cùng nguyên nhân kỹ thuật gốc để tránh lặp báo cáo.</p>
          </div>
        </div>
        {!report.issueClusters?.length ? (
          <div className="empty-box">
            <CheckCircleIcon size={18} />
            <strong>Không phát hiện cụm lỗi nào</strong>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {report.issueClusters.map(c => {
              const sevClass = String(c.severity || 'MEDIUM').toLowerCase()
              return (
                <article key={c.clusterId} className={`cluster-card sev-${sevClass}`}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <span className={`sev-badge sev-${sevClass}`}>
                        {c.severity === 'CRITICAL' || c.severity === 'HIGH' ? <XCircleIcon size={11} /> : <AlertTriangleIcon size={11} />}
                        {c.severity}
                      </span>
                      <span className="triage-pill">{TRIAGE_LABELS[c.triageLabel] || c.triageLabel}</span>
                      <code className="mono-id">{c.clusterId}</code>
                    </div>
                    <span className="mono-badge subtle">Ảnh hưởng: {number(c.affectedCaseIds?.length || 0)} case</span>
                  </div>
                  <strong style={{ fontSize: 13.5 }}>{c.title}</strong>
                  <code className="endpoint-line">{c.endpoint}</code>
                  <p className="evidence-copy"><strong>Nguyên nhân gốc:</strong> {c.rootCause}</p>
                  <p className="evidence-fix"><ShieldAlertIcon size={14} /> <span>{c.concreteFix}</span></p>
                  {c.fixPrompt && (
                    <div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onCopyText?.(c.fixPrompt, `Đã sao chép Fix Prompt cho ${c.clusterId}`)}
                      >
                        <CopyIcon size={12} />
                        Sao chép Fix Prompt
                      </button>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* Use Case Coverage Matrix */}
      {report.useCaseCoverage?.length > 0 && (
        <section className="surface-card" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="card-head" style={{ padding: '14px 18px', marginBottom: 0, borderBottom: '1px solid var(--border-hairline)' }}>
            <div>
              <h3>Ma trận Độ phủ Use Case</h3>
              <p>Tổng hợp tỷ lệ vượt qua theo từng nhóm nghiệp vụ của Project.</p>
            </div>
          </div>
          <div className="table-scroll">
            <table className="mono-table" style={{ minWidth: 520 }}>
              <thead>
                <tr>
                  <th>Use Case</th>
                  <th style={{ whiteSpace: 'nowrap' }}>Đạt / Tổng</th>
                  <th style={{ whiteSpace: 'nowrap' }}>Trạng thái</th>
                  <th>Ghi chú</th>
                </tr>
              </thead>
              <tbody>
                {report.useCaseCoverage.map((cov, idx) => (
                  <tr key={idx}>
                    <td><strong>{cov.useCase}</strong></td>
                    <td className="mono-num" style={{ whiteSpace: 'nowrap' }}>{cov.passed}/{cov.total}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <span className={`status-pill ${cov.status === 'COVERED_PASS' ? 'passed' : 'failed'}`}>
                        {COVERAGE_LABELS[cov.status] || cov.status}
                      </span>
                    </td>
                    <td style={{ color: 'var(--fg-secondary)', fontSize: 12 }}>{cov.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Master Fix Prompt */}
      {report.masterFixPrompt && (
        <section className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="card-head" style={{ marginBottom: 0 }}>
            <div>
              <h3>Master Fix Prompt cho AI Coding Agent</h3>
              <p>Sao chép toàn bộ chỉ dẫn kỹ thuật ưu tiên theo cụm lỗi để đưa thẳng cho trợ lý lập trình sửa code.</p>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onCopyText?.(report.masterFixPrompt, 'Đã sao chép Master Fix Prompt')}
            >
              <CopyIcon size={13} />
              Sao chép Master Prompt
            </button>
          </div>
          <pre className="mono-pre">{report.masterFixPrompt}</pre>
        </section>
      )}
    </div>
  )
}
