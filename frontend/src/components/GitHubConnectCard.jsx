import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  GitBranchIcon,
  RefreshIcon,
  SearchIcon,
  SlidersIcon,
} from './Icons'

const STATUS_BADGE = {
  OK: { cls: 'passed', label: 'Đã kết nối' },
  CONNECTED: { cls: 'passed', label: 'Đã kết nối' },
  SYNCING: { cls: 'running', label: 'Đang đồng bộ' },
  AUTH_REQUIRED: { cls: 'failed', label: 'Cần PAT (401/403)' },
  FORBIDDEN: { cls: 'failed', label: 'Thiếu quyền (403)' },
  RATE_LIMITED: { cls: 'blocked', label: 'Hết lượt API' },
  NOT_FOUND: { cls: 'failed', label: 'Không tìm thấy (404)' },
  INVALID_URL: { cls: 'failed', label: 'URL sai định dạng' },
  NO_FILES: { cls: 'blocked', label: 'Không tìm thấy file phù hợp' },
  ARCHIVE_TOO_LARGE: { cls: 'blocked', label: 'Quá 25 MB' },
  TIMEOUT: { cls: 'blocked', label: 'Timeout' },
  ERROR: { cls: 'failed', label: 'Lỗi đồng bộ' },
}

export default function GitHubConnectCard({
  token,
  project,
  githubAccountsVersion = 0,
  onOpenSettings,
  onProjectUpdated,
  onNotice,
}) {
  const [config, setConfig] = useState({ oauthEnabled: false, appInstallUrl: null })
  const [connections, setConnections] = useState([])
  const [selectedConnId, setSelectedConnId] = useState('')
  const [repos, setRepos] = useState([])
  const [repoQuery, setRepoQuery] = useState('')
  const [selectedRepo, setSelectedRepo] = useState('')
  const [branches, setBranches] = useState([])
  const [selectedBranch, setSelectedBranch] = useState('main')

  const [showManualUrl, setShowManualUrl] = useState(false)
  const [manualUrl, setManualUrl] = useState(project?.githubRepoUrl || '')
  const [manualPat, setManualPat] = useState('')

  const [codeSummary, setCodeSummary] = useState(project?.codeSummary || null)
  const [binding, setBinding] = useState(null)
  const [busy, setBusy] = useState(false)
  const [loadingRepos, setLoadingRepos] = useState(false)
  const [error, setError] = useState('')

  const [showCodeSearch, setShowCodeSearch] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState([])
  const [searching, setSearching] = useState(false)
  const [codeTab, setCodeTab] = useState('endpoints') // 'endpoints' | 'routes' | 'selectors'

  const loadMeta = useCallback(async () => {
    if (!token) return
    try {
      const [cfg, conns] = await Promise.all([
        api('/integrations/github/config', { token }).catch(() => ({ oauthEnabled: false })),
        api('/integrations/github/connections', { token }).catch(() => []),
      ])
      setConfig(cfg || { oauthEnabled: false })
      const list = Array.isArray(conns) ? conns : []
      setConnections(list)
      setSelectedConnId(prev => prev || list[0]?.id || '')
    } catch {
      // Keep UI calm on initial fetch
    }
  }, [token])

  const loadBinding = useCallback(async () => {
    if (!token || !project?.id) return
    try {
      const b = await api(`/projects/${project.id}/github/binding`, { token })
      setBinding(b)
      if (b?.codeSummary && Object.keys(b.codeSummary).length > 0) {
        setCodeSummary(b.codeSummary)
      }
      if (b?.repoUrl) setManualUrl(b.repoUrl)
      if (b?.connectionId) setSelectedConnId(b.connectionId)
      if (b?.repoFullName) setSelectedRepo(b.repoFullName)
      if (b?.defaultBranch || b?.branch) setSelectedBranch(b.defaultBranch || b.branch)
    } catch {
      // Ignore missing binding
    }
  }, [token, project?.id])

  useEffect(() => {
    void loadMeta()
    void loadBinding()
  }, [loadMeta, loadBinding, githubAccountsVersion])

  useEffect(() => {
    setCodeSummary(project?.codeSummary || null)
    setManualUrl(project?.githubRepoUrl || '')
  }, [project?.id, project?.codeSummary, project?.githubRepoUrl])

  const loadRepos = useCallback(async (connId, q = '') => {
    if (!token || !connId) return
    setLoadingRepos(true)
    setError('')
    try {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''
      const list = await api(`/integrations/github/connections/${connId}/repos${qs}`, { token })
      setRepos(Array.isArray(list) ? list : [])
    } catch (e) {
      setError(e.message)
      setRepos([])
    } finally {
      setLoadingRepos(false)
    }
  }, [token])

  useEffect(() => {
    if (selectedConnId) void loadRepos(selectedConnId, '')
  }, [selectedConnId, loadRepos])

  const loadBranches = useCallback(async (connId, fullName) => {
    if (!token || !connId || !fullName || !fullName.includes('/')) return
    const [owner, repo] = fullName.split('/')
    try {
      const list = await api(`/integrations/github/connections/${connId}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`, { token })
      const arr = Array.isArray(list) ? list : []
      setBranches(arr)
      if (arr.length && !arr.some(b => b.name === selectedBranch)) {
        setSelectedBranch(arr[0].name)
      }
    } catch {
      setBranches([])
    }
  }, [token, selectedBranch])

  useEffect(() => {
    if (selectedConnId && selectedRepo) {
      void loadBranches(selectedConnId, selectedRepo)
    }
  }, [selectedConnId, selectedRepo, loadBranches])

  async function handleBindAndSync() {
    if (!selectedRepo) return
    setBusy(true)
    setError('')
    try {
      const res = await api(`/projects/${project.id}/github/bind`, {
        token,
        method: 'POST',
        body: {
          connectionId: selectedConnId || '',
          repoFullName: selectedRepo,
          branch: selectedBranch || 'main',
        },
      })
      setCodeSummary(res?.codeSummary || null)
      const updatedProj = await api(`/projects/${project.id}`, { token })
      onProjectUpdated?.(updatedProj)
      await loadBinding()
      if (res?.connected) {
        const count = Number(res?.codeSummary?.filesScanned ?? res?.codeSummary?.fileCount ?? 0)
        if (count > 0) onNotice?.(`Đã lập danh sách ${count} file của ${selectedRepo}; Agent sẽ đọc code liên quan khi cần.`)
        else setError(res?.syncError || res?.codeSummary?.error || 'Kết nối được repository nhưng không tìm thấy file source phù hợp.')
      } else {
        setError(res?.syncError || 'Đồng bộ repository thất bại.')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleManualSaveAndSync(e) {
    e.preventDefault()
    if (!manualUrl.trim()) return
    setBusy(true)
    setError('')
    try {
      const body = { githubRepoUrl: manualUrl.trim() }
      if (manualPat.trim()) body.githubToken = manualPat.trim()
      await api(`/projects/${project.id}`, { token, method: 'PUT', body })
      setManualPat('')
      const res = await api(`/projects/${project.id}/github/sync`, { token, method: 'POST', body: {} })
      setCodeSummary(res?.codeSummary || null)
      const updatedProj = await api(`/projects/${project.id}`, { token })
      onProjectUpdated?.(updatedProj)
      await loadBinding()
      if (res?.connected) {
        const count = Number(res?.codeSummary?.filesScanned ?? res?.codeSummary?.fileCount ?? 0)
        if (count > 0) onNotice?.(`Đã lập danh sách ${count} file; Agent sẽ đọc code liên quan khi cần.`)
        else setError(res?.syncError || res?.codeSummary?.error || 'Kết nối được repository nhưng không tìm thấy file source phù hợp.')
      } else {
        setError(res?.syncError || 'Không thể đọc repository GitHub.')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleSyncNow() {
    setBusy(true)
    setError('')
    try {
      const res = await api(`/projects/${project.id}/github/sync`, { token, method: 'POST', body: {} })
      setCodeSummary(res?.codeSummary || null)
      const updatedProj = await api(`/projects/${project.id}`, { token })
      onProjectUpdated?.(updatedProj)
      await loadBinding()
      if (res?.connected) {
        const count = Number(res?.codeSummary?.filesScanned ?? res?.codeSummary?.fileCount ?? 0)
        if (count > 0) onNotice?.(`Đã lập danh sách ${count} file của ${res?.codeSummary?.repoFullName || ''}; Agent sẽ đọc code liên quan khi cần.`)
        else setError(res?.syncError || res?.codeSummary?.error || 'Kết nối được repository nhưng không tìm thấy file source phù hợp.')
      } else {
        setError(res?.syncError || 'Đồng bộ GitHub thất bại.')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleSearchCode(e) {
    e.preventDefault()
    if (!searchQuery.trim()) return
    setSearching(true)
    setError('')
    try {
      const res = await api(`/projects/${project.id}/github/search`, {
        token,
        method: 'POST',
        body: { query: searchQuery.trim() },
      })
      setSearchHits(Array.isArray(res?.hits) ? res.hits : [])
      if (res?.status === 'INDEX_MISSING') {
        setError('Chưa có chỉ mục repository. Hãy bấm Đồng bộ lại.')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setSearching(false)
    }
  }

  const cs = codeSummary || {}
  const statusKey = cs.connected ? 'OK' : (cs.status || binding?.syncStatus || '')
  const badge = STATUS_BADGE[statusKey] || null
  const endpoints = cs.endpoints || []
  const feRoutes = cs.frontendRoutes || []
  const selectors = cs.uiSelectors || []

  return (
    <section className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="card-head" style={{ marginBottom: 0 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h3><GitBranchIcon size={15} /> Kết nối GitHub</h3>
            {badge && <span className={`status-pill ${badge.cls}`}>{badge.label}</span>}
          </div>
          <p>
            {cs.connected
              ? `${cs.repoFullName} · ${cs.defaultBranch}${cs.commitSha ? ` · ${cs.commitSha.slice(0, 7)}` : ''} · ${cs.filesScanned || cs.fileCount || 0} đường dẫn · đọc code khi Agent cần`
              : 'Chọn repository để Agent lập danh sách file và đọc code liên quan khi cần.'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(project?.githubRepoUrl || binding?.repoFullName) && (
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleSyncNow()}>
              <RefreshIcon size={13} /> {busy ? 'Đang quét…' : 'Đồng bộ lại'}
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={() => onOpenSettings?.('github')}>
            <SlidersIcon size={13} /> Tài khoản GitHub
          </button>
        </div>
      </div>

      {/* Explicit sync error display (never hidden silently!) */}
      {(error || (!cs.connected && cs.error)) && (
        <div className="alert-bar error" role="alert" style={{ marginBottom: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangleIcon size={14} />
            {error || (cs.status === 'ARCHIVE_TOO_LARGE'
              ? 'Repository đang lưu trạng thái đồng bộ cũ. Hãy đồng bộ lại để LoadSense lập danh sách file theo branch.'
              : cs.error)}
          </span>
          {error && <button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button>}
        </div>
      )}

      {connections.length === 0 && !cs.connected && (
        <div style={{ fontSize: 12.5, color: 'var(--fg-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', border: '1px dashed var(--border-strong)', borderRadius: 8, padding: '10px 12px' }}>
          <span>Chưa kết nối tài khoản GitHub. Kết nối trong Cài đặt để chọn repo từ dấu <strong>+</strong> trong chat.</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenSettings?.('github')}>
            Kết nối trong Cài đặt
          </button>
        </div>
      )}

      {/* Connected Account + Repo & Branch Dropdown Picker (TestSprite-style) */}
      {connections.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, border: '1px solid var(--border-hairline)', borderRadius: 8, padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <select
                aria-label="Chọn tài khoản GitHub"
                value={selectedConnId}
                onChange={e => setSelectedConnId(e.target.value)}
                style={{ width: 'auto', minWidth: 160, maxWidth: 240 }}
              >
                {connections.map(c => (
                  <option key={c.id} value={c.id}>
                    @{c.githubLogin} ({c.provider})
                  </option>
                ))}
              </select>
              {config.appInstallUrl && (
                <a className="btn btn-sm" href={config.appInstallUrl} target="_blank" rel="noreferrer">
                  Quản lý quyền App
                </a>
              )}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 160px auto', gap: 8, alignItems: 'center' }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <select
                aria-label="Chọn Repository"
                value={selectedRepo}
                onChange={e => {
                  const val = e.target.value
                  setSelectedRepo(val)
                  const hit = repos.find(r => r.fullName === val)
                  if (hit?.defaultBranch) setSelectedBranch(hit.defaultBranch)
                }}
                style={{ flex: 1, minWidth: 0 }}
              >
                <option value="">{loadingRepos ? 'Đang tải danh sách repo…' : 'Chọn repository…'}</option>
                {repos.map(r => (
                  <option key={r.id} value={r.fullName}>
                    {r.fullName}{r.private ? ' (Private)' : ''}
                  </option>
                ))}
              </select>
              <input
                type="search"
                placeholder="Lọc…"
                value={repoQuery}
                onChange={e => setRepoQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void loadRepos(selectedConnId, repoQuery)
                  }
                }}
                style={{ width: 92 }}
              />
            </div>

            <select
              aria-label="Chọn Branch"
              value={selectedBranch}
              onChange={e => setSelectedBranch(e.target.value)}
              disabled={!selectedRepo}
            >
              {branches.length ? (
                branches.map(b => <option key={b.name} value={b.name}>{b.name}</option>)
              ) : (
                <option value={selectedBranch || 'main'}>{selectedBranch || 'main'}</option>
              )}
            </select>

            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || !selectedRepo}
              onClick={() => void handleBindAndSync()}
            >
              <CheckCircleIcon size={13} /> Kết nối theo yêu cầu
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Manual URL Fallback */}
      <div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setShowManualUrl(v => !v)}
        >
          {showManualUrl ? 'Ẩn nhập URL thủ công' : 'Dán URL repo public / thủ công'}
        </button>
        {showManualUrl && (
          <form onSubmit={e => void handleManualSaveAndSync(e)} style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <input
              type="url"
              placeholder="https://github.com/org/repo"
              value={manualUrl}
              onChange={e => setManualUrl(e.target.value)}
              style={{ flex: 2, minWidth: 220 }}
              required
            />
            <input
              type="password"
              placeholder="PAT (tùy chọn)"
              value={manualPat}
              onChange={e => setManualPat(e.target.value)}
              style={{ flex: 1, minWidth: 140 }}
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              Lưu &amp; Đồng bộ
            </button>
          </form>
        )}
      </div>

      {selectedRepo && !cs.connected && (
        <p style={{ fontSize: 12, color: 'var(--fg-secondary)', margin: 0 }}>
          LoadSense lấy danh sách file của branch đã chọn. Agent sẽ tìm và đọc từng nhóm file phù hợp trong giới hạn; không tải toàn bộ repository.
        </p>
      )}

      {/* Structured Code Map & On-Demand Search */}
      {cs.connected && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--border-hairline)', paddingTop: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(cs.frameworks || []).map(fw => <span key={fw} className="mono-badge">{fw}</span>)}
              <span className="mono-badge subtle">{endpoints.length || (cs.detectedApis || []).length} API</span>
              <span className="mono-badge subtle">{feRoutes.length || (cs.detectedRoutes || []).length} routes</span>
              <span className="mono-badge subtle">{selectors.length} selectors</span>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <div className="seg-tabs">
                <button type="button" className={codeTab === 'endpoints' ? 'active' : ''} onClick={() => setCodeTab('endpoints')}>API</button>
                <button type="button" className={codeTab === 'routes' ? 'active' : ''} onClick={() => setCodeTab('routes')}>Routes</button>
                <button type="button" className={codeTab === 'selectors' ? 'active' : ''} onClick={() => setCodeTab('selectors')}>Selectors</button>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setShowCodeSearch(v => !v)}>
                <SearchIcon size={12} /> Tìm code
              </button>
            </div>
          </div>

          {showCodeSearch && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <form onSubmit={e => void handleSearchCode(e)} style={{ display: 'flex', gap: 6 }}>
                <input
                  type="search"
                  placeholder="Tìm endpoint, RBAC, tên hàm…"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button type="submit" className="btn btn-sm btn-primary" disabled={searching || !searchQuery.trim()}>
                  {searching ? 'Đang tìm…' : 'Tìm'}
                </button>
              </form>
              {searchHits.map((hit, idx) => (
                <div key={idx} style={{ border: '1px solid var(--border-hairline)', borderRadius: 6, padding: 8 }}>
                  <code style={{ fontSize: 11.5, fontWeight: 600 }}>{hit.file}:{hit.line}</code>
                  <pre className="mono-pre" style={{ marginTop: 4, fontSize: 11, maxHeight: 140, overflow: 'auto' }}>{hit.snippet}</pre>
                </div>
              ))}
            </div>
          )}

          {codeTab === 'endpoints' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
              {endpoints.length > 0 ? endpoints.slice(0, 40).map((ep, i) => (
                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '4px 8px', borderRadius: 5, background: 'var(--bg-muted)' }}>
                  <code style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <strong>{ep.method}</strong> {ep.path}
                  </code>
                  <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0, color: 'var(--fg-tertiary)', fontSize: 11 }}>
                    {ep.authGuard && <span className="mono-badge subtle">RBAC</span>}
                    {ep.file}:{ep.line}
                  </span>
                </div>
              )) : (cs.detectedApis || []).slice(0, 24).map((a, i) => (
                <code key={i} className="mono-badge subtle">{a}</code>
              ))}
            </div>
          )}

          {codeTab === 'routes' && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 180, overflowY: 'auto' }}>
              {feRoutes.length > 0 ? feRoutes.slice(0, 40).map((r, i) => (
                <code key={i} className="mono-badge subtle" title={r.file}>{r.route}</code>
              )) : (cs.detectedRoutes || []).slice(0, 30).map((r, i) => (
                <code key={i} className="mono-badge subtle">{r}</code>
              ))}
            </div>
          )}

          {codeTab === 'selectors' && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 180, overflowY: 'auto' }}>
              {selectors.slice(0, 50).map((s, i) => (
                <code key={i} className="mono-badge subtle" title={s.file}>{s.kind}={s.value}</code>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
