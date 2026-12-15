import { useState } from 'react'
import { api } from '../api'
import {
  FileTextIcon,
  GitBranchIcon,
  GlobeIcon,
  LockIcon,
  PlusIcon,
  SparklesIcon,
} from './Icons'

const EXAMPLE_PROMPTS = [
  'Kiểm thử cổng web http://frontend/ với luồng đăng nhập, điều hướng và kiểm tra bảo mật HTTP/CSP',
  'Kiểm thử API http://core-engine:8080/demo/echo kiểm tra HTTP 400/500 và đo điểm nghẽn thông lượng',
]

export default function NewProjectWizard({ token, onCreated, onCancel }) {
  const [prompt, setPrompt] = useState('')
  const [projectType, setProjectType] = useState('UI')
  const [environmentType, setEnvironmentType] = useState('STAGING')
  const [baseUrl, setBaseUrl] = useState('')
  const [name, setName] = useState('')
  const [attachPanel, setAttachPanel] = useState(null) // null | 'github' | 'docs' | 'rbac'

  const [githubRepoUrl, setGithubRepoUrl] = useState('')
  const [githubBranch, setGithubBranch] = useState('')
  const [githubToken, setGithubToken] = useState('')
  const [docsContext, setDocsContext] = useState('')
  const [authRoles, setAuthRoles] = useState([])
  const [authorized, setAuthorized] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function handleDocUpload(e) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => setDocsContext(String(reader.result || '').slice(0, 22000))
    reader.readAsText(file)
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

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const validRoles = authRoles.filter(r => r.roleName.trim() && r.username.trim())
      const created = await api('/projects/conversational', {
        token,
        method: 'POST',
        body: {
          prompt: prompt.trim(),
          name: name.trim() || null,
          baseUrl: baseUrl.trim() || null,
          projectType,
          environmentType,
          githubRepoUrl: githubRepoUrl.trim() || null,
          githubBranch: githubBranch.trim() || null,
          githubToken: githubToken.trim() || null,
          docsContext: docsContext.trim() || null,
          authRoles: validRoles,
          authorizedTarget: authorized,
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

  const hasAttachmentsCount =
    (githubRepoUrl.trim() ? 1 : 0) +
    (docsContext.trim() ? 1 : 0) +
    authRoles.filter(r => r.roleName.trim() && r.username.trim()).length

  return (
    <div className="new-proj-wrap">
      <div className="new-proj-shell">
        <div className="new-proj-hero">
          <span className="mono-badge">NEW PROJECT · CONVERSATIONAL SETUP</span>
          <h1>Hôm nay chúng ta kiểm thử hệ thống nào?</h1>
          <p>
            Dán địa chỉ website (hoặc mô tả luồng nghiệp vụ). Đính kèm tài liệu PRD/OpenAPI (khuyên dùng), GitHub Repository và Tài khoản RBAC qua nút <strong>+</strong> để AI Agent làm rõ và lập kế hoạch chuẩn TestSprite.
          </p>
        </div>

        <form className="new-proj-composer" onSubmit={submit}>
          <div className="new-proj-pills-row">
            <div className="seg-tabs" role="group" aria-label="Loại dự án">
              <button type="button" className={projectType === 'UI' ? 'active' : ''} onClick={() => setProjectType('UI')}>
                UI (Web App)
              </button>
              <button type="button" className={projectType === 'API' ? 'active' : ''} onClick={() => setProjectType('API')}>
                API (Backend)
              </button>
            </div>

            <div className="seg-tabs" role="group" aria-label="Môi trường chạy">
              <button type="button" className={environmentType === 'STAGING' ? 'active' : ''} onClick={() => setEnvironmentType('STAGING')}>
                Staging / Local
              </button>
              <button type="button" className={environmentType === 'PRODUCTION' ? 'active' : ''} onClick={() => setEnvironmentType('PRODUCTION')}>
                Production (An toàn)
              </button>
            </div>
          </div>

          <textarea
            rows={3}
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            placeholder="Ví dụ: Kiểm thử hệ thống quản trị tại http://localhost:3000 gồm luồng đăng nhập, tạo đơn hàng và phân quyền Admin/Customer…"
            aria-label="Mô tả hoặc dán URL ứng dụng muốn kiểm thử"
          />

          <div className="new-proj-url-row">
            <div className="url-input-wrap" style={{ flex: 1.5 }}>
              <GlobeIcon size={15} />
              <input
                type="url"
                value={baseUrl}
                onChange={e => setBaseUrl(e.target.value)}
                placeholder="URL đích (bỏ trống nếu bạn đã dán URL ngay trong khung mô tả phía trên)"
                aria-label="URL website hoặc API đích"
              />
            </div>
            <input
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Tên Project (tự đặt từ URL nếu bỏ trống)"
              aria-label="Tên Project"
              style={{ flex: 1 }}
            />
          </div>

          <div className="new-proj-attach-bar">
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className={`btn btn-sm ${attachPanel === 'docs' ? 'btn-primary' : ''}`}
                onClick={() => setAttachPanel(p => (p === 'docs' ? null : 'docs'))}
              >
                <PlusIcon size={13} />
                <FileTextIcon size={13} />
                PRD / Tài liệu {docsContext.trim() ? '✓' : ''}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${attachPanel === 'github' ? 'btn-primary' : ''}`}
                onClick={() => setAttachPanel(p => (p === 'github' ? null : 'github'))}
              >
                <GitBranchIcon size={13} />
                GitHub Repo {githubRepoUrl.trim() ? '✓' : ''}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${attachPanel === 'rbac' ? 'btn-primary' : ''}`}
                onClick={() => {
                  if (!authRoles.length) addRoleRow()
                  setAttachPanel(p => (p === 'rbac' ? null : 'rbac'))
                }}
              >
                <LockIcon size={13} />
                Tài khoản RBAC {authRoles.filter(r => r.username.trim()).length > 0 ? `(${authRoles.filter(r => r.username.trim()).length})` : ''}
              </button>
              {hasAttachmentsCount > 0 && (
                <span className="mono-badge subtle">{hasAttachmentsCount} ngữ cảnh đính kèm</span>
              )}
            </div>
          </div>

          {attachPanel === 'docs' && (
            <div className="secret-card-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <strong style={{ fontSize: 12 }}>Tài liệu PRD / OpenAPI / Quy tắc nghiệp vụ (khuyên dùng)</strong>
                <input type="file" accept=".md,.txt,.json,.yaml,.yml" onChange={handleDocUpload} style={{ width: 'auto', fontSize: 11.5 }} />
              </div>
              <textarea
                rows={4}
                placeholder="Dán nội dung PRD, các yêu cầu chấp nhận (Acceptance Criteria), danh sách màn hình hoặc Swagger JSON…"
                value={docsContext}
                onChange={e => setDocsContext(e.target.value)}
              />
            </div>
          )}

          {attachPanel === 'github' && (
            <div className="secret-card-box">
              <strong style={{ fontSize: 12 }}>Kết nối Mã nguồn GitHub (Public hoặc Private PAT)</strong>
              <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 0.7fr', gap: 8 }}>
                <input
                  type="url"
                  placeholder="https://github.com/org/repo"
                  value={githubRepoUrl}
                  onChange={e => setGithubRepoUrl(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="Branch (mặc định main)"
                  value={githubBranch}
                  onChange={e => setGithubBranch(e.target.value)}
                />
              </div>
              <input
                type="password"
                placeholder="GitHub PAT (chỉ nhập nếu Private Repo — mã hóa AES-256-GCM)"
                value={githubToken}
                onChange={e => setGithubToken(e.target.value)}
              />
            </div>
          )}

          {attachPanel === 'rbac' && (
            <div className="secret-card-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12 }}>Secret Card · Tài khoản Đăng nhập &amp; Phân quyền RBAC</strong>
                <button type="button" className="btn btn-sm" onClick={addRoleRow}>+ Thêm vai trò</button>
              </div>
              {authRoles.map((r, idx) => (
                <div key={idx} style={{ display: 'grid', gridTemplateColumns: '0.8fr 1.2fr 1fr 1fr auto', gap: 6, alignItems: 'center' }}>
                  <input placeholder="Role (admin/user)" value={r.roleName} onChange={e => updateRole(idx, 'roleName', e.target.value)} />
                  <input placeholder="URL login (tùy chọn)" value={r.loginUrl} onChange={e => updateRole(idx, 'loginUrl', e.target.value)} />
                  <input placeholder="Email / Username" value={r.username} onChange={e => updateRole(idx, 'username', e.target.value)} />
                  <input type="password" placeholder="Mật khẩu" value={r.password} onChange={e => updateRole(idx, 'password', e.target.value)} />
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => removeRole(idx)}>×</button>
                </div>
              ))}
            </div>
          )}

          {error && <div className="alert-bar error" role="alert"><span>{error}</span></div>}

          <div className="new-proj-footer">
            <label className="check-inline" style={{ fontSize: 12 }}>
              <input type="checkbox" checked={authorized} onChange={e => setAuthorized(e.target.checked)} />
              <span>Tôi xác nhận có quyền hợp pháp kiểm thử ứng dụng &amp; kho mã nguồn này.</span>
            </label>

            <div style={{ display: 'flex', gap: 8 }}>
              {onCancel && (
                <button type="button" className="btn" onClick={onCancel}>Hủy</button>
              )}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || !authorized || (!prompt.trim() && !baseUrl.trim())}
              >
                <SparklesIcon size={14} />
                {busy ? 'Đang khởi tạo…' : 'Bắt đầu với AI Agent'}
              </button>
            </div>
          </div>
        </form>

        <div className="new-proj-examples">
          <span style={{ fontSize: 11.5, color: 'var(--fg-tertiary)', fontWeight: 500 }}>Thử nhanh với mẫu thực tế:</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            {EXAMPLE_PROMPTS.map(ex => (
              <button
                key={ex}
                type="button"
                className="preset-chip"
                onClick={() => setPrompt(ex)}
              >
                {ex}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
