import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { AlertTriangleIcon, GitBranchIcon, LockIcon, TrashIcon } from './Icons'

export default function GitHubAccountPanel({ token, onConnectionsChanged }) {
  const [config, setConfig] = useState({ oauthEnabled: false, appInstallUrl: null })
  const [connections, setConnections] = useState([])
  const [showPat, setShowPat] = useState(false)
  const [pat, setPat] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const hasAppConnection = connections.some(c => c.provider === 'GITHUB_APP')

  const load = useCallback(async () => {
    if (!token) return
    try {
      const [cfg, conns] = await Promise.all([
        api('/integrations/github/config', { token }),
        api('/integrations/github/connections', { token }),
      ])
      setConfig(cfg || { oauthEnabled: false })
      setConnections(Array.isArray(conns) ? conns : [])
      setError('')
    } catch (err) {
      setError(`Không tải được trạng thái GitHub: ${err.message}`)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    function onMsg(event) {
      const data = event?.data
      if (!data || typeof data !== 'object') return
      if (data.type === 'loadsense:github-connected') {
        setError('')
        setNotice(`Đã kết nối GitHub (@${data.githubLogin}).`)
        void load()
        onConnectionsChanged?.()
      } else if (data.type === 'loadsense:github-error') {
        setError(data.error || 'Kết nối GitHub thất bại.')
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [load, onConnectionsChanged])

  async function startOAuth() {
    setError('')
    setNotice('')
    try {
      const res = await api('/integrations/github/connect/url', { token, method: 'POST', body: {} })
      if (!res?.authorizeUrl) throw new Error('Không tạo được liên kết ủy quyền GitHub.')
      const w = 640
      const h = 720
      const left = Math.max(0, (window.screen.width - w) / 2)
      const top = Math.max(0, (window.screen.height - h) / 2)
      window.open(res.authorizeUrl, 'loadsense-github-oauth', `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`)
    } catch (e) {
      setError(e.message)
    }
  }

  async function connectPat(e) {
    e.preventDefault()
    if (pat.trim().length < 12) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const conn = await api('/integrations/github/connect-pat', {
        token,
        method: 'POST',
        body: { token: pat.trim() },
      })
      setPat('')
      setShowPat(false)
      setNotice(`Đã kết nối GitHub (@${conn.githubLogin}).`)
      await load()
      onConnectionsChanged?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function disconnect(id) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api(`/integrations/github/connections/${id}`, { token, method: 'DELETE' })
      await load()
      onConnectionsChanged?.()
      setNotice('Đã ngắt kết nối tài khoản GitHub.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ fontSize: 15, marginBottom: 2, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <GitBranchIcon size={15} /> Tài khoản GitHub
          </h3>
          <p style={{ fontSize: 12.5, color: 'var(--fg-secondary)' }}>
            {config.appInstallUrl
              ? <>Ủy quyền <strong>GitHub App (chỉ đọc)</strong> — chỉ chia sẻ đúng những repo bạn chọn, sau đó duyệt file từ dấu <strong>+</strong> trong chat.</>
              : <>Kết nối một lần để chọn repo và duyệt file Markdown, code, PDF từ dấu <strong>+</strong> trong khung chat.</>}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {config.oauthEnabled ? (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void startOAuth()}>
                <GitBranchIcon size={13} /> Kết nối GitHub
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setShowPat(v => !v)}>
                + PAT
              </button>
            </>
          ) : hasAppConnection ? (
            <button type="button" className="btn btn-sm" onClick={() => setShowPat(v => !v)}>+ PAT</button>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowPat(v => !v)}>
              <LockIcon size={13} /> Kết nối bằng PAT
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="alert-bar error" role="alert" style={{ marginBottom: 0, padding: '6px 10px', fontSize: 12 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangleIcon size={13} /> {error}
          </span>
        </div>
      )}
      {hasAppConnection && !config.oauthEnabled && (
        <div className="alert-bar error" role="alert">
          GitHub App đã lưu nhưng máy chủ chưa có cấu hình App. Cần khôi phục GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET và GITHUB_APP_SLUG để tiếp tục ủy quyền.
        </div>
      )}
      {notice && (
        <div className="alert-bar success" role="status" style={{ marginBottom: 0, padding: '6px 10px', fontSize: 12 }}>
          <span>{notice}</span>
        </div>
      )}

      {(showPat || (!config.oauthEnabled && connections.length === 0)) && (
        <form onSubmit={e => void connectPat(e)} className="secret-card-box">
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="password"
              placeholder="github_pat_… hoặc ghp_…"
              value={pat}
              onChange={e => setPat(e.target.value)}
              style={{ flex: 1 }}
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || pat.trim().length < 12}>
              {busy ? 'Đang kiểm tra…' : 'Kết nối'}
            </button>
          </div>
          <small style={{ fontSize: 11.5, color: 'var(--fg-tertiary)' }}>
            Quyền tối thiểu: <code>Contents: Read</code>, <code>Metadata: Read</code>. Lưu mã hóa AES-256-GCM.
          </small>
        </form>
      )}

      {connections.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {connections.map(c => (
            <div
              key={c.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                fontSize: 12.5,
                border: '1px solid var(--border-hairline)',
                borderRadius: 6,
                padding: '7px 10px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong>@{c.githubLogin}</strong>
                <span className="mono-badge subtle">{c.provider}</span>
                <span className={`status-pill ${c.provider === 'GITHUB_APP' && !config.oauthEnabled ? 'blocked' : 'passed'}`}>
                  {c.provider === 'GITHUB_APP' && !config.oauthEnabled ? 'Cần cấu hình App' : (c.status === 'ACTIVE' ? 'Đã kết nối' : (c.status || 'Chưa rõ trạng thái'))}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {(c.manageReposUrl || (c.provider === 'GITHUB_APP' && config.appInstallUrl)) && (
                  <a
                    className="btn btn-sm"
                    href={c.manageReposUrl || config.appInstallUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Chọn lại repo
                  </a>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  disabled={busy}
                  onClick={() => void disconnect(c.id)}
                >
                  <TrashIcon size={12} /> Ngắt
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p style={{ fontSize: 12, color: 'var(--fg-tertiary)' }}>
          Chưa có tài khoản GitHub nào được kết nối.
        </p>
      )}
    </div>
  )
}
