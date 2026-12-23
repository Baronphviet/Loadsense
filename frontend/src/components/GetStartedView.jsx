import { useState } from 'react'
import {
  BookOpenIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  GitBranchIcon,
  PlayIcon,
  PlusIcon,
} from './Icons'

export default function GetStartedView({
  projects = [],
  suites = [],
  onNewProject,
  onOpenProject,
  onOpenDocs,
}) {
  const firstWithUrl = projects.find(p => p.baseUrl && p.baseUrl.trim()) || projects[0] || null
  const firstWithPlan = projects.find(p => (p.committedCaseCount || 0) > 0 || (p.pendingProposalCount || 0) > 0) || firstWithUrl
  const firstWithRun = projects.find(p => (p.totalRuns || 0) > 0) || firstWithUrl

  const steps = [
    {
      id: 'create-project',
      num: 1,
      title: 'Tạo dự án kiểm thử đầu tiên',
      summary: 'Mở khung trò chuyện cùng Test Agent, xem Tài liệu hướng dẫn cố định bên cạnh và gắn URL ứng dụng của bạn.',
      done: projects.some(p => p.baseUrl && p.baseUrl.trim()),
      tips: [
        'Dán URL ứng dụng web hoặc API muốn kiểm thử (hoặc hỏi Agent trước ở chế độ Bản nháp).',
        'Đính kèm tài liệu PRD / OpenAPI nếu có để Agent hiểu quy tắc nghiệp vụ.',
        'Tùy chọn gắn GitHub Repo và tài khoản test RBAC qua nút +.',
      ],
      ctaLabel: projects.length > 0 && firstWithUrl ? 'Mở Dự án' : 'Tạo Dự án mới',
      onCta: () => (projects.length > 0 && firstWithUrl ? onOpenProject?.(firstWithUrl.id, 'setup') : onNewProject?.()),
    },
    {
      id: 'explore-plan',
      num: 2,
      title: 'Khám phá ứng dụng & Duyệt Kế hoạch Test',
      summary: 'Agent duyệt trình duyệt thật, tóm tắt màn hình và đề xuất Test Cases động để bạn kiểm tra từng bước trước khi chạy.',
      done: projects.some(p => (p.committedCaseCount || 0) > 0 || (p.pendingProposalCount || 0) > 0),
      tips: [
        'Kiểm tra tab Khám phá để xem các trang và biểu mẫu Agent đã phát hiện.',
        'Đọc các dòng kiểm chứng (Assertion) trong tab Kế hoạch và yêu cầu Agent thêm/bớt bằng chat.',
      ],
      ctaLabel: firstWithPlan ? 'Xem Kế hoạch' : 'Bắt đầu với Agent',
      onCta: () => (firstWithPlan ? onOpenProject?.(firstWithPlan.id, 'plan') : onNewProject?.()),
    },
    {
      id: 'first-run',
      num: 3,
      title: 'Chạy phiên kiểm thử đầu tiên',
      summary: 'Chỉ khi bạn xác nhận, Agent mới chạy Test Cases trên Chromium Pool, chụp bằng chứng và phân loại nguyên nhân lỗi.',
      done: suites.length > 0 || projects.some(p => (p.totalRuns || 0) > 0),
      tips: [
        'Theo dõi trực tiếp màn hình trình duyệt và từng bước thao tác trong tab Test Runs.',
        'Xem báo cáo tổng hợp chất lượng và Master Fix Prompt trong Insights.',
      ],
      ctaLabel: firstWithRun ? 'Mở Test Runs' : 'Tạo Dự án để chạy',
      onCta: () => (firstWithRun ? onOpenProject?.(firstWithRun.id, 'runs') : onNewProject?.()),
    },
    {
      id: 'attach-sources',
      num: 4,
      title: 'Bổ sung Nguồn ngữ cảnh (PRD / GitHub / RBAC)',
      summary: 'Cung cấp tài liệu đặc tả, kho mã nguồn hoặc nhiều vai trò đăng nhập để kiểm thử sâu phân quyền và nghiệp vụ.',
      done: projects.some(p => p.hasDocs || p.githubRepoUrl || (p.roleCount || 0) > 0),
      tips: [
        'Tải file PRD / OpenAPI (.md, .json, .yaml) vào mục Nguồn ngữ cảnh (Sources).',
        'Mật khẩu RBAC và GitHub PAT được mã hóa AES-256-GCM an toàn trên server.',
      ],
      ctaLabel: firstWithUrl ? 'Mở Nguồn ngữ cảnh' : 'Đọc Tài liệu hướng dẫn',
      onCta: () => (firstWithUrl ? onOpenProject?.(firstWithUrl.id, 'sources') : onOpenDocs?.('project-agent-quickstart')),
    },
  ]

  const completedCount = steps.filter(s => s.done).length
  const firstPending = steps.find(s => !s.done)?.id || steps[0].id
  const [expandedId, setExpandedId] = useState(firstPending)

  return (
    <div className="get-started-wrap">
      <div className="page-head">
        <div>
          <h1>Bắt đầu với LoadSense</h1>
          <p>Bốn bước cốt lõi để thiết lập dự án, tìm hiểu cùng Khung Tài liệu và chạy kiểm thử tự hành chuẩn TestSprite.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" onClick={() => onOpenDocs?.('project-agent-quickstart')}>
            <BookOpenIcon size={15} />
            Đọc Tài liệu
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onNewProject?.()}>
            <PlusIcon size={15} />
            Dự án mới
          </button>
        </div>
      </div>

      <section className="surface-card" style={{ padding: '14px 18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 8 }}>
          <strong style={{ fontSize: 13 }}>Tiến độ làm quen hệ thống</strong>
          <span className="mono-badge">{completedCount} / {steps.length} bước hoàn thành</span>
        </div>
        <div className="gs-progress-track" role="progressbar" aria-valuenow={completedCount} aria-valuemin={0} aria-valuemax={steps.length}>
          <div className="gs-progress-fill" style={{ width: `${(completedCount / steps.length) * 100}%` }} />
        </div>
      </section>

      <div className="gs-steps-list">
        {steps.map(step => {
          const isOpen = expandedId === step.id
          const StepIcon = step.num === 1 ? FileTextIcon : step.num === 2 ? GitBranchIcon : step.num === 3 ? PlayIcon : BookOpenIcon
          return (
            <section key={step.id} className={`gs-step-card ${isOpen ? 'expanded' : ''} ${step.done ? 'done' : ''}`}>
              <div className="gs-step-row">
                <div className="gs-step-num" aria-hidden="true">
                  {step.done ? <CheckCircleIcon size={16} /> : <span>{step.num}</span>}
                </div>

                <button
                  type="button"
                  className="gs-step-trigger"
                  onClick={() => setExpandedId(prev => (prev === step.id ? '' : step.id))}
                  aria-expanded={isOpen}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <StepIcon size={15} />
                    <strong>{step.title}</strong>
                    {step.done && <span className="diff-pill add">Hoàn thành</span>}
                  </div>
                  <p>{step.summary}</p>
                </button>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${!step.done && isOpen ? 'btn-primary' : ''}`}
                    onClick={step.onCta}
                  >
                    {step.ctaLabel}
                  </button>
                  <button
                    type="button"
                    className="btn-icon"
                    aria-label={isOpen ? 'Thu gọn' : 'Mở rộng'}
                    onClick={() => setExpandedId(prev => (prev === step.id ? '' : step.id))}
                  >
                    {isOpen ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                  </button>
                </div>
              </div>

              {isOpen && (
                <ol className="gs-step-tips">
                  {step.tips.map((tip, idx) => (
                    <li key={idx}>{tip}</li>
                  ))}
                </ol>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
