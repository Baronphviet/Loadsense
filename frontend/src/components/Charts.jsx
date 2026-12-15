import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend, Filler } from 'chart.js'
import { Line } from 'react-chartjs-2'
import { GaugeIcon } from './Icons'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend, Filler)

function chartColors(theme) {
  const dark = theme === 'dark'
  return {
    primary: dark ? '#EDEDEF' : '#141417',
    secondary: dark ? '#A1A1AA' : '#52525B',
    muted: dark ? '#71717A' : '#A1A1AA',
    fail: dark ? '#F87171' : '#B91C1C',
    grid: dark ? '#242429' : '#ECECF0',
    tick: dark ? '#A1A1AA' : '#52525B',
    fill: dark ? 'rgba(237, 237, 239, 0.08)' : 'rgba(20, 20, 23, 0.06)',
  }
}

export default function Charts({ metrics = [], theme = 'light' }) {
  const c = chartColors(theme)
  const options = unit => ({
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: {
        position: 'bottom',
        labels: { usePointStyle: true, boxWidth: 7, padding: 14, color: c.tick, font: { family: 'Inter, sans-serif', size: 11 } },
      },
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: { maxTicksLimit: 7, color: c.tick, font: { family: 'JetBrains Mono, monospace', size: 10 } },
        title: { display: true, text: 'Thời gian (giây)', color: c.tick, font: { size: 11 } },
      },
      y: {
        beginAtZero: true,
        grid: { color: c.grid },
        ticks: { color: c.tick, font: { family: 'JetBrains Mono, monospace', size: 10 } },
        title: { display: true, text: unit, color: c.tick, font: { size: 11 } },
      },
    },
  })

  const line = (label, key, color, fill = false, dashed = false) => ({
    label,
    data: metrics.map(m => m[key] ?? 0),
    borderColor: color,
    backgroundColor: fill ? c.fill : 'transparent',
    borderWidth: 1.8,
    borderDash: dashed ? [5, 4] : undefined,
    pointRadius: metrics.length < 2 ? 3 : 0,
    pointHitRadius: 10,
    tension: 0.2,
    fill,
  })

  const labels = metrics.map(m => Number(m.elapsedSeconds || 0).toFixed(1))

  return (
    <div className="chart-grid">
      <section className="surface-card">
        <div className="card-head">
          <div>
            <h3>Độ trễ phản hồi (ms)</h3>
            <p>p50, p95, p99 và biến động theo từng giây</p>
          </div>
          <span className="mono-badge">LATENCY</span>
        </div>
        <div className="chart-area">
          {metrics.length ? (
            <Line
              options={options('ms')}
              data={{
                labels,
                datasets: [
                  line('p50', 'p50LatencyMs', c.muted, true),
                  line('p95', 'p95LatencyMs', c.primary),
                  line('Interval p95 (1s)', 'intervalP95Ms', c.secondary, false, true),
                  line('p99', 'p99LatencyMs', c.fail),
                ],
              }}
            />
          ) : (
            <ChartEmpty />
          )}
        </div>
      </section>

      <section className="surface-card">
        <div className="card-head">
          <div>
            <h3>Thông lượng &amp; Tỷ lệ lỗi</h3>
            <p>Số request hoàn tất/giây và % lỗi tức thời</p>
          </div>
          <span className="mono-badge">THROUGHPUT</span>
        </div>
        <div className="chart-area">
          {metrics.length ? (
            <Line
              options={{
                ...options('req/s'),
                scales: {
                  ...options('req/s').scales,
                  error: {
                    position: 'right',
                    min: 0,
                    max: 100,
                    grid: { drawOnChartArea: false },
                    ticks: { color: c.fail, font: { family: 'JetBrains Mono, monospace', size: 10 } },
                    title: { display: true, text: '% lỗi', color: c.fail, font: { size: 11 } },
                  },
                },
              }}
              data={{
                labels,
                datasets: [
                  line('Throughput', 'throughput', c.primary, true),
                  { ...line('Error %', 'errorRate', c.fail), yAxisID: 'error' },
                  { ...line('Error % (1s)', 'intervalErrorRate', c.secondary, false, true), yAxisID: 'error' },
                ],
              }}
            />
          ) : (
            <ChartEmpty />
          )}
        </div>
      </section>
    </div>
  )
}

function ChartEmpty() {
  return (
    <div className="chart-empty">
      <GaugeIcon size={24} />
      <p>Biểu đồ xuất hiện khi có số liệu đo</p>
      <small>Cập nhật từng giây qua WebSocket</small>
    </div>
  )
}
