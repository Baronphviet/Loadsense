import { useEffect, useRef, useState } from 'react'
import { api, date } from '../api'

function EvidenceImage({ path, token, alt }) {
  const [source, setSource] = useState('')
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    let objectUrl
    api(path.slice('/api'.length), { token, blob: true, signal: controller.signal })
      .then(blob => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setSource(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setUnavailable(true)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [path, token])

  if (!path || unavailable) return <p>Không có ảnh chụp cho bằng chứng này.</p>
  if (!source) return <p>Đang tải ảnh chụp…</p>
  return <img src={source} alt={alt} style={{ maxWidth: '100%', borderRadius: 8 }} />
}

function RunEvidence({ run, token, showContext }) {
  return (
    <>
      <p>{run.detail || 'Đang chờ kết quả Playwright.'}</p>
      <dl>
        <dt>Trang kiểm thử</dt>
        <dd style={{ overflowWrap: 'anywhere' }}>{run.url}</dd>
        <dt>Điều kiện đạt</dt>
        <dd>{run.revision.expectedText}</dd>
        <dt>Revision đã duyệt</dt>
        <dd style={{ overflowWrap: 'anywhere' }}>{run.revision.id}</dd>
        <dt>Thời gian</dt>
        <dd>{date(run.startedAt)}{run.finishedAt && ` · ${run.durationMs} ms`}</dd>
        <dt>Điều hướng</dt>
        <dd>{run.httpStatus ? `HTTP ${run.httpStatus}` : 'Chưa nhận được phản hồi HTTP'}</dd>
      </dl>
      {run.observedText && <p style={{ whiteSpace: 'pre-wrap' }}>{run.observedText}</p>}
      {run.status !== 'RUNNING' && (
        <EvidenceImage key={run.id} path={run.screenshotPath} token={token} alt="Ảnh chụp khi chạy testcase" />
      )}
      <button type="button" className="btn btn-sm" onClick={showContext}>Xem Context của lần chạy</button>
    </>
  )
}

export default function ProjectBrowserChecks({ project, token }) {
  const endpoint = `/projects/${project.id}/browser-checks`
  const [contexts, setContexts] = useState([])
  const [revisions, setRevisions] = useState([])
  const [contextId, setContextId] = useState('')
  const [revisionId, setRevisionId] = useState('')
  const [previousRevisionId, setPreviousRevisionId] = useState(null)
  const [name, setName] = useState('')
  const [expectedText, setExpectedText] = useState('')
  const [history, setHistory] = useState({ items: [], hasMore: false })
  const [page, setPage] = useState(0)
  const [openRun, setOpenRun] = useState('')
  const [busy, setBusy] = useState('loading')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pendingRun = useRef(null)

  const context = contexts.find(item => item.id === contextId)
  const revision = revisions.find(item => item.id === revisionId)
  const currentTarget = project.baseUrl && project.environmentType !== 'PRODUCTION'

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      api(endpoint, { token, signal: controller.signal }),
      api(`${endpoint}/runs`, { token, signal: controller.signal }),
    ]).then(([workspace, loadedHistory]) => {
      setContexts(workspace.contexts)
      setRevisions(workspace.revisions)
      setContextId(workspace.contexts[0]?.id ?? '')
      setRevisionId(workspace.revisions[0]?.id ?? '')
      setHistory(loadedHistory)
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message)
    }).finally(() => {
      if (!controller.signal.aborted) setBusy('')
    })
    return () => controller.abort()
  }, [endpoint, token])

  async function perform(action, operation) {
    setBusy(action)
    setError('')
    setNotice('')
    try {
      await operation()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  function capture() {
    void perform('capture', async () => {
      const item = await api(`${endpoint}/contexts`, { token, method: 'POST' })
      setContexts(items => [item, ...items])
      setContextId(item.id)
      setNotice('Đã ghi nhận Context từ Playwright.')
    })
  }

  function saveRevision(event) {
    event.preventDefault()
    void perform('save', async () => {
      const item = await api(`${endpoint}/revisions`, {
        token, method: 'POST', body: { contextId, previousRevisionId, name: name.trim(), expectedText: expectedText.trim() },
      })
      setRevisions(items => [item, ...items])
      setRevisionId(item.id)
      setPreviousRevisionId(null)
      setName('')
      setExpectedText('')
      setNotice('Đã lưu bản nháp.')
    })
  }

  function approve() {
    void perform('approval', async () => {
      const item = await api(`${endpoint}/revisions/${revisionId}/approve`, { token, method: 'POST' })
      setRevisions(items => items.map(old => old.id === item.id ? item : old))
      setNotice('Đã duyệt revision.')
    })
  }

  function refreshHistory(nextPage, append = false) {
    return api(`${endpoint}/runs?page=${nextPage}`, { token }).then(result => {
      setHistory(old => ({
        hasMore: result.hasMore,
        items: append ? [...new Map([...old.items, ...result.items].map(item => [item.id, item])).values()] : result.items,
      }))
      setPage(nextPage)
    })
  }

  function run() {
    void perform('run', async () => {
      if (pendingRun.current?.revisionId !== revisionId) {
        pendingRun.current = { revisionId, requestId: crypto.randomUUID() }
      }
      const result = await api(`${endpoint}/runs`, { token, method: 'POST', body: pendingRun.current })
      pendingRun.current = null
      setHistory(old => ({ ...old, items: [result, ...old.items.filter(item => item.id !== result.id)] }))
      setOpenRun(result.id)
      await refreshHistory(0)
    })
  }

  function showContext(id) {
    void perform('context', async () => {
      if (!contexts.some(item => item.id === id)) {
        const item = await api(`${endpoint}/contexts/${id}`, { token })
        setContexts(items => [...items, item])
      }
      setContextId(id)
      setNotice('Đã chọn Context của revision.')
    })
  }

  return (
    <div className="tab-panel-stack">
      <h2>Kiểm thử trình duyệt</h2>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!currentTarget && <p>Cần cấu hình URL đích và môi trường thử nghiệm trong Thiết lập.</p>}

      <section className="surface-card" style={{ padding: 16 }} aria-labelledby="browser-context-heading">
        <h3 id="browser-context-heading">Context và bằng chứng</h3>
        <button type="button" className="btn btn-sm" disabled={!!busy || !currentTarget} onClick={capture}>
          {busy === 'capture' ? 'Đang ghi nhận…' : 'Ghi nhận trang'}
        </button>
        {contexts.length > 0 && (
          <>
            <label className="field">
              Context
              <select value={contextId} onChange={event => setContextId(event.target.value)}>
                {contexts.map(item => (
                  <option key={item.id} value={item.id}>{item.title || item.url} · {date(item.capturedAt)}</option>
                ))}
              </select>
            </label>
            {context && (
              <>
                <p style={{ overflowWrap: 'anywhere' }}>{context.url} · HTTP {context.httpStatus}</p>
                {context.observedText && <p style={{ whiteSpace: 'pre-wrap' }}>{context.observedText}</p>}
                <EvidenceImage key={context.id} path={context.screenshotPath} token={token} alt="Ảnh chụp bằng chứng Context" />
              </>
            )}
          </>
        )}
      </section>

      <section className="surface-card" style={{ padding: 16 }} aria-labelledby="browser-cases-heading">
        <h3 id="browser-cases-heading">Testcase</h3>
        <form className="tab-panel-stack" onSubmit={saveRevision}>
          <label className="field">
            Tên testcase
            <input value={name} onChange={event => setName(event.target.value)} required maxLength={150} />
          </label>
          <label className="field">
            Nội dung cần hiển thị trên trang
            <input value={expectedText} onChange={event => setExpectedText(event.target.value)} required maxLength={300} />
          </label>
          <div>
            <button className="btn btn-sm" disabled={!!busy || !contextId || !name.trim() || !expectedText.trim()}>
              {previousRevisionId ? 'Lưu revision mới' : 'Lưu bản nháp testcase'}
            </button>
            {previousRevisionId && (
              <button className="btn btn-sm" type="button" onClick={() => {
                setPreviousRevisionId(null)
                setName('')
                setExpectedText('')
              }}>Hủy chỉnh sửa</button>
            )}
          </div>
        </form>
        {revisions.length > 0 && revision && (
          <>
            <label className="field">
              Testcase revision
              <select value={revisionId} onChange={event => setRevisionId(event.target.value)}>
                {revisions.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.approvedAt ? 'Đã duyệt' : 'Bản nháp'} · {item.id.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            <p>Điều kiện đạt: {revision.expectedText}</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => showContext(revision.contextId)}>
                Xem Context của testcase
              </button>
              <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => {
                setPreviousRevisionId(revision.id)
                setName(revision.name)
                setExpectedText(revision.expectedText)
                showContext(revision.contextId)
              }}>Chỉnh sửa testcase</button>
              {!revision.approvedAt && (
                <button type="button" className="btn btn-sm" disabled={!!busy} onClick={approve}>Duyệt revision</button>
              )}
              <button type="button" className="btn btn-sm" disabled={!!busy || !revision.approvedAt || !currentTarget} onClick={run}>
                {busy === 'run' ? 'Đang chạy Playwright…' : 'Chạy Playwright'}
              </button>
            </div>
          </>
        )}
      </section>

      <section className="surface-card" style={{ padding: 16 }} aria-labelledby="browser-history-heading">
        <h3 id="browser-history-heading">Lịch sử chạy trình duyệt</h3>
        <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => perform('history', () => refreshHistory(0))}>
          Làm mới lịch sử
        </button>
        {!history.items.length && <p>Chưa có lần chạy testcase nào.</p>}
        {history.items.map(item => (
          <div key={item.id}>
            <button
              type="button"
              className="btn btn-sm"
              aria-expanded={openRun === item.id}
              onClick={() => setOpenRun(openRun === item.id ? '' : item.id)}
            >
              {item.status} · {item.revision.name} · {date(item.startedAt)}
            </button>
            {openRun === item.id && <RunEvidence key={item.id} run={item} token={token} showContext={() => showContext(item.revision.contextId)} />}
          </div>
        ))}
        {history.hasMore && (
          <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => perform('history', () => refreshHistory(page + 1, true))}>
            Xem các lần chạy trước
          </button>
        )}
      </section>
    </div>
  )
}
