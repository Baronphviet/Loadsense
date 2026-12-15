import { useState } from 'react'
import { api } from '../api'
import { BrandMark, MoonIcon, SunIcon } from './Icons'

export default function Auth({ onAuth, theme, onToggleTheme }) {
  const [register, setRegister] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const input = Object.fromEntries(new FormData(event.currentTarget))
    try {
      onAuth(await api(`/auth/${register ? 'register' : 'login'}`, { method: 'POST', body: input }))
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth-layout">
      <section className="auth-intro">
        <div className="brand-link" style={{ borderBottom: 0, padding: 0 }}>
          <span className="brand-box" style={{ background: 'var(--fg-on-inverse)', color: 'var(--bg-inverse)' }}>
            <BrandMark size={16} />
          </span>
          <span>LoadSense</span>
        </div>

        <div className="auth-copy">
          <span className="mono-badge" style={{ background: 'transparent', color: 'inherit', borderColor: 'currentColor' }}>
            AUTONOMOUS BROWSER QA &amp; BOTTLENECK STUDIO
          </span>
          <h1>Kiểm thử tự hành.<br />Đo tải chuẩn xác.</h1>
          <p>
            Agent thao tác trực tiếp trên trình duyệt thật theo phạm vi Prompt, thu thập bằng chứng lỗi HTTP/bảo mật và định vị chính xác điểm nghẽn thông lượng.
          </p>

          <div className="auth-points">
            <div className="auth-point">
              <span>01</span>
              <strong>Browser Agent thao tác thật &amp; khoanh vùng theo Prompt UC</strong>
            </div>
            <div className="auth-point">
              <span>02</span>
              <strong>Bắt lỗi HTTP 400–5xx, Soft-Error 200, JS Runtime &amp; OWASP</strong>
            </div>
            <div className="auth-point">
              <span>03</span>
              <strong>Đo thông lượng tự động &amp; xếp hạng endpoint gây nghẽn</strong>
            </div>
          </div>
        </div>

        <small style={{ opacity: 0.65 }}>Harmonious Monochrome Studio · Bright &amp; Dark Mode</small>
      </section>

      <main className="auth-form-pane">
        <button
          type="button"
          className="btn btn-sm auth-theme-btn"
          onClick={onToggleTheme}
          aria-label="Chuyển chế độ Sáng hoặc Tối"
        >
          {theme === 'light' ? <MoonIcon size={14} /> : <SunIcon size={14} />}
          {theme === 'light' ? 'Chế độ Tối' : 'Chế độ Sáng'}
        </button>

        <div className="auth-box">
          <div>
            <span className="mono-badge">WORKSPACE CÁ NHÂN</span>
            <h2 style={{ fontSize: 24, marginTop: 10, letterSpacing: '-0.03em' }}>
              {register ? 'Tạo tài khoản' : 'Chào mừng trở lại'}
            </h2>
            <p style={{ fontSize: 13, color: 'var(--fg-secondary)', marginTop: 4 }}>
              {register ? 'Khởi tạo không gian kiểm thử tự hành của bạn.' : 'Đăng nhập để tiếp tục làm việc với LoadSense.'}
            </p>
          </div>

          <form onSubmit={submit}>
            <label className="field-label">
              Tên đăng nhập
              <input
                name="username"
                autoComplete="username"
                pattern={'[a-zA-Z0-9_.\\-]{3,40}'}
                title="3–40 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới"
                required
                placeholder="developer"
              />
            </label>
            <label className="field-label">
              Mật khẩu
              <input
                name="password"
                type="password"
                autoComplete={register ? 'new-password' : 'current-password'}
                minLength={8}
                maxLength={72}
                required
                placeholder="Tối thiểu 8 ký tự"
              />
            </label>
            {error && <div className="alert-bar error" role="alert">{error}</div>}
            <button type="submit" className="btn btn-primary" disabled={busy} style={{ width: '100%', marginTop: 4 }}>
              {busy ? 'Đang xử lý…' : register ? 'Tạo tài khoản' : 'Đăng nhập'}
            </button>
          </form>

          <p style={{ fontSize: 12.5, color: 'var(--fg-secondary)', textAlign: 'center' }}>
            {register ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}{' '}
            <button
              type="button"
              onClick={() => { setRegister(!register); setError('') }}
              style={{ border: 0, background: 'transparent', fontWeight: 600, textDecoration: 'underline', padding: 0 }}
            >
              {register ? 'Đăng nhập' : 'Đăng ký'}
            </button>
          </p>
        </div>
      </main>
    </div>
  )
}
