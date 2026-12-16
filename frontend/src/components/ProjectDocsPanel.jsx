import { useMemo, useState } from 'react'
import helpData from '../data/helpArticles.json'
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  ChevronRightIcon,
  CopyIcon,
  MessageSquareIcon,
  SearchIcon,
} from './Icons'

function stripAccents(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
}

const STAGE_GUIDES = {
  NEW_ENTRY: {
    badge: 'Bước 1 / 4 · Tìm hiểu & Khởi tạo',
    title: 'Bắt đầu với Test Agent (Chưa chạy ngay)',
    summary: 'Bạn có thể hỏi Agent về cách hoạt động trước, hoặc dán URL ứng dụng khi đã sẵn sàng. Không có bài kiểm thử nào tự chạy khi chưa có sự đồng ý của bạn.',
    checklist: [
      'Chuẩn bị URL ứng dụng cần kiểm thử (ví dụ http://localhost:3000 hoặc staging).',
      'Xác định đây là môi trường Staging/Local hay Production để Agent cẩn trọng dữ liệu.',
      'Nếu có tài liệu PRD, OpenAPI hoặc tài khoản đăng nhập test, bấm nút + trong ô chat để đính kèm.',
    ],
    askPrompts: [
      'Quy trình kiểm thử của LoadSense diễn ra qua những bước nào?',
      'Chạy test có làm thay đổi hoặc hỏng dữ liệu thật không?',
      'Tôi cần chuẩn bị gì trước khi dán URL vào Agent?',
    ],
    actionTab: null,
  },
  DRAFT_NO_URL: {
    badge: 'Bước 1 / 4 · Bản nháp (Draft)',
    title: 'Đang trò chuyện tìm hiểu trước khi gắn URL',
    summary: 'Dự án đang ở trạng thái Bản nháp. Hãy hỏi bất kỳ điều gì bạn chưa rõ ở khung chat bên trái, hoặc dán URL ứng dụng để Agent tạo đề xuất Thiết lập.',
    checklist: [
      'Chưa có trình duyệt hay kịch bản nào chạy ở bước này.',
      'Khi sẵn sàng, hãy dán URL ứng dụng vào khung chat hoặc mở tab Thiết lập.',
      'Đính kèm tài khoản RBAC qua nút + nếu ứng dụng yêu cầu đăng nhập.',
    ],
    askPrompts: [
      'Nếu website cần đăng nhập bằng tài khoản admin thì khai báo ở đâu?',
      'Sự khác nhau giữa kiểm thử UI và API là gì?',
      'Làm sao khoanh vùng Agent chỉ test đúng một chức năng?',
    ],
    actionTab: { id: 'setup', label: 'Mở tab Thiết lập' },
  },
  DRAFT_PROPOSED: {
    badge: 'Bước 2 / 4 · Chờ xác nhận Thiết lập',
    title: 'Rà soát thông số trước khi Khám phá',
    summary: 'Agent đã nhận diện URL đích nhưng chưa mở trình duyệt quét. Hãy kiểm tra loại hệ thống (UI/API) và môi trường ở tab Thiết lập trước khi bấm Tạo Dự án & Khám phá.',
    checklist: [
      'Kiểm tra lại URL đích trong tab Thiết lập đã đúng môi trường mong muốn chưa.',
      'Chọn Production (An toàn) nếu không muốn Agent tự động tạo/xóa dữ liệu mẫu.',
      'Bấm Tạo Dự án & Khám phá khi bạn đã sẵn sàng để Agent rà soát trang.',
    ],
    askPrompts: [
      'Khi bấm Tạo Dự án & Khám phá thì Agent sẽ làm những gì trên web?',
      'Tôi có thể sửa lại URL hoặc thêm tài liệu PRD sau khi tạo dự án không?',
    ],
    actionTab: { id: 'setup', label: 'Kiểm tra tab Thiết lập' },
  },
  ANALYZED: {
    badge: 'Bước 2 / 4 · Đã khám phá ứng dụng',
    title: 'Làm rõ yêu cầu trước khi Lập Kế hoạch',
    summary: 'Agent đã duyệt qua các màn hình và biểu mẫu. Bạn có thể xem lại ghi chú ở tab Khám phá hoặc trả lời các câu hỏi làm rõ để Agent sinh Test Case sát nhất.',
    checklist: [
      'Xem tab Khám phá để biết Agent đã phát hiện những trang và form nào.',
      'Trả lời thẻ Câu hỏi Làm rõ (hoặc bấm Bỏ qua & Lập kế hoạch luôn).',
    ],
    askPrompts: [
      'Agent đã nhìn thấy những màn hình và biểu mẫu nào trên ứng dụng của tôi?',
      'Gõ /plan sẽ tạo ra những loại Test Case gì?',
    ],
    actionTab: { id: 'exploration', label: 'Xem tab Khám phá' },
  },
  PLAN_PROPOSED: {
    badge: 'Bước 3 / 4 · Duyệt Kế hoạch Test',
    title: 'Kiểm tra & Hỏi về từng Test Case trước khi Chạy',
    summary: 'Mọi thay đổi đang nằm ở bản đề xuất (Plan Diff) và chưa được thực thi. Bạn có thể hỏi Agent giải thích từng bước kiểm chứng, bỏ tick ca không cần thiết, hoặc bấm Chỉ lưu để xem kỹ thêm.',
    checklist: [
      'Đọc mục Tiêu chí kiểm chứng (Assertion) của từng Test Case ở tab Kế hoạch.',
      'Bỏ chọn những Test Case bạn chưa muốn chạy hoặc chưa phù hợp.',
      'Chọn Chỉ lưu để đưa vào kho Test Cases, hoặc Áp dụng & Chạy khi đã ưng ý.',
    ],
    askPrompts: [
      'Giải thích giúp mình mục tiêu và các bước kiểm chứng trong Kế hoạch hiện tại?',
      'Có Test Case nào trong kế hoạch sẽ tạo hoặc xóa dữ liệu không?',
      'Thêm 1 test case kiểm tra trường hợp nhập dữ liệu rỗng hoặc sai định dạng',
    ],
    actionTab: { id: 'plan', label: 'Xem tab Kế hoạch' },
  },
  READY: {
    badge: 'Bước 4 / 4 · Sẵn sàng Thực thi',
    title: 'Chạy Test Cases & Theo dõi Trực tiếp',
    summary: 'Bộ Test Cases đã được lưu vào dự án. Bạn có thể chạy toàn bộ, chạy riêng từng ca chọn lọc ở Sources/Test Cases hoặc gõ /run trong khung chat.',
    checklist: [
      'Có thể bật Đo thông lượng & Dò điểm nghẽn để phát hiện API chậm khi chịu tải.',
      'Sau khi chạy xong, xem ảnh chụp từng bước ở Test Runs và tổng kết ở Insights.',
    ],
    askPrompts: [
      'Khi bấm chạy test thì có tốn nhiều thời gian không và xem trực tiếp ở đâu?',
      'Đo thông lượng & Dò điểm nghẽn (Knee Point) dùng để kiểm tra điều gì?',
    ],
    actionTab: { id: 'cases', label: 'Mở Test Cases' },
  },
  HAS_RUNS: {
    badge: 'Vận hành & Tối ưu · Đã có kết quả chạy',
    title: 'Đọc Báo cáo Lỗi, Phân biệt Bug & Fix Prompt',
    summary: 'Phiên kiểm thử đã hoàn tất. Hãy mở Test Runs hoặc Insights từ Sidebar để xem ảnh chụp lỗi, phân loại nguyên nhân gốc và sao chép Master Fix Prompt.',
    checklist: [
      'Phân biệt giữa App Bug (lỗi hệ thống thật) và kịch bản/selector cần chỉnh.',
      'Dùng lệnh /failures trong chat để Agent tóm tắt lỗi và đề xuất cách sửa.',
    ],
    askPrompts: [
      'Giải thích các lỗi trong phiên chạy gần nhất và lỗi nào là nghiêm trọng nhất?',
      'Làm sao chạy lại chỉ những Test Case bị thất bại?',
    ],
    actionTab: { id: 'runs', label: 'Mở Test Runs' },
  },
}

