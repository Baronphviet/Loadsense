import { date } from '../api'
import {
  BookOpenIcon,
  FolderIcon,
  PlusIcon,
} from './Icons'

const STATUS_LABEL = {
  DRAFT: 'Bản nháp',
  ANALYZED: 'Đã khám phá',
  PLAN_PROPOSED: 'Chờ duyệt Plan',
  READY: 'Sẵn sàng',
}

export default function HomeView({
  projects = [],
  onNewProject,
  onOpenProject,
  onNavigate,
  onOpenDocs,
}) {
  const recentProjects = projects.slice(0, 6)

  return (
    <div className="home-stack">
      <section className="home-welcome-card">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 640 }}>
          <h1>Chào mừng đến với LoadSense</h1>
          <p>
            Không gian kiểm thử tự hành với AI QA Agent — phân tích yêu cầu, chạy trên trình duyệt thật và khoanh vùng lỗi gốc.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
            <button type="button" className="btn btn-primary" onClick={() => onNewProject?.()}>
              <PlusIcon size={15} />
              Dự án mới
            </button>
            <button type="button" className="btn" onClick={() => onNavigate?.('projects')}>
              <FolderIcon size={15} />
              Tất cả Dự án
            </button>
            <button type="button" className="btn" onClick={() => onOpenDocs?.('project-agent-quickstart')}>
              <BookOpenIcon size={15} />
              Tài liệu
            </button>
          </div>
        </div>
      </section>

      <section className="surface-card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="card-head" style={{ padding: '14px 18px', marginBottom: 0, borderBottom: '1px solid var(--border-hairline)' }}>
          <div>
            <h3>Dự án gần đây ({recentProjects.length})</h3>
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
                  <th>Pass Rate</th>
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
                        {p.baseUrl || 'Chưa gắn URL'}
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
            <p>Khởi tạo dự án đầu tiên để bắt đầu kiểm thử.</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onNewProject?.()} style={{ marginTop: 6 }}>
              <PlusIcon size={13} />
              Tạo dự án
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
