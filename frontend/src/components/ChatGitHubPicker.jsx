import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import {
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  SlidersIcon,
} from './Icons'

export default function ChatGitHubPicker({
  token,
  accountsVersion = 0,
  onOpenSettings,
  onBindRepo,
  onImportFiles,
  busy = false,
}) {
  const [connections, setConnections] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [selectedConnId, setSelectedConnId] = useState('')
  const [repos, setRepos] = useState([])
  const [repoQuery, setRepoQuery] = useState('')
  const [selectedRepo, setSelectedRepo] = useState('')
  const [branches, setBranches] = useState([])
  const [selectedBranch, setSelectedBranch] = useState('main')

  const [currentPath, setCurrentPath] = useState('')
  const [entries, setEntries] = useState([])
  const [loadingEntries, setLoadingEntries] = useState(false)
  const [selectedPaths, setSelectedPaths] = useState([])
  const [error, setError] = useState('')

  const loadConnections = useCallback(async () => {
    if (!token) return
    try {
      const list = await api('/integrations/github/connections', { token })
      const arr = Array.isArray(list) ? list : []
      setConnections(arr)
      setSelectedConnId(prev => (arr.some(c => c.id === prev) ? prev : (arr[0]?.id || '')))
    } catch {
      setConnections([])
    } finally {
      setLoaded(true)
    }
  }, [token])

  useEffect(() => {
    void loadConnections()
  }, [loadConnections, accountsVersion])

  const loadRepos = useCallback(async (connId, q = '') => {
    if (!token || !connId) return
    setError('')
    try {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''
      const list = await api(`/integrations/github/connections/${connId}/repos${qs}`, { token })
      setRepos(Array.isArray(list) ? list : [])
    } catch (e) {
      setError(e.message)
      setRepos([])
    }
  }, [token])

  useEffect(() => {
    if (selectedConnId) void loadRepos(selectedConnId, '')
  }, [selectedConnId, loadRepos])

  const loadBranches = useCallback(async (connId, fullName) => {
    if (!token || !connId || !fullName.includes('/')) return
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

  const loadContents = useCallback(async (connId, fullName, path, ref) => {
    if (!token || !connId || !fullName.includes('/')) return
    const [owner, repo] = fullName.split('/')
    setLoadingEntries(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (path) params.set('path', path)
      if (ref) params.set('ref', ref)
      const list = await api(`/integrations/github/connections/${connId}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents?${params.toString()}`, { token })
      setEntries(Array.isArray(list) ? list : [])
    } catch (e) {
      setError(e.message)
      setEntries([])
    } finally {
      setLoadingEntries(false)
    }
  }, [token])

  useEffect(() => {
    if (selectedConnId && selectedRepo) {
      void loadBranches(selectedConnId, selectedRepo)
      setCurrentPath('')
      setSelectedPaths([])
      void loadContents(selectedConnId, selectedRepo, '', selectedBranch)
    }
  }, [selectedConnId, selectedRepo, loadBranches, loadContents, selectedBranch])

  function toggleFilePath(filePath) {
    setSelectedPaths(prev => (
      prev.includes(filePath)
        ? prev.filter(p => p !== filePath)
        : (prev.length >= 10 ? prev : [...prev, filePath])
    ))
  }

  function enterDir(dirPath) {
    setCurrentPath(dirPath)
    void loadContents(selectedConnId, selectedRepo, dirPath, selectedBranch)
  }

  function goUp() {
    const parts = currentPath.split('/').filter(Boolean)
    parts.pop()
    const next = parts.join('/')
    setCurrentPath(next)
    void loadContents(selectedConnId, selectedRepo, next, selectedBranch)
  }

  if (!loaded) {
    return <p style={{ fontSize: 12, color: 'var(--fg-tertiary)', padding: '6px 0' }}>Đang kiểm tra kết nối GitHub…</p>
  }

  if (connections.length === 0) {
    return (
      <div className="secret-card-box" style={{ gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600 }}>
          <GitBranchIcon size={13} /> Chưa kết nối tài khoản GitHub
        </div>
        <p style={{ fontSize: 12, color: 'var(--fg-secondary)', margin: 0 }}>
          Kết nối GitHub trong <strong>Cài đặt tài khoản</strong> để chọn repo, duyệt thư mục và lấy file Markdown, code hoặc PDF.
        </p>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => onOpenSettings?.('github')}
        >
          <SlidersIcon size={12} /> Mở Cài đặt kết nối GitHub
        </button>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {error && (
        <div className="alert-bar error" role="alert" style={{ marginBottom: 0, padding: '5px 8px', fontSize: 11.5 }}>
          <span>{error}</span>
        </div>
      )}

      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <select
          aria-label="Tài khoản GitHub"
          value={selectedConnId}
          onChange={e => {
            setSelectedConnId(e.target.value)
            setSelectedRepo('')
            setEntries([])
            setSelectedPaths([])
          }}
          style={{ width: 'auto', minWidth: 120 }}
        >
          {connections.map(c => (
            <option key={c.id} value={c.id}>@{c.githubLogin}</option>
          ))}
        </select>
        <input
          type="search"
          placeholder="Lọc repo…"
          value={repoQuery}
          onChange={e => setRepoQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void loadRepos(selectedConnId, repoQuery)
            }
          }}
          style={{ flex: 1 }}
        />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 6 }}>
        <select
          aria-label="Chọn repository"
          value={selectedRepo}
          onChange={e => {
            const val = e.target.value
            setSelectedRepo(val)
            const hit = repos.find(r => r.fullName === val)
            if (hit?.defaultBranch) setSelectedBranch(hit.defaultBranch)
          }}
        >
          <option value="">Chọn repository…</option>
          {repos.map(r => (
            <option key={r.id} value={r.fullName}>
              {r.fullName}{r.private ? ' (Private)' : ''}
            </option>
          ))}
        </select>
        <select
          aria-label="Chọn branch"
          value={selectedBranch}
          onChange={e => setSelectedBranch(e.target.value)}
          disabled={!selectedRepo}
        >
          {branches.length ? branches.map(b => <option key={b.name} value={b.name}>{b.name}</option>) : <option value={selectedBranch}>{selectedBranch}</option>}
        </select>
      </div>

      {selectedRepo && (
        <div style={{ border: '1px solid var(--border-hairline)', borderRadius: 6, padding: 6, maxHeight: 190, overflowY: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, marginBottom: 4, padding: '0 4px' }}>
            <code style={{ color: 'var(--fg-secondary)' }}>/{currentPath}</code>
            {currentPath && (
              <button type="button" className="btn btn-sm" style={{ padding: '1px 6px', fontSize: 11 }} onClick={goUp}>
                ← Lên
              </button>
            )}
          </div>
          {loadingEntries ? (
            <div style={{ fontSize: 11.5, color: 'var(--fg-tertiary)', padding: 6 }}>Đang tải thư mục…</div>
          ) : entries.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--fg-tertiary)', padding: 6 }}>Thư mục trống.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {entries.map(item => (
                <div
                  key={item.path}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    padding: '3px 6px',
                    borderRadius: 4,
                    background: selectedPaths.includes(item.path) ? 'var(--bg-muted)' : 'transparent',
                  }}
                >
                  {item.type === 'dir' ? (
                    <button
                      type="button"
                      style={{ display: 'flex', alignItems: 'center', gap: 6, border: 0, background: 'transparent', padding: 0, cursor: 'pointer', flex: 1, textAlign: 'left', color: 'var(--fg-primary)' }}
                      onClick={() => enterDir(item.path)}
                    >
                      <FolderIcon size={13} />
                      <span>{item.name}/</span>
                    </button>
                  ) : (
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, cursor: item.supported ? 'pointer' : 'not-allowed', opacity: item.supported ? 1 : 0.45 }}>
                      <input
                        type="checkbox"
                        disabled={!item.supported}
                        checked={selectedPaths.includes(item.path)}
                        onChange={() => toggleFilePath(item.path)}
                      />
                      <FileTextIcon size={12} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{item.name}</span>
                      {item.extension === '.pdf' && <span className="mono-badge subtle" style={{ fontSize: 9.5 }}>PDF</span>}
                      {item.size > 0 && (
                        <small style={{ color: 'var(--fg-tertiary)', fontSize: 10.5, flexShrink: 0 }}>
                          {item.size >= 1024 * 1024 ? `${(item.size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(item.size / 1024))} KB`}
                        </small>
                      )}
                    </label>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {selectedRepo && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => onBindRepo?.({
              connectionId: selectedConnId,
              repoFullName: selectedRepo,
              repoUrl: `https://github.com/${selectedRepo}`,
              branch: selectedBranch,
            })}
          >
            <GitBranchIcon size={12} /> Gắn toàn bộ Repo
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || selectedPaths.length === 0}
            onClick={() => onImportFiles?.({
              connectionId: selectedConnId,
              repoFullName: selectedRepo,
              branch: selectedBranch,
              paths: selectedPaths,
            })}
          >
            Lấy {selectedPaths.length || ''} file đã chọn
          </button>
        </div>
      )}
    </div>
  )
}