const TOPIC_GROUPS = [
  {
    id: 'agent-flow',
    label: 'Luồng Test Agent & Khởi tạo',
    articleIds: ['project-agent-quickstart', 'understanding-workspace', 'dynamic-plan-diff', 'rbac-secret-card'],
  },
  {
    id: 'scoping-auth',
    label: 'Viết Prompt, Đăng nhập & Bảo mật',
    articleIds: ['prompt-scoped-testing', 'testing-authenticated-pages', 'target-authorization', 'bot-protection-and-captcha'],
  },
  {
    id: 'reports-load',
    label: 'Đọc Kết quả, Lỗi & Điểm nghẽn',
    articleIds: ['ai-executive-report', 'http-errors-400-500', 'security-findings-guide', 'reading-knee-point'],
  },
]

export function resolveDocsStage(project) {
  if (!project) return 'NEW_ENTRY'
  if ((project.runs || []).length > 0) return 'HAS_RUNS'
  if ((project.proposedPlan || []).length > 0) return 'PLAN_PROPOSED'
  if ((project.committedCases || []).length > 0 || project.onboardingStatus === 'READY') return 'READY'
  if (project.onboardingStatus === 'ANALYZED') return 'ANALYZED'
  if (!project.baseUrl) return 'DRAFT_NO_URL'
  return 'DRAFT_PROPOSED'
}

