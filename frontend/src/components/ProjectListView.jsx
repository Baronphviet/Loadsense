import { useState } from 'react'
import { api, date } from '../api'
import {
  BookOpenIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  LockIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
} from './Icons'

const ONBOARDING_LABELS = {
  DRAFT: 'Bản nháp',
  ANALYZED: 'Đã khám phá',
  PLAN_PROPOSED: 'Chờ duyệt Plan',
  READY: 'Sẵn sàng',
}

export default function ProjectListView({
  token,
  projects = [],
  onOpenProject,
  onNewProject,
  onOpenDocs,
  onProjectsChanged,
}) {
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const filtered = projects.filter(p =>
    `${p.name} ${p.baseUrl || ''} ${p.githubRepoUrl || ''}`.toLowerCase().includes(search.toLowerCase()),
  )

  async function deleteProject(id) {
    setBusy(true)
    setError('')
    try {
      await api(`/projects/${id}`, { token, method: 'DELETE' })
      onProjectsChanged?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="page-head">
        <div>
          <h1>Tất cả Dự án (Projects)</h1>
          <p>Quản lý từng ứng dụng kiểm thử cùng AI Test Agent, nguồn PRD/GitHub, RBAC Roles và lịch sử chạy.</p>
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
          <button type="button" className="btn btn-primary" onClick={() => onNewProject?.()}>
            <PlusIcon size={15} />
            Dự án mới
          </button>
        </div>
      </div>

      {error && (
        <div className="alert-bar error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button>
        </div>
      )}

      {filtered.length ? (
        <div className="projects-grid">
          {filtered.map(p => (
            <article key={p.id} className="project-card">
              <div className="project-card-head">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <h3>{p.name}</h3>
                  <span className="project-url">{p.baseUrl || 'Chưa gắn URL (Đang hỏi đáp Bản nháp)'}</span>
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
        <section className="empty-box" style={{ padding: '52px 24px', gap: 14 }}>
          <FolderIcon size={28} />
          <div style={{ maxWidth: 460 }}>
            <strong style={{ display: 'block', marginBottom: 4 }}>
              {search.trim() ? 'Không tìm thấy dự án khớp bộ lọc' : 'Tạo dự án đầu tiên của bạn'}
            </strong>
            <p style={{ fontSize: 13, color: 'var(--fg-secondary)' }}>
              Mở khung trò chuyện cùng AI Test Agent đặt cạnh Khung Tài liệu Cố định để tìm hiểu, dán URL và sinh Test Cases từng bước.
            </p>
          </div>
          <div className="empty-action-rows">
            <button type="button" className="empty-action-row" onClick={() => onNewProject?.()}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left' }}>
                <SparklesIcon size={16} />
                <div>
                  <strong style={{ fontSize: 13, display: 'block' }}>Bắt đầu cùng Test Agent</strong>
                  <small style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>Dán URL hoặc hỏi Agent trước khi tạo dự án</small>
                </div>
              </div>
              <span className="btn btn-primary btn-sm">Tạo mới</span>
            </button>
            {onOpenDocs && (
              <button type="button" className="empty-action-row" onClick={() => onOpenDocs('project-agent-quickstart')}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left' }}>
                  <BookOpenIcon size={16} />
                  <div>
                    <strong style={{ fontSize: 13, display: 'block' }}>Đọc tài liệu hướng dẫn</strong>
                    <small style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>Tìm hiểu quy trình Agent, PRD và Secret Card RBAC</small>
                  </div>
                </div>
                <span className="btn btn-sm">Mở Tài liệu</span>
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
