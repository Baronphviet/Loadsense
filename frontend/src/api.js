const BASE = import.meta.env.VITE_API_BASE_URL || ''

export async function api(path, { token, method = 'GET', body, raw = false, blob = false, signal } = {}) {
  const response = await fetch(`${BASE}/api${path}`, {
    method,
    signal,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}))
    if (response.status === 401 && token) window.dispatchEvent(new Event('loadsense:expired'))
    const details = Object.entries(problem.fields || {}).map(([key, value]) => `${key}: ${value}`).join('; ')
    throw new Error(details || problem.message || `Dịch vụ trả về lỗi ${response.status}`)
  }
  if (response.status === 204) return null
  if (blob) return response.blob()
  return raw ? response.text() : response.json()
}

export async function apiUpload(path, { token, file, fieldName = 'file' } = {}) {
  const form = new FormData()
  form.append(fieldName, file)
  const response = await fetch(`${BASE}/api${path}`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: form,
  })
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}))
    if (response.status === 401 && token) window.dispatchEvent(new Event('loadsense:expired'))
    throw new Error(problem.message || `Tải file thất bại (HTTP ${response.status})`)
  }
  return response.json()
}

export function websocketUrl() {
  const base = new URL(BASE || window.location.origin)
  base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:'
  base.pathname = '/ws'
  return base.toString()
}

export const terminal = status => ['COMPLETED', 'STOPPED', 'FAILED'].includes(status)
export const suiteRunning = runStatus => ['RUNNING_BROWSER', 'GENERATING_REPORT', 'RUNNING_LOAD_PROBE'].includes(runStatus)

export const statusLabels = {
  PENDING: 'Đang chờ',
  RUNNING: 'Đang chạy',
  RUNNING_BROWSER: 'Đang duyệt trình duyệt',
  GENERATING_REPORT: 'Đang tổng hợp báo cáo AI',
  RUNNING_LOAD_PROBE: 'Đang xử lý',
  COMPLETED: 'Hoàn thành',
  STOPPED: 'Đã dừng',
  PASSED: 'Đạt',
  FAILED: 'Lỗi',
  APP_BUG: 'Lỗi ứng dụng',
  BLOCKED: 'Bị chặn',
  INCONCLUSIVE: 'Chưa đủ',
  TEST_ERROR: 'Lỗi kịch bản',
  FLAKY: 'Chập chờn',
  SKIPPED: 'Bỏ qua',
  PLANNED: 'Dự kiến',
  INCOMPLETE: 'Chưa hoàn tất',
  IDLE: 'Sẵn sàng',
}

export function resolveMediaUrl(src, token) {
  if (!src) return ''
  const s = String(src)
  if (s.startsWith('/api/') && token && !s.includes('access_token=')) {
    const sep = s.includes('?') ? '&' : '?'
    return `${BASE}${s}${sep}access_token=${encodeURIComponent(token)}`
  }
  return s
}

export const number = (value, digits = 0) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: digits }).format(value || 0)
export const date = value => (value ? new Date(value).toLocaleString('vi-VN') : '—')
