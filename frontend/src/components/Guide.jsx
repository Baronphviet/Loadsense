import { useEffect, useMemo, useState } from 'react'
import helpData from '../data/helpArticles.json'
import { ArrowUpRightIcon, BookOpenIcon, ChevronRightIcon, CopyIcon, MessageSquareIcon, SearchIcon } from './Icons'
import './Guide.css'

function stripAccents(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
}

export default function Guide({ initialArticleId = null, onOpenChat }) {
  const categories = helpData.categories || []
  const articles = useMemo(() => helpData.articles || [], [])
  const articleMap = useMemo(() => new Map(articles.map(a => [a.id, a])), [articles])

  const [selectedId, setSelectedId] = useState(() => (
    initialArticleId && articleMap.has(initialArticleId) ? initialArticleId : (articles[0]?.id || '')
  ))
  const [query, setQuery] = useState('')
  const [copiedMsg, setCopiedMsg] = useState('')

  useEffect(() => {
    if (initialArticleId && articleMap.has(initialArticleId)) {
      setSelectedId(initialArticleId)
    }
  }, [initialArticleId, articleMap])

  const searchResults = useMemo(() => {
    const q = stripAccents(query.trim())
    if (!q) return []
    const terms = q.split(/\s+/).filter(Boolean)
    return articles
      .map(art => {
        const hay = stripAccents([
          art.title,
          art.summary,
          ...(art.keywords || []),
          ...(art.sampleQuestions || []),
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
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(item => item.art)
  }, [query, articles])

  const activeArticle = articleMap.get(selectedId) || articles[0]
  const activeCategory = categories.find(c => c.id === activeArticle?.category)

  function openArticle(id) {
    if (articleMap.has(id)) {
      setSelectedId(id)
      setQuery('')
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  function copyPrompt(text) {
    navigator.clipboard?.writeText(text)
    setCopiedMsg('Đã sao chép mẫu Prompt')
    setTimeout(() => setCopiedMsg(''), 2500)
  }

  return (
    <div className="help-center">
      <header className="help-hero">
        <div className="help-hero-top">
          <div>
            <span className="mono-badge">TRUNG TÂM HỖ TRỢ LOADSENSE</span>
            <h1>Hướng dẫn sử dụng &amp; Tra cứu nhanh</h1>
            <p>Tìm kiếm hướng dẫn chi tiết cho từng chức năng, liên kết câu hỏi tương tự hoặc hỏi trực tiếp Trợ lý Tài liệu AI.</p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => onOpenChat?.(activeArticle?.title)}>
            <MessageSquareIcon size={15} />
            Hỏi Trợ lý Tài liệu AI
          </button>
        </div>

        <div className="help-search-wrap">
          <div className="help-search-box">
            <SearchIcon size={16} />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Tìm kiếm bài hướng dẫn (ví dụ: 400 Bad Request, viết prompt UC, điểm nghẽn, localhost...)"
              aria-label="Tìm kiếm tài liệu hướng dẫn"
            />
          </div>

          {query.trim() && (
            <div className="help-search-dropdown" role="listbox" aria-label="Kết quả tìm kiếm tài liệu">
              {searchResults.length > 0 ? (
                searchResults.slice(0, 6).map(item => (
                  <button key={item.id} type="button" className="search-hit" onClick={() => openArticle(item.id)}>
                    <div>
                      <strong>{item.title}</strong>
                      <small>{item.summary}</small>
                    </div>
                    <ChevronRightIcon size={15} />
                  </button>
                ))
              ) : (
                <div className="search-empty">
                  <strong>Không tìm thấy bài viết khớp &ldquo;{query}&rdquo;</strong>
                  <p>Bạn có thể mở bài gợi ý bên dưới hoặc hỏi trực tiếp Trợ lý Tài liệu AI:</p>
                  <div className="search-suggestions">
                    {articles.slice(0, 3).map(a => (
                      <button key={a.id} type="button" className="preset-chip" onClick={() => openArticle(a.id)}>
                        {a.title}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      <div className="help-grid">
        {/* Left Sidebar: 6 Categories & 18 Articles */}
        <aside className="help-sidebar" aria-label="Danh mục tài liệu">
          {categories.map(cat => {
            const catArticles = articles.filter(a => a.category === cat.id)
            return (
              <div key={cat.id} className="help-cat-block">
                <span className="help-cat-title">{cat.title}</span>
                <div className="help-cat-links">
                  {catArticles.map(art => (
                    <button
                      key={art.id}
                      type="button"
                      className={`help-nav-item ${activeArticle?.id === art.id ? 'active' : ''}`}
                      onClick={() => openArticle(art.id)}
                    >
                      {art.title}
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
        </aside>

        {/* Center Reader */}
        {activeArticle && (
          <article className="help-article">
            <div className="article-meta">
              <span className="mono-badge">{activeCategory?.title || activeArticle.category}</span>
              <span className="mono-badge subtle">{activeArticle.readingTime}</span>
            </div>
            <h2>{activeArticle.title}</h2>
            <p className="article-summary">{activeArticle.summary}</p>
            {copiedMsg && <div className="alert-bar success">{copiedMsg}</div>}

            {activeArticle.sections?.map((sec, idx) => (
              <section key={idx} id={`help-sec-${idx}`} className="article-section">
                <h3>{sec.heading}</h3>
                <p>{sec.body}</p>
                {sec.steps?.length > 0 && (
                  <ol className="article-steps">
                    {sec.steps.map((st, sIdx) => <li key={sIdx}>{st}</li>)}
                  </ol>
                )}
                {sec.promptSample && (
                  <div className="prompt-sample-card">
                    <div className="prompt-sample-head">
                      <span>Mẫu Prompt tham khảo</span>
                      <button type="button" className="btn btn-sm" onClick={() => copyPrompt(sec.promptSample)}>
                        <CopyIcon size={12} />
                        Sao chép
                      </button>
                    </div>
                    <code>{sec.promptSample}</code>
                  </div>
                )}
                {sec.inlineLinks?.length > 0 && (
                  <div className="inline-doc-links">
                    {sec.inlineLinks.map(lnk => (
                      <button key={lnk.targetId} type="button" className="inline-doc-btn" onClick={() => openArticle(lnk.targetId)}>
                        <BookOpenIcon size={13} />
                        <span>{lnk.label}</span>
                        <ArrowUpRightIcon size={13} />
                      </button>
                    ))}
                  </div>
                )}
              </section>
            ))}

            {/* Related Questions (Câu hỏi tương tự) */}
            {activeArticle.relatedQuestions?.length > 0 && (
              <section className="related-questions-box" aria-label="Câu hỏi tương tự">
                <h3>Câu hỏi tương tự</h3>
                <p>Các chủ đề liên quan trực tiếp giúp bạn giải quyết bước tiếp theo:</p>
                <div className="related-q-list">
                  {activeArticle.relatedQuestions.map((rq, idx) => {
                    const targetArt = articleMap.get(rq.targetId)
                    return (
                      <button
                        key={idx}
                        type="button"
                        className="related-q-card"
                        onClick={() => openArticle(rq.targetId)}
                      >
                        <div>
                          <strong>{rq.question}</strong>
                          {targetArt && <small>Xem bài: {targetArt.title}</small>}
                        </div>
                        <ArrowUpRightIcon size={15} />
                      </button>
                    )
                  })}
                </div>
              </section>
            )}
          </article>
        )}

        {/* Right Sticky Aside */}
        {activeArticle && (
          <aside className="help-right-rail">
            <div className="surface-card" style={{ padding: 14 }}>
              <span className="block-label">Trong bài viết này</span>
              <ul className="toc-list">
                {activeArticle.sections?.map((sec, idx) => (
                  <li key={idx}>
                    <a
                      href={`#help-sec-${idx}`}
                      className="toc-link"
                      onClick={e => {
                        e.preventDefault()
                        document.getElementById(`help-sec-${idx}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                      }}
                    >
                      {sec.heading}
                    </a>
                  </li>
                ))}
                <li>Câu hỏi tương tự</li>
              </ul>
            </div>

            <div className="surface-card" style={{ padding: 14 }}>
              <span className="block-label">Cần giải đáp theo tình huống?</span>
              <p style={{ fontSize: 12, color: 'var(--fg-secondary)', marginBottom: 10 }}>
                Trợ lý AI được học trực tiếp trên toàn bộ tài liệu này sẽ hướng dẫn từng bước cho bạn.
              </p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ width: '100%' }}
                onClick={() => onOpenChat?.(`Giải thích thêm về: ${activeArticle.title}`)}
              >
                <MessageSquareIcon size={14} />
                Hỏi ngay với AI
              </button>
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}
