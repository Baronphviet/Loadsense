import { useRef, useState } from 'react'
import { api, apiUpload } from '../api'
import ChatGitHubPicker from './ChatGitHubPicker'
import ProjectDocsPanel from './ProjectDocsPanel'
import {
  BookOpenIcon,
  BrandMark,
  FileTextIcon,
  GitBranchIcon,
  GlobeIcon,
  LockIcon,
  MaximizeIcon,
  MinimizeIcon,
  PlusIcon,
  SendIcon,
  SparklesIcon,
  XIcon,
} from './Icons'

const SLASH_COMMANDS = [
  { cmd: '/setup', desc: 'Thiết lập & giới thiệu ứng dụng muốn kiểm thử', enabled: true },
  { cmd: '/plan', desc: 'Cần có dự án trước khi lập kế hoạch', enabled: false },
  { cmd: '/run', desc: 'Cần có dự án trước khi chạy kiểm thử', enabled: false },
  { cmd: '/failures', desc: 'Cần có dự án trước khi phân tích lỗi', enabled: false },
]

export default function NewProjectWizard({ token, githubAccountsVersion = 0, onOpenSettings, onCreated, onOpenDocs }) {
  const [prompt, setPrompt] = useState('')
  const [docsOpen, setDocsOpen] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [attachMode, setAttachMode] = useState('docs') // 'docs' | 'github' | 'rbac'
  const [slashOpen, setSlashOpen] = useState(false)

  const [githubRepoUrl, setGithubRepoUrl] = useState('')
  const [githubToken, setGithubToken] = useState('')
  const [docsContext, setDocsContext] = useState('')
  const [docsMeta, setDocsMeta] = useState(null)
  const [uploadingDoc, setUploadingDoc] = useState(false)
  const [authRoles, setAuthRoles] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const textareaRef = useRef(null)

  function focusComposer() {
    setTimeout(() => textareaRef.current?.focus(), 0)
  }

  async function handleDocUpload(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 10 * 1024 * 1024) {
      setError('Tài liệu vượt quá giới hạn tối đa 10 MB.')
      return
    }
    setUploadingDoc(true)
    setError('')
    try {
      const parsed = await apiUpload('/docs/parse', { token, file })
      setDocsContext(prev => (prev ? `${prev}\n\n---\n${parsed.extractedText}` : (parsed.extractedText || '')))
      setDocsMeta({ filename: parsed.filename, pageCount: parsed.pageCount, charCount: parsed.charCount })
    } catch (err) {
      setError(err.message)
    } finally {
      setUploadingDoc(false)
    }
  }

  function addRoleRow() {
    setAuthRoles(prev => [...prev, { roleName: prev.length ? 'member' : 'admin', loginUrl: '', username: '', password: '' }])
  }

  function updateRole(idx, field, val) {
    setAuthRoles(prev => prev.map((r, i) => (i === idx ? { ...r, [field]: val } : r)))
  }

  function removeRole(idx) {
    setAuthRoles(prev => prev.filter((_, i) => i !== idx))
  }

  async function submitPrompt(overrideText = null) {
    const text = String(overrideText !== null ? overrideText : prompt).trim()
    if (busy || !text) return
    setBusy(true)
    setError('')
    try {
      const validRoles = authRoles.filter(r => r.roleName.trim() && r.username.trim())
      const created = await api('/projects/conversational', {
        token,
        method: 'POST',
        body: {
          prompt: text,
          githubRepoUrl: githubRepoUrl.trim() || null,
          githubToken: githubToken.trim() || null,
          docsContext: docsContext.trim() || null,
          authRoles: validRoles,
          authorizedTarget: true,
        },
      })
      setGithubToken('')
      setAuthRoles([])
      onCreated?.(created)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function handleSubmit(e) {
    e.preventDefault()
    void submitPrompt()
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void submitPrompt()
    }
  }

  const validRolesCount = authRoles.filter(r => r.roleName.trim() && r.username.trim()).length
  const showSlashFromInput = slashOpen || (prompt.startsWith('/') && !prompt.includes(' '))

  return (
    <div className={`new-proj-split ${docsOpen ? 'with-docs' : 'docs-hidden'}`}>
      {/* Left Column: Clean Agent-First Entry (TestSprite-style) */}
      <section className="new-proj-agent-col" aria-label="Khởi tạo dự án mới cùng AI Test Agent">
        <div className="new-proj-col-bar">
          <span />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setDocsOpen(v => !v)}
            aria-label={docsOpen ? 'Ẩn Tài liệu' : 'Mở Tài liệu'}
          >
            {docsOpen ? <MinimizeIcon size={13} /> : <MaximizeIcon size={13} />}
            <span>{docsOpen ? 'Ẩn Tài liệu' : 'Tài liệu'}</span>
          </button>
        </div>

        <div className="new-proj-center">
          <div className="new-proj-hero">
            <span className="brand-box" style={{ width: 34, height: 34 }}><BrandMark size={18} /></span>
            <h1>Hôm nay chúng ta kiểm thử gì?</h1>
            <p>Dán URL hoặc mô tả luồng cần kiểm thử. Agent chỉ chạy khi bạn xác nhận.</p>
          </div>

          <form className="new-proj-composer-card" onSubmit={handleSubmit}>
            {/* Attached context summary pills (only appear when attached via +) */}
            {(docsContext.trim() || githubRepoUrl.trim() || validRolesCount > 0) && (
              <div className="composer-chips-row">
                {docsContext.trim() && (
                  <span className="mono-badge subtle">
                    <FileTextIcon size={11} />
                    {docsMeta ? `${docsMeta.filename} (${docsMeta.pageCount} trang)` : `PRD / Docs (${docsContext.trim().length} ký tự)`}
                    <button type="button" className="chip-x" aria-label="Bỏ tài liệu" onClick={() => { setDocsContext(''); setDocsMeta(null) }}>
                      <XIcon size={11} />
                    </button>
                  </span>
                )}
                {githubRepoUrl.trim() && (
                  <span className="mono-badge subtle">
                    <GitBranchIcon size={11} />
                    {githubRepoUrl.replace(/^https?:\/\/github\.com\//i, '')}
                    <button type="button" className="chip-x" aria-label="Bỏ GitHub" onClick={() => { setGithubRepoUrl(''); setGithubToken('') }}>
                      <XIcon size={11} />
                    </button>
                  </span>
                )}
                {validRolesCount > 0 && (
                  <span className="mono-badge subtle">
                    <LockIcon size={11} />
                    {validRolesCount} tài khoản RBAC
                    <button type="button" className="chip-x" aria-label="Bỏ RBAC" onClick={() => setAuthRoles([])}>
                      <XIcon size={11} />
                    </button>
                  </span>
                )}
              </div>
            )}

            <textarea
              ref={textareaRef}
              rows={3}
              value={prompt}
              onChange={e => {
                setPrompt(e.target.value)
                if (e.target.value === '/') setSlashOpen(true)
                else if (slashOpen && !e.target.value.startsWith('/')) setSlashOpen(false)
              }}
              onKeyDown={handleKeyDown}
              placeholder="Dán URL ứng dụng hoặc mô tả điều cần test…"
              aria-label="Mô tả ứng dụng hoặc đặt câu hỏi cho Test Agent"
            />

            {/* + Attachment Popover */}
            {attachOpen && (
              <div className="new-proj-popover" role="dialog" aria-label="Đính kèm ngữ cảnh tùy chọn">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ fontSize: 12.5 }}>Đính kèm Ngữ cảnh (Tùy chọn)</strong>
                  <button type="button" className="btn btn-sm" onClick={() => setAttachOpen(false)}>Đóng</button>
                </div>

                <div className="seg-tabs">
                  <button type="button" className={attachMode === 'docs' ? 'active' : ''} onClick={() => setAttachMode('docs')}>
                    <FileTextIcon size={12} /> Tài liệu PRD
                  </button>
                  <button type="button" className={attachMode === 'github' ? 'active' : ''} onClick={() => setAttachMode('github')}>
                    <GitBranchIcon size={12} /> GitHub Repo
                  </button>
                  <button
                    type="button"
                    className={attachMode === 'rbac' ? 'active' : ''}
                    onClick={() => {
                      if (!authRoles.length) addRoleRow()
                      setAttachMode('rbac')
                    }}
                  >
                    <LockIcon size={12} /> Tài khoản RBAC
                  </button>
                </div>

                {attachMode === 'docs' && (
                  <div className="secret-card-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>PRD (PDF / MD / OpenAPI · tối đa 10 MB)</span>
                      <input type="file" accept=".pdf,.md,.txt,.json,.yaml,.yml" onChange={e => void handleDocUpload(e)} disabled={uploadingDoc} style={{ width: 'auto', fontSize: 11.5 }} />
                    </div>
                    {uploadingDoc && <small style={{ fontSize: 11.5, color: 'var(--fg-secondary)' }}>Đang trích xuất nội dung file…</small>}
                    <textarea
                      rows={4}
                      placeholder="Hoặc dán PRD / OpenAPI…"
                      value={docsContext}
                      onChange={e => setDocsContext(e.target.value)}
                    />
                  </div>
                )}

                {attachMode === 'github' && (
                  <ChatGitHubPicker
                    token={token}
                    accountsVersion={githubAccountsVersion}
                    onOpenSettings={onOpenSettings}
                    busy={busy}
                    onBindRepo={({ repoUrl }) => {
                      setGithubRepoUrl(repoUrl)
                      setAttachOpen(false)
                    }}
                    onImportFiles={async ({ connectionId, repoFullName, branch, paths }) => {
                      const [owner, repo] = repoFullName.split('/')
                      setUploadingDoc(true)
                      setError('')
                      try {
                        const res = await api(`/integrations/github/connections/${connectionId}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/read-files`, {
                          token,
                          method: 'POST',
                          body: { ref: branch, paths },
                        })
                        if (res?.combinedText) {
                          setDocsContext(prev => (prev ? `${prev}\n\n${res.combinedText}` : res.combinedText))
                          setDocsMeta({ filename: `${repoFullName} (${paths.length} file)`, pageCount: paths.length, charCount: res.charCount || 0 })
                          setGithubRepoUrl(`https://github.com/${repoFullName}`)
                          setAttachOpen(false)
                        } else {
                          setError('Không đọc được nội dung các file đã chọn.')
                        }
                      } catch (err) {
                        setError(err.message)
                      } finally {
                        setUploadingDoc(false)
                      }
                    }}
                  />
                )}

                {attachMode === 'rbac' && (
                  <div className="secret-card-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Tài khoản RBAC</span>
                      <button type="button" className="btn btn-sm" onClick={addRoleRow}>+ Thêm vai trò</button>
                    </div>
                    {authRoles.map((r, idx) => (
                      <div key={idx} style={{ display: 'grid', gridTemplateColumns: '0.8fr 1.2fr 1fr 1fr auto', gap: 6, alignItems: 'center' }}>
                        <input placeholder="Vai trò" value={r.roleName} onChange={e => updateRole(idx, 'roleName', e.target.value)} />
                        <input placeholder="URL đăng nhập" value={r.loginUrl} onChange={e => updateRole(idx, 'loginUrl', e.target.value)} />
                        <input placeholder="Tài khoản" value={r.username} onChange={e => updateRole(idx, 'username', e.target.value)} />
                        <input type="password" placeholder="Mật khẩu" value={r.password} onChange={e => updateRole(idx, 'password', e.target.value)} />
                        <button type="button" className="btn btn-sm btn-danger" onClick={() => removeRole(idx)}>×</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* / Commands Popover */}
            {showSlashFromInput && (
              <div className="new-proj-slash-box" role="listbox" aria-label="Lệnh nhanh">
                {SLASH_COMMANDS.map(item => (
                  <button
                    key={item.cmd}
                    type="button"
                    className="slash-item"
                    disabled={!item.enabled}
                    onClick={() => {
                      setSlashOpen(false)
                      setPrompt('/setup Kiểm thử ứng dụng tại ')
                      focusComposer()
                    }}
                  >
                    <code>{item.cmd}</code>
                    <span>{item.desc}</span>
                  </button>
                ))}
              </div>
            )}

            {error && <div className="alert-bar error" role="alert"><span>{error}</span></div>}

            <div className="new-proj-toolbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className={`btn-icon ${attachOpen ? 'active' : ''}`}
                  title="Đính kèm Tài liệu PRD, GitHub Repo hoặc Tài khoản RBAC"
                  aria-label="Đính kèm ngữ cảnh"
                  onClick={() => {
                    setSlashOpen(false)
                    setAttachOpen(v => !v)
                  }}
                >
                  <PlusIcon size={15} />
                </button>
                <button
                  type="button"
                  className={`btn-icon ${showSlashFromInput ? 'active' : ''}`}
                  title="Lệnh nhanh (/)"
                  aria-label="Mở danh sách lệnh"
                  onClick={() => {
                    setAttachOpen(false)
                    setSlashOpen(v => !v)
                  }}
                >
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600 }}>/</span>
                </button>
                <span style={{ fontSize: 11.5, color: 'var(--fg-tertiary)', marginLeft: 4 }}>
                  Nhấn <code>+</code> để đính kèm PRD / GitHub / RBAC
                </span>
              </div>

              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={busy || !prompt.trim()}
                aria-label="Bắt đầu với Test Agent"
              >
                <SendIcon size={13} />
                <span>{busy ? 'Đang mở phiên…' : 'Gửi Agent'}</span>
              </button>
            </div>
          </form>

          {/* 3 Starter Cards ("Start from what you have") */}
          <div className="starter-section">
            <span className="block-label" style={{ marginBottom: 8 }}>Bắt đầu từ những gì bạn có</span>
            <div className="starter-cards-grid">
              <button
                type="button"
                className="starter-card"
                onClick={() => {
                  setPrompt('Kiểm thử ứng dụng web http://localhost:3000 với các luồng chính và kiểm tra bảo mật HTTP/CSP.')
                  focusComposer()
                }}
              >
                <div className="starter-card-preview">
                  <GlobeIcon size={14} />
                  <code>https://app.local</code>
                </div>
                <strong>Ứng dụng đang chạy</strong>
                <small>Dán địa chỉ web hoặc API đích</small>
              </button>

              <button
                type="button"
                className="starter-card"
                onClick={() => {
                  setAttachMode('docs')
                  setAttachOpen(true)
                  focusComposer()
                }}
              >
                <div className="starter-card-preview">
                  <FileTextIcon size={14} />
                  <code>PRD · OpenAPI</code>
                </div>
                <strong>Tài liệu &amp; Mã nguồn</strong>
                <small>Đính kèm PRD, OpenAPI hoặc GitHub</small>
              </button>

              <button
                type="button"
                className="starter-card"
                onClick={() => void submitPrompt('Xin chào, mình mới học kiểm thử. Quy trình hoạt động thế nào và mình cần chuẩn bị gì trước khi chạy test?')}
              >
                <div className="starter-card-preview">
                  <SparklesIcon size={14} />
                  <code>Hướng dẫn 1-1</code>
                </div>
                <strong>Mới học kiểm thử?</strong>
                <small>Hỏi Agent giải thích trước khi test</small>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Right Column: Fixed Document Panel (Always available before testing) */}
      {docsOpen && (
        <aside className="new-proj-docs-col" aria-label="Khung Tài liệu Cố định">
          <ProjectDocsPanel
            stage="NEW_ENTRY"
            onAskAgent={q => {
              setPrompt(q)
              focusComposer()
            }}
            onOpenFullDocs={onOpenDocs}
          />
        </aside>
      )}
    </div>
  )
}
