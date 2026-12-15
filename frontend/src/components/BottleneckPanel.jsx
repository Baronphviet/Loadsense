import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend, Filler } from 'chart.js'
import { Line } from 'react-chartjs-2'
import { number } from '../api'
import { AlertTriangleIcon, CheckCircleIcon, GaugeIcon } from './Icons'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend, Filler)

const BOTTLENECK_TYPE_LABELS = {
  BACKEND_PROCESSING_SATURATION: 'Nghẽn xử lý Backend / Truy vấn DB',
  RATE_LIMIT_THROTTLING_429: 'Chạm giới hạn tần suất (HTTP 429 / WAF)',
  SERVER_ERROR_EXHAUSTION_5XX: 'Quá tải Worker / Lỗi máy chủ 5xx',
  NETWORK_TIMEOUT_BOTTLENECK: 'Nghẽn kết nối hoặc quá thời gian chờ (Timeout)',
  STABLE_WITHIN_TESTED_LOAD: 'Ổn định trong phạm vi tải đã đo',
}

export default function BottleneckPanel({
  report,
  liveSamples = [],
  running = false,
  theme = 'light',
}) {
  const samples = report?.timelineSamples?.length ? report.timelineSamples : liveSamples
  const dark = theme === 'dark'
  const primaryColor = dark ? '#EDEDEF' : '#141417'
  const secondaryColor = dark ? '#A1A1AA' : '#52525B'
  const failColor = dark ? '#F87171' : '#B91C1C'
  const gridColor = dark ? '#242429' : '#ECECF0'

  if (!report && !samples.length && !running) {
    return (
      <div className="empty-box">
        <GaugeIcon size={22} />
        <strong>Chưa chạy đo thông lượng &amp; điểm nghẽn cho phiên này</strong>
        <p>Bật tùy chọn <b>Đo thông lượng &amp; Dò điểm nghẽn</b> ở thanh khởi chạy phía trên để tự động đo tải bậc thang và chỉ rõ endpoint nghẽn nhất.</p>
      </div>
    )
  }

  const labels = samples.map(s => `${s.targetRps} rps · ${Number(s.elapsedSeconds || 0).toFixed(0)}s`)

  return (
    <div className="bottleneck-wrap">
      {running && !report && (
        <div className="status-banner running">
          <span className="pulse-dot" />
          <div>
            <strong>Đang đo tải bậc thang tự động trên các endpoint thực tế…</strong>
            <p>Hệ thống tự động tăng tải từng bậc và dừng ngay nếu phát hiện điểm gãy để bảo vệ máy chủ đích.</p>
          </div>
        </div>
      )}

      {report && (
        <section className={`verdict-banner ${report.breakingPointRps ? 'has-knee' : 'is-stable'}`}>
          <div className="verdict-head">
            <span className="mono-badge">
              {report.breakingPointRps ? <AlertTriangleIcon size={13} /> : <CheckCircleIcon size={13} />}
              {BOTTLENECK_TYPE_LABELS[report.bottleneckType] || report.bottleneckType}
            </span>
            <span className="mono-badge subtle">Mức đo: {report.level}</span>
          </div>
          <h3>{report.verdictHeadline}</h3>
          <p>{report.evidenceSummary}</p>

          <div className="verdict-metrics">
            <div>
              <span>Ngưỡng ổn định tối đa</span>
              <strong className="mono-num">{number(report.safeThroughputRps, 1)} req/s</strong>
            </div>
            <div>
              <span>Điểm bắt đầu nghẽn</span>
              <strong className="mono-num">{report.breakingPointRps ? `${number(report.breakingPointRps)} req/s` : 'Chưa chạm ngưỡng gãy'}</strong>
            </div>
            <div>
              <span>Endpoint nghẽn số #1</span>
              <strong className="mono-code">{report.primaryBottleneckEndpoint}</strong>
            </div>
          </div>
        </section>
      )}

      {samples.length > 0 && (
        <section className="surface-card">
          <div className="card-head">
            <div>
              <h3>Đường cong Thông lượng &amp; Điểm gãy p95</h3>
              <p>Theo dõi độ trễ p95 (ms) và tỷ lệ lỗi (%) khi lưu lượng tăng qua từng bậc</p>
            </div>
            <span className="mono-badge">STEP STRESS</span>
          </div>
          <div className="chart-area">
            <Line
              options={{
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                  legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8, padding: 18, color: secondaryColor, font: { size: 11.5 } } },
                },
                scales: {
                  x: { grid: { display: false }, ticks: { maxTicksLimit: 8, color: secondaryColor, font: { family: 'JetBrains Mono, monospace', size: 10 } } },
                  y: { beginAtZero: true, grid: { color: gridColor }, ticks: { color: secondaryColor, font: { family: 'JetBrains Mono, monospace', size: 10 } }, title: { display: true, text: 'p95 (ms)', color: secondaryColor } },
                  err: { position: 'right', min: 0, max: 100, grid: { drawOnChartArea: false }, ticks: { color: failColor, font: { family: 'JetBrains Mono, monospace', size: 10 } }, title: { display: true, text: '% lỗi', color: failColor } },
                },
              }}
              data={{
                labels,
                datasets: [
                  {
                    label: 'Độ trễ p95 (ms)',
                    data: samples.map(s => s.p95LatencyMs),
                    borderColor: primaryColor,
                    backgroundColor: dark ? 'rgba(237,237,239,0.08)' : 'rgba(20,20,23,0.06)',
                    borderWidth: 2,
                    tension: 0.2,
                    fill: true,
                    pointRadius: 2.5,
                  },
                  {
                    label: 'Thông lượng thực tế (req/s)',
                    data: samples.map(s => s.throughputRps),
                    borderColor: secondaryColor,
                    borderDash: [5, 4],
                    borderWidth: 1.6,
                    tension: 0.2,
                    pointRadius: 0,
                  },
                  {
                    label: 'Tỷ lệ lỗi (%)',
                    data: samples.map(s => s.errorRate),
                    borderColor: failColor,
                    borderWidth: 1.8,
                    yAxisID: 'err',
                    tension: 0.2,
                    pointRadius: 2,
                  },
                ],
              }}
            />
          </div>
        </section>
      )}

      {report?.endpointRankings?.length > 0 && (
        <section className="surface-card" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="card-head" style={{ padding: '14px 18px', marginBottom: 0, borderBottom: '1px solid var(--border-hairline)' }}>
            <div>
              <h3>Bảng Xếp hạng Endpoint Gây nghẽn</h3>
              <p>Xếp hạng từ nặng nhất đến nhẹ nhất dựa trên hệ số khuếch đại độ trễ và tỷ lệ lỗi</p>
            </div>
          </div>
          <div className="table-scroll">
            <table className="mono-table" style={{ minWidth: 620 }}>
              <thead>
                <tr>
                  <th style={{ whiteSpace: 'nowrap' }}>Hạng</th>
                  <th>Endpoint</th>
                  <th style={{ whiteSpace: 'nowrap' }}>p95 nền</th>
                  <th style={{ whiteSpace: 'nowrap' }}>p95 đỉnh</th>
                  <th style={{ whiteSpace: 'nowrap' }}>Khuếch đại</th>
                  <th style={{ whiteSpace: 'nowrap' }}>Throughput</th>
                  <th style={{ whiteSpace: 'nowrap' }}>Lỗi</th>
                </tr>
              </thead>
              <tbody>
                {report.endpointRankings.map(ep => (
                  <tr key={`${ep.rank}-${ep.url}`}>
                    <td style={{ whiteSpace: 'nowrap' }}><span className="mono-badge">#{ep.rank}</span></td>
                    <td style={{ maxWidth: 260 }}>
                      <div className="ep-cell">
                        <span className="method-pill">{ep.method}</span>
                        <code style={{ overflowWrap: 'anywhere' }}>{ep.path}</code>
                      </div>
                    </td>
                    <td className="mono-num" style={{ whiteSpace: 'nowrap' }}>{number(ep.baselineP95Ms)} ms</td>
                    <td className="mono-num" style={{ whiteSpace: 'nowrap' }}><strong>{number(ep.peakP95Ms)} ms</strong></td>
                    <td className="mono-num" style={{ whiteSpace: 'nowrap' }}>{number(ep.amplificationFactor, 1)}x</td>
                    <td className="mono-num" style={{ whiteSpace: 'nowrap' }}>{number(ep.avgThroughputRps, 1)} req/s</td>
                    <td className="mono-num" style={{ whiteSpace: 'nowrap' }}>{number(ep.errorRate, 2)}% ({ep.failedRequests})</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
