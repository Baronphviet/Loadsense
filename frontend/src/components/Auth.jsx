import { useState } from 'react'
import { api } from '../api'
import { BrandMark, MoonIcon, SunIcon } from './Icons'

export default function Auth({ onAuth, theme, onToggleTheme }) {
  const [register, setRegister] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function switchMode(nextRegister) {
    if (nextRegister === register) return
    setRegister(nextRegister)
    setError('')
  }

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
    <div className="auth-page">
      <button
        type="button"
        className="btn btn-sm auth-theme-btn"
        onClick={onToggleTheme}
        aria-label="Chuyển chế độ Sáng hoặc Tối"
      >
        {theme === 'light' ? <MoonIcon size={14} /> : <SunIcon size={14} />}
        <span>{theme === 'light' ? 'Tối' : 'Sáng'}</span>
      </button>

      <div className="auth-card">
        <section className="auth-intro">
          <div className="brand-link" style={{ borderBottom: 0, padding: 0 }}>
            <span className="brand-box" style={{ background: 'var(--fg-on-inverse)', color: 'var(--bg-inverse)' }}>
              <BrandMark size={16} />
            </span>
            <span>LoadSense</span>
          </div>

          <div className="auth-copy">
            <span className="mono-badge auth-eyebrow">AI QA AGENT STUDIO</span>
            <h1>Kiểm thử tự hành.<br />Bằng chứng chính xác.</h1>
            <p>Phân tích đặc tả, duyệt trình duyệt thật và khoanh vùng lỗi gốc.</p>

            <div className="auth-points">
              <div className="auth-point">
                <span>01</span>
                <strong>Phân tích PRD &amp; khám phá đa vai trò</strong>
              </div>
              <div className="auth-point">
                <span>02</span>
                <strong>Thực thi trình duyệt thật, không báo Đạt giả</strong>
              </div>
              <div className="auth-point">
                <span>03</span>
                <strong>Phân loại 6 trạng thái &amp; Fix Prompt</strong>
              </div>
            </div>
          </div>

          <small className="auth-foot-note">LoadSense QA Studio</small>
        </section>

        <main className="auth-form-pane">
          <div className="auth-box">
            <div className="auth-mode-tabs" role="tablist" aria-label="Chế độ xác thực">
              <button
                type="button"
                role="tab"
                aria-selected={!register}
                className={!register ? 'active' : ''}
                onClick={() => switchMode(false)}
              >
                Đăng nhập
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={register}
                className={register ? 'active' : ''}
                onClick={() => switchMode(true)}
              >
                Đăng ký
              </button>
            </div>

            <div className="auth-heading">
              <h2>{register ? 'Tạo tài khoản' : 'Chào mừng trở lại'}</h2>
              <p>{register ? 'Bắt đầu không gian kiểm thử mới.' : 'Đăng nhập để tiếp tục làm việc.'}</p>
            </div>

            <form onSubmit={submit}>
              <label className="field-label">
                Tên đăng nhập
                <input
                  type="text"
                  name="username"
                  autoComplete="username"
                  pattern={'[a-zA-Z0-9_.\\-]{3,40}'}
                  title="3–40 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới"
                  required
                  placeholder="vd: developer"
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
                  placeholder="••••••••"
                />
              </label>
              <div className="auth-error-slot">
                {error && <div className="alert-bar error" role="alert">{error}</div>}
              </div>
              <button type="submit" className="btn btn-primary auth-submit-btn" disabled={busy}>
                {busy ? 'Đang xử lý…' : register ? 'Tạo tài khoản' : 'Đăng nhập'}
              </button>
            </form>

            <p className="auth-switch-hint">
              {register ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}{' '}
              <button
                type="button"
                onClick={() => switchMode(!register)}
                className="auth-link-btn"
              >
                {register ? 'Đăng nhập' : 'Đăng ký'}
              </button>
            </p>
          </div>
        </main>
      </div>
    </div>
  )
}
