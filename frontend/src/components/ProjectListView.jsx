import { useState } from 'react'
import { api, date } from '../api'
import {
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  GlobeIcon,
  LockIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
} from './Icons'

const ONBOARDING_LABELS = {
  DRAFT: 'Mới khởi tạo',
  ANALYZED: 'Đã khám phá & Hỏi làm rõ',
  PLAN_PROPOSED: 'Đã đề xuất Kế hoạch',
  READY: 'Sẵn sàng / Đã chạy',
}

export default function ProjectListView({
  token,
  projects = [],
  onOpenProject,
  onNewProject,
  onProjectsChanged,
}) {
  const [search, setSearch] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Creation form
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('http://localhost:8080/demo/echo')
  const [description, setDescription] = useState('')
  const [githubRepoUrl, setGithubRepoUrl] = useState('')
  const [githubBranch, setGithubBranch] = useState('')
  const [githubToken, setGithubToken] = useState('')
  const [docsContext, setDocsContext] = useState('')
  const [authorized, setAuthorized] = useState(true)

  const filtered = projects.filter(p =>
    `${p.name} ${p.baseUrl} ${p.githubRepoUrl || ''}`.toLowerCase().includes(search.toLowerCase()),
  )

  async function createProject(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const created = await api('/projects', {
        token,
        method: 'POST',
        body: {
          name: name.trim(),
          description: description.trim(),
          baseUrl: baseUrl.trim(),
          githubRepoUrl: githubRepoUrl.trim() || null,
          githubBranch: githubBranch.trim() || null,
          githubToken: githubToken.trim() || null,
          docsContext: docsContext.trim() || null,
          authRoles: [],
          authorizedTarget: authorized,
        },
      })
      setModalOpen(false)
      setName('')
      setDescription('')
      setGithubRepoUrl('')
      setGithubBranch('')
      setGithubToken('')
      setDocsContext('')
      onProjectsChanged?.()
      onOpenProject?.(created.id)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function deleteProject(id) {
    setBusy(true)
    try {
      await api(`/projects/${id}`, { token, method: 'DELETE' })
      onProjectsChanged?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function onFileSelect(e) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => setDocsContext(String(reader.result || '').slice(0, 22000))
    reader.readAsText(file)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="page-head">
        <div>
          <h1>Dự án Kiểm thử (Projects)</h1>
          <p>Quản lý từng ứng dụng chuẩn TestSprite: gom URL, GitHub Repo (Public/Private PAT), PRD/OpenAPI, RBAC Roles và toàn bộ hội thoại AI Agent.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="search"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Tìm dự án theo tên, URL, GitHub…"
            aria-label="Tìm kiếm dự án"
            style={{ width: 250 }}
          />
          <button type="button" className="btn btn-primary" onClick={() => (onNewProject ? onNewProject() : setModalOpen(true))}>
            <PlusIcon size={15} />
            Dự án mới với AI Agent
          </button>
        </div>
      </div>

      {error && <div className="alert-bar error" role="alert"><span>{error}</span><button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button></div>}

      {filtered.length ? (
        <div className="projects-grid">
          {filtered.map(p => (
            <article key={p.id} className="project-card">
              <div className="project-card-head">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <h3>{p.name}</h3>
                  <span className="project-url">{p.baseUrl}</span>
                </div>
                <span className="mono-badge">{ONBOARDING_LABELS[p.onboardingStatus] || p.onboardingStatus}</span>
              </div>

              {p.description && (
                <p style={{ fontSize: 12.5, color: 'var(--fg-secondary)' }}>{p.description}</p>
              )}

              <div className="project-badges">
                <span className="mono-badge subtle">{p.projectType || 'UI'} · {p.environmentType || 'STAGING'}</span>
                {p.committedCaseCount > 0 && (
                  <span className="mono-badge subtle">{p.committedCaseCount} Test Cases</span>
                )}
                {p.pendingProposalCount > 0 && (
                  <span className="diff-pill add">+{p.pendingProposalCount} chờ duyệt</span>
                )}
                {p.githubRepoUrl && (
                  <span className="mono-badge subtle">
                    <GitBranchIcon size={11} />
                    {p.hasGithubToken ? 'GitHub Private PAT' : 'GitHub Public'}
                  </span>
                )}
                {p.hasDocs && (
                  <span className="mono-badge subtle">
                    <FileTextIcon size={11} />
                    PRD / Docs
                  </span>
                )}
                <span className="mono-badge subtle">
                  <LockIcon size={11} />
                  {p.roleCount} Role RBAC
                </span>
              </div>

              <div className="project-stats">
                <div>
                  <span>Lần chạy (Runs)</span>
                  <strong>{p.totalRuns}</strong>
                </div>
                <div>
                  <span>Pass Rate gần nhất</span>
                  <strong>{p.latestPassRate != null ? `${p.latestPassRate}%` : '—'}</strong>
                </div>
                <div>
                  <span>Điểm AI Report</span>
                  <strong>{p.latestQualityScore != null ? `${p.latestQualityScore}/100` : '—'}</strong>
                </div>
              </div>

              <div className="project-card-actions">
                <small style={{ fontSize: 11, color: 'var(--fg-tertiary)' }}>Cập nhật {date(p.updatedAt)}</small>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenProject?.(p.id)}>
                    <SparklesIcon size={13} />
                    Mở Workspace
                  </button>
                  <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void deleteProject(p.id)} aria-label={`Xóa dự án ${p.name}`}>
                    <TrashIcon size={13} />
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <section className="empty-box" style={{ padding: '48px 20px' }}>
          <FolderIcon size={28} />
          <strong>Chưa có Project nào khớp</strong>
          <p>Khởi tạo Project đầu tiên để gắn URL, GitHub Repository, PRD và trò chuyện trực tiếp với AI Testing Agent.</p>
          <button type="button" className="btn btn-primary" onClick={() => (onNewProject ? onNewProject() : setModalOpen(true))} style={{ marginTop: 8 }}>
            <PlusIcon size={15} />
            Tạo Project đầu tiên
          </button>
        </section>
      )}

      {modalOpen && (
        <div className="modal-backdrop" onClick={() => setModalOpen(false)}>
          <section className="modal-card" role="dialog" aria-modal="true" aria-label="Tạo Project mới với AI Agent" onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h2 style={{ fontSize: 18 }}>Khởi tạo Project Kiểm thử mới</h2>
                <p style={{ fontSize: 12.5, color: 'var(--fg-secondary)' }}>Cung cấp URL mục tiêu cùng GitHub / Tài liệu (tùy chọn) để Agent hiểu ngữ cảnh trước khi kiểm thử.</p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setModalOpen(false)}>Đóng</button>
            </div>

            <form onSubmit={createProject} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label className="field-label">
                Tên Dự án
                <input required maxLength={160} placeholder="Ví dụ: Cổng Khách hàng LoadSense" value={name} onChange={e => setName(e.target.value)} />
              </label>

              <label className="field-label">
                URL Website / Staging đích
                <div className="url-input-wrap">
                  <GlobeIcon size={15} />
                  <input type="url" required maxLength={2048} value={baseUrl} onChange={e => setBaseUrl(e.target.value)} />
                </div>
              </label>

              <label className="field-label">
                Mô tả ngắn (tùy chọn)
                <input maxLength={2000} placeholder="Hệ thống đặt hàng có phân quyền Admin & Customer" value={description} onChange={e => setDescription(e.target.value)} />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 0.7fr', gap: 8 }}>
                <label className="field-label">
                  GitHub Repository URL (tùy chọn)
                  <input type="url" placeholder="https://github.com/org/repo" value={githubRepoUrl} onChange={e => setGithubRepoUrl(e.target.value)} />
                </label>
                <label className="field-label">
                  Branch
                  <input placeholder="main" value={githubBranch} onChange={e => setGithubBranch(e.target.value)} />
                </label>
              </div>

              <div className="secret-card-box">
                <span style={{ fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <LockIcon size={13} />
                  Secret Card · GitHub Personal Access Token (tùy chọn cho Repo Private)
                </span>
                <input
                  type="password"
                  placeholder="Bỏ trống nếu repo là Public; nhập ghp_... nếu Private (mã hóa AES-256-GCM)"
                  value={githubToken}
                  onChange={e => setGithubToken(e.target.value)}
                />
              </div>

              <label className="field-label">
                Tài liệu PRD / OpenAPI / Quy tắc nghiệp vụ (tùy chọn — hoặc tải file .md/.txt/.json/.yaml)
                <input type="file" accept=".md,.txt,.json,.yaml,.yml" onChange={onFileSelect} style={{ marginBottom: 4 }} />
                <textarea rows={4} placeholder="Dán yêu cầu sản phẩm, luồng đăng nhập, quy tắc phân quyền hoặc endpoint API…" value={docsContext} onChange={e => setDocsContext(e.target.value)} />
              </label>

              <label className="check-inline">
                <input type="checkbox" checked={authorized} onChange={e => setAuthorized(e.target.checked)} />
                <span>Tôi xác nhận có quyền hợp pháp để kiểm thử hệ thống &amp; kho mã nguồn này.</span>
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setModalOpen(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy || !authorized || !name.trim()}>
                  <SparklesIcon size={14} />
                  {busy ? 'Đang khởi tạo…' : 'Tạo Project & Mở AI Agent'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  )
}
