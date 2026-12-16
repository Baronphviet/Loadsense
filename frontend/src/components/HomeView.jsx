import { date } from '../api'
import {
  BookOpenIcon,
  CheckCircleIcon,
  FolderIcon,
  PlusIcon,
  SparklesIcon,
} from './Icons'

const STATUS_LABEL = {
  DRAFT: 'Bản nháp',
  ANALYZED: 'Đã khám phá',
  PLAN_PROPOSED: 'Chờ duyệt Plan',
  READY: 'Sẵn sàng',
}

export default function HomeView({
  projects = [],
  suites = [],
  onNewProject,
  onOpenProject,
  onNavigate,
  onOpenDocs,
}) {
  const completedSteps = [
    projects.some(p => p.baseUrl && p.baseUrl.trim()),
    projects.some(p => (p.committedCaseCount || 0) > 0 || (p.pendingProposalCount || 0) > 0),
    suites.length > 0 || projects.some(p => (p.totalRuns || 0) > 0),
    projects.some(p => p.hasDocs || p.githubRepoUrl || (p.roleCount || 0) > 0),
  ].filter(Boolean).length

  const recentProjects = projects.slice(0, 5)

  return (
    <div className="home-stack">
      <section className="home-welcome-card">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 640 }}>
          <span className="mono-badge" style={{ alignSelf: 'flex-start' }}>LOADSENSE · TEST AGENT WORKSPACE</span>
          <h1>Chào mừng đến với LoadSense</h1>
          <p>
            Kiểm thử tự hành kết hợp AI Test Agent, Khung Tài liệu Cố định song song và phân tích điểm nghẽn thông lượng.
            Agent lên kế hoạch, chạy trên trình duyệt thật và chỉ rõ nguyên nhân lỗi cho bạn.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
            <button type="button" className="btn btn-primary" onClick={() => onNewProject?.()}>
              <PlusIcon size={15} />
              Tạo Dự án mới
            </button>
            <button type="button" className="btn" onClick={() => onNavigate?.('projects')}>
              <FolderIcon size={15} />
              Xem Tất cả Dự án
            </button>
            <button type="button" className="btn" onClick={() => onOpenDocs?.('project-agent-quickstart')}>
              <BookOpenIcon size={15} />
              Tài liệu hướng dẫn
            </button>
          </div>
        </div>
      </section>

      <section className="surface-card">
        <div className="card-head" style={{ marginBottom: 10 }}>
          <div>
            <h3>Bắt đầu nhanh</h3>
            <p>{completedSteps} / 4 bước làm quen đã hoàn thành</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => onNavigate?.('get-started')}>
            Xem tất cả →
          </button>
        </div>
        <div className="gs-progress-track" style={{ marginBottom: 12 }}>
          <div className="gs-progress-fill" style={{ width: `${(completedSteps / 4) * 100}%` }} />
        </div>
        <div className="home-next-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <CheckCircleIcon size={16} />
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 13, display: 'block' }}>
                {completedSteps === 0 ? 'Tạo dự án kiểm thử đầu tiên cùng Test Agent' : 'Tiếp tục hoàn thiện quy trình kiểm thử tự hành'}
              </strong>
              <small style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>
                Mở khung trò chuyện Agent kèm Khung Tài liệu Cố định để tìm hiểu và hỏi đáp trước khi chạy.
              </small>
            </div>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onNewProject?.()}>
            <SparklesIcon size={13} />
            Bắt đầu ngay
          </button>
        </div>
      </section>

      <section className="surface-card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="card-head" style={{ padding: '14px 18px', marginBottom: 0, borderBottom: '1px solid var(--border-hairline)' }}>
          <div>
            <h3>Dự án gần đây ({recentProjects.length})</h3>
            <p>Mở lại dự án để tiếp tục trò chuyện với Agent hoặc xem kết quả Test Runs.</p>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-sm" onClick={() => onNavigate?.('projects')}>Xem tất cả</button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => onNewProject?.()}>
              <PlusIcon size={13} /> Mới
            </button>
          </div>
        </div>

        {recentProjects.length > 0 ? (
          <div className="table-scroll">
            <table className="mono-table">
              <thead>
                <tr>
                  <th>Tên Dự án</th>
                  <th>Trạng thái</th>
                  <th>Test Cases</th>
                  <th>Pass Rate gần nhất</th>
                  <th>Cập nhật</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {recentProjects.map(p => (
                  <tr key={p.id}>
                    <td>
                      <strong style={{ display: 'block' }}>{p.name}</strong>
                      <small style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--fg-tertiary)' }}>
                        {p.baseUrl || 'Chưa gắn URL (Bản nháp)'}
                      </small>
                    </td>
                    <td>
                      <span className="mono-badge subtle">{STATUS_LABEL[p.onboardingStatus] || p.onboardingStatus}</span>
                    </td>
                    <td className="mono-num">
                      {p.committedCaseCount || 0}
                      {p.pendingProposalCount > 0 && <span className="diff-pill add" style={{ marginLeft: 6 }}>+{p.pendingProposalCount}</span>}
                    </td>
                    <td className="mono-num">{p.latestPassRate != null ? `${p.latestPassRate}%` : '—'}</td>
                    <td style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>{date(p.updatedAt)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpenProject?.(p.id)}>
                        Mở Workspace
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-box" style={{ border: 0, padding: '36px 20px' }}>
            <FolderIcon size={24} />
            <strong>Chưa có dự án nào</strong>
            <p>Khởi tạo dự án đầu tiên để bắt đầu trò chuyện với AI Test Agent.</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onNewProject?.()} style={{ marginTop: 6 }}>
              <PlusIcon size={13} />
              Tạo Dự án đầu tiên
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