export default function ProjectDocsPanel({
  stage = 'NEW_ENTRY',
  onAskAgent,
  onOpenFullDocs,
  onSelectTab,
}) {
  const articles = useMemo(() => helpData.articles || [], [])
  const articleMap = useMemo(() => new Map(articles.map(a => [a.id, a])), [articles])

  const [query, setQuery] = useState('')
  const [selectedArticleId, setSelectedArticleId] = useState(null)
  const [copiedMsg, setCopiedMsg] = useState('')

  const guide = STAGE_GUIDES[stage] || STAGE_GUIDES.NEW_ENTRY
  const activeArticle = selectedArticleId ? articleMap.get(selectedArticleId) : null

  const searchHits = useMemo(() => {
    const q = stripAccents(query.trim())
    if (!q) return []
    const terms = q.split(/\s+/).filter(Boolean)
    return articles
      .map(art => {
        const hay = stripAccents([
          art.title,
          art.summary,
          ...(art.keywords || []),
          ...(art.sections || []).map(s => `${s.heading} ${s.body} ${(s.steps || []).join(' ')}`),
        ].join(' '))
        const titleNorm = stripAccents(art.title)
        let score = 0
        for (const t of terms) {
          if (titleNorm.includes(t)) score += 4
          else if (hay.includes(t)) score += 1
        }
        return { art, score }
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(x => x.art)
  }, [query, articles])

  function copySample(text) {
    navigator.clipboard?.writeText(text)
    setCopiedMsg('Đã sao chép mẫu')
    setTimeout(() => setCopiedMsg(''), 2000)
  }

  return (
    <div className="docs-panel" aria-label="Khung Tài liệu Hướng dẫn Cố định">
      <div className="docs-panel-top">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <BookOpenIcon size={15} />
          <div style={{ minWidth: 0 }}>
            <strong style={{ fontSize: 13, display: 'block' }}>Tài liệu &amp; Hướng dẫn theo ngữ cảnh</strong>
            <small style={{ fontSize: 11, color: 'var(--fg-tertiary)', display: 'block' }}>
              Tìm hiểu và hỏi Agent ngay bên trái trước khi thực thi
            </small>
          </div>
        </div>
        {onOpenFullDocs && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onOpenFullDocs(activeArticle?.id || 'project-agent-quickstart')}
          >
            <span>Toàn trang</span>
            <ArrowUpRightIcon size={12} />
          </button>
        )}
      </div>

      {/* Contextual Stage Guide */}
      <section className="docs-stage-card">
        <div className="docs-stage-head">
          <span className="mono-badge">{guide.badge}</span>
          {guide.actionTab && onSelectTab && (
            <button type="button" className="btn btn-sm" onClick={() => onSelectTab(guide.actionTab.id)}>
              {guide.actionTab.label} →
            </button>
          )}
        </div>
        <h3>{guide.title}</h3>
        <p>{guide.summary}</p>
        <ul className="docs-checklist">
          {guide.checklist.map((item, idx) => (
            <li key={idx}>{item}</li>
          ))}
        </ul>

        {onAskAgent && guide.askPrompts?.length > 0 && (
          <div className="docs-ask-block">
            <span className="block-label" style={{ marginBottom: 4 }}>Hỏi Agent về bước này</span>
            <div className="docs-ask-chips">
              {guide.askPrompts.map(q => (
                <button
                  key={q}
                  type="button"
                  className="docs-ask-chip"
                  onClick={() => onAskAgent(q, false)}
                >
                  <MessageSquareIcon size={12} />
                  <span>{q}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Search Bar over Knowledge Base */}
      <div className="docs-search-row">
        <SearchIcon size={14} />
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Tra cứu nhanh tài liệu (ví dụ: RBAC, PRD, 400, điểm nghẽn…)"
          aria-label="Tra cứu nhanh tài liệu hướng dẫn"
        />
        {query && (
          <button type="button" className="btn btn-sm" onClick={() => setQuery('')}>
            Xóa
          </button>
        )}
      </div>

      {copiedMsg && <div className="alert-bar success" style={{ padding: '6px 10px', fontSize: 12 }}>{copiedMsg}</div>}

      {/* Inline Article Reader OR Categorized Reference List */}
      {activeArticle ? (
        <article className="docs-reader-card">
          <div className="docs-reader-bar">
            <button type="button" className="btn btn-sm" onClick={() => setSelectedArticleId(null)}>
              <ArrowLeftIcon size={13} />
              Danh mục
            </button>
            <span className="mono-badge subtle">{activeArticle.readingTime}</span>
          </div>
          <h4>{activeArticle.title}</h4>
          <p className="docs-reader-summary">{activeArticle.summary}</p>

          {(activeArticle.sections || []).map((sec, idx) => (
            <div key={idx} className="docs-reader-section">
              <strong>{sec.heading}</strong>
              <p>{sec.body}</p>
              {sec.steps?.length > 0 && (
                <ol>
                  {sec.steps.map((st, sIdx) => <li key={sIdx}>{st}</li>)}
                </ol>
              )}
              {sec.promptSample && (
                <div className="prompt-sample-card">
                  <div className="prompt-sample-head">
                    <span>Mẫu Prompt</span>
                    <button type="button" className="btn btn-sm" onClick={() => copySample(sec.promptSample)}>
                      <CopyIcon size={12} /> Sao chép
                    </button>
                  </div>
                  <code>{sec.promptSample}</code>
                </div>
              )}
            </div>
          ))}

          {onAskAgent && (
            <div className="docs-reader-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onAskAgent(`Giải thích giúp mình rõ hơn về: ${activeArticle.title}`, false)}
              >
                <MessageSquareIcon size={13} />
                Hỏi Agent về chủ đề này
              </button>
              {onOpenFullDocs && (
                <button type="button" className="btn btn-sm" onClick={() => onOpenFullDocs(activeArticle.id)}>
                  Mở toàn trang <ArrowUpRightIcon size={12} />
                </button>
              )}
            </div>
          )}
        </article>
      ) : query.trim() ? (
        <div className="docs-list-stack">
          <span className="block-label">Kết quả tìm kiếm ({searchHits.length})</span>
          {searchHits.length > 0 ? (
            searchHits.map(art => (
              <button
                key={art.id}
                type="button"
                className="docs-article-row"
                onClick={() => setSelectedArticleId(art.id)}
              >
                <div style={{ minWidth: 0, textAlign: 'left' }}>
                  <strong>{art.title}</strong>
                  <small>{art.summary}</small>
                </div>
                <ChevronRightIcon size={14} />
              </button>
            ))
          ) : (
            <div className="empty-box" style={{ padding: 20 }}>
              <strong>Không tìm thấy bài viết khớp &ldquo;{query}&rdquo;</strong>
              {onAskAgent && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  style={{ marginTop: 6 }}
                  onClick={() => onAskAgent(`Giải thích giúp mình về: ${query}`, false)}
                >
                  Hỏi thẳng Test Agent
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="docs-list-stack">
          {TOPIC_GROUPS.map(grp => (
            <div key={grp.id} className="docs-topic-group">
              <span className="block-label">{grp.label}</span>
              <div className="docs-topic-items">
                {grp.articleIds.map(id => {
                  const art = articleMap.get(id)
                  if (!art) return null
                  return (
                    <button
                      key={art.id}
                      type="button"
                      className="docs-article-row"
                      onClick={() => setSelectedArticleId(art.id)}
                    >
                      <div style={{ minWidth: 0, textAlign: 'left' }}>
                        <strong>{art.title}</strong>
                        <small>{art.summary}</small>
                      </div>
                      <ChevronRightIcon size={14} />
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
