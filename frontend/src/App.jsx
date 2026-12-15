import { useCallback, useEffect, useState } from 'react'
import { api, date, number, statusLabels, terminal } from './api'
import useTheme from './useTheme'
import Auth from './components/Auth'
import Charts from './components/Charts'
import DocChatDrawer from './components/DocChatDrawer'
import Guide from './components/Guide'
import NewProjectWizard from './components/NewProjectWizard'
import ProjectListView from './components/ProjectListView'
import ProjectWorkspace from './components/ProjectWorkspace'
import TestSuiteView from './components/TestSuiteView'
import {
  BookOpenIcon,
  BrandMark,
  CheckCircleIcon,
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  GaugeIcon,
  GlobeIcon,
  HistoryIcon,
  LogOutIcon,
  MessageSquareIcon,
  MoonIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SlidersIcon,
  SparklesIcon,
  SunIcon,
  TrashIcon,
} from './components/Icons'
import { compareExecutions, parseAiAnalysis } from './reportModel'

const ROOT_PAGES = [
  ['projects', 'Tất cả Dự án', FolderIcon],
  ['history', 'Lịch sử Chạy', HistoryIcon],
  ['help', 'Trung tâm Hỗ trợ', BookOpenIcon],
]

const PROJECT_TABS = [
  ['setup', 'Thiết lập & Nguồn', SlidersIcon],
  ['exploration', 'Khám phá & Ghi chú', GlobeIcon],
  ['plan', 'Đề xuất Kế hoạch', SparklesIcon],
  ['cases', 'Test Cases', FileTextIcon],
  ['runs', 'Test Runs', PlayIcon],
  ['insights', 'Insights', GaugeIcon],
]

function readSession() {
  try {
    const value = JSON.parse(sessionStorage.getItem('loadsense-session'))
    return value?.token && new Date(value.expiresAt) > new Date() ? value : null
  } catch {
    return null
  }
}

export default function App() {
  const { theme, toggleTheme } = useTheme()
  const [session, setSession] = useState(readSession)
  const [page, setPage] = useState('projects')
  const [projects, setProjects] = useState([])
  const [activeProject, setActiveProject] = useState(null)
  const [projectTab, setProjectTab] = useState('setup')
  const [activeSuiteId, setActiveSuiteId] = useState(null)
  const [helpArticleId, setHelpArticleId] = useState(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [chatPrompt, setChatPrompt] = useState('')

  const [suites, setSuites] = useState([])
  const [executions, setExecutions] = useState([])
  const [selectedExecId, setSelectedExecId] = useState(null)
  const [selectedExecMetrics, setSelectedExecMetrics] = useState([])
  const [selectedExecReport, setSelectedExecReport] = useState(null)

  const [capabilities, setCapabilities] = useState(null)
  const [settings, setSettings] = useState(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [historySearch, setHistorySearch] = useState('')
  const [compareBaseId, setCompareBaseId] = useState('')
  const [compareCurrId, setCompareCurrId] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const logout = useCallback(() => {
    sessionStorage.removeItem('loadsense-session')
    setSession(null)
    setProjects([])
    setActiveProject(null)
    setSuites([])
    setExecutions([])
    setCapabilities(null)
    setSettings(null)
    setSettingsOpen(false)
    setPage('projects')
  }, [])

  useEffect(() => {
    window.addEventListener('loadsense:expired', logout)
    return () => window.removeEventListener('loadsense:expired', logout)
  }, [logout])

  // Ctrl+K / Cmd+K shortcut to open Help Docs AI Assistant
  useEffect(() => {
    const onKey = e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setChatOpen(prev => !prev)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const refresh = useCallback(async () => {
    if (!session) return
    setLoading(true)
    try {
      const [pList, sList, eList, caps, sett] = await Promise.all([
        api('/projects', { token: session.token }).catch(() => []),
        api('/suites', { token: session.token }),
        api('/executions', { token: session.token }),
        api('/capabilities', { token: session.token }),
        api('/settings', { token: session.token }),
      ])
      setProjects(pList || [])
      setSuites(sList)
      setExecutions(eList)
      setCapabilities(caps)
      setSettings(sett)
      setSelectedExecId(prev => prev || eList[0]?.id || null)
      setError('')
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [session])

  const openProjectWorkspace = useCallback(async (projectId, targetTab = null, runId = null) => {
    if (!session || !projectId) return
    try {
      const proj = await api(`/projects/${projectId}`, { token: session.token })
      setActiveProject(proj)
      setActiveSuiteId(runId || proj.runs?.[0]?.id || null)
      if (targetTab) {
        setProjectTab(targetTab)
      } else if (proj.proposedPlan?.length) {
        setProjectTab('plan')
      } else if (proj.runs?.length) {
        setProjectTab('runs')
      } else if (proj.committedCases?.length) {
        setProjectTab('cases')
      } else {
        setProjectTab('setup')
      }
      setPage('project-workspace')
    } catch (e) {
      setError(e.message)
    }
  }, [session])

  async function switchProjectSession(sessionId) {
    if (!session || !activeProject?.id) return
    try {
      const updated = await api(`/projects/${activeProject.id}/sessions/${sessionId}`, { token: session.token, method: 'PUT', body: {} })
      setActiveProject(updated)
    } catch (e) {
      setError(e.message)
    }
  }

  async function createNewProjectSession() {
    if (!session || !activeProject?.id) return
    try {
      const updated = await api(`/projects/${activeProject.id}/sessions/new`, { token: session.token, method: 'POST', body: {} })
      setActiveProject(updated)
    } catch (e) {
      setError(e.message)
    }
  }

  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    if (!session || !selectedExecId || page !== 'history') return
    let active = true
    Promise.all([
      api(`/executions/${selectedExecId}/metrics`, { token: session.token }),
      api(`/executions/${selectedExecId}/report`, { token: session.token }).catch(() => null),
    ]).then(([m, r]) => {
      if (!active) return
      setSelectedExecMetrics(m || [])
      setSelectedExecReport(r)
    }).catch(() => {})
    return () => { active = false }
  }, [session, selectedExecId, page])

  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(''), 4500)
      return () => clearTimeout(t)
    }
  }, [notice])

  async function saveSettings(input) {
    setBusy(true)
    try {
      const updated = await api('/settings', { token: session.token, method: 'PUT', body: input })
      setSettings(updated)
      setSettingsOpen(false)
      setNotice('Đã lưu cài đặt bảo vệ hệ thống.')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function exportSuiteJson(suiteId) {
    try {
      const detail = await api(`/suites/${suiteId}`, { token: session.token })
      const blob = new Blob([JSON.stringify(detail, null, 2)], { type: 'application/json;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `loadsense-report-${suiteId.slice(0, 8)}.json`
      a.click()
      URL.revokeObjectURL(url)
      setNotice('Đã tải xuống báo cáo bằng chứng JSON.')
    } catch (e) {
      setError(e.message)
    }
  }

  async function deleteSuiteHistory(id) {
    setBusy(true)
    try {
      await api(`/suites/${id}`, { token: session.token, method: 'DELETE' })
      setSuites(prev => prev.filter(s => s.id !== id))
      setNotice('Đã xóa bản ghi kiểm thử.')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function exportExecCsv(id) {
    try {
      const text = await api(`/executions/${id}/metrics.csv`, { token: session.token, raw: true })
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8;' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `loadsense-metrics-${id.slice(0, 8)}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } catch (e) {
      setError(e.message)
    }
  }

  if (!session) {
    return (
      <Auth
        theme={theme}
        onToggleTheme={toggleTheme}
        onAuth={val => {
          sessionStorage.setItem('loadsense-session', JSON.stringify(val))
          setSession(val)
          setError('')
        }}
      />
    )
  }

  const activeNavLabel =
    page === 'new-project'
      ? 'Dự án mới'
      : page === 'project-workspace' && activeProject
        ? `${activeProject.name} · ${PROJECT_TABS.find(t => t[0] === projectTab)?.[1] || ''}`
        : ROOT_PAGES.find(p => p[0] === page)?.[1] || 'Tất cả Dự án'
  const filteredSuites = suites.filter(s =>
    `${s.name} ${s.targetUrl} ${s.promptScope || ''}`.toLowerCase().includes(historySearch.toLowerCase()),
  )
  const selectedExec = executions.find(e => e.id === selectedExecId) || null
  const parsedAiReport = selectedExecReport ? parseAiAnalysis(selectedExecReport.summary) : null

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a
          className="brand-link"
          href="#projects"
          onClick={e => {
            e.preventDefault()
            setActiveProject(null)
            setPage('projects')
          }}
        >
          <span className="brand-box"><BrandMark size={16} /></span>
          <span>LoadSense</span>
        </a>

        {page === 'project-workspace' && activeProject ? (
          <>
            <button
              type="button"
              className="btn btn-sm"
              style={{ justifyContent: 'flex-start', marginBottom: 4 }}
              onClick={() => {
                setActiveProject(null)
                setPage('projects')
              }}
            >
              ← Tất cả Dự án
            </button>

            <div className="sidebar-proj-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'center' }}>
                <strong style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeProject.name}
                </strong>
                <span className="mono-badge subtle" style={{ fontSize: 10 }}>
                  {activeProject.onboardingStatus === 'DRAFT' ? 'Draft' : activeProject.projectType || 'UI'}
                </span>
              </div>
              <small style={{ fontSize: 10.5, fontFamily: 'var(--font-mono)', color: 'var(--fg-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activeProject.baseUrl}
              </small>
            </div>

            <span className="nav-section-label">Quy trình Kiểm thử</span>
            <nav className="nav-list" aria-label="Phân hệ Dự án">
              {PROJECT_TABS.map(([id, label, IconComp]) => {
                const proposedCnt = (activeProject.proposedPlan || []).reduce((s, g) => s + (g.testCases?.length || 0), 0)
                const committedCnt = (activeProject.committedCases || []).reduce((s, g) => s + (g.testCases?.length || 0), 0)
                const badge =
                  id === 'plan' && proposedCnt > 0
                    ? `+${proposedCnt}`
                    : id === 'cases' && committedCnt > 0
                      ? committedCnt
                      : id === 'runs' && activeProject.runs?.length
                        ? activeProject.runs.length
                        : null
                return (
                  <button
                    key={id}
                    type="button"
                    className={`nav-btn ${projectTab === id ? 'active' : ''}`}
                    onClick={() => setProjectTab(id)}
                  >
                    <IconComp size={15} />
                    <span style={{ flex: 1, textAlign: 'left' }}>{label}</span>
                    {badge != null && <span className="mono-count">{badge}</span>}
                  </button>
                )
              })}
            </nav>

            <div className="sidebar-sessions">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span className="nav-section-label" style={{ padding: 0 }}>Phiên Agent</span>
                <button type="button" className="btn btn-sm" style={{ padding: '2px 7px', fontSize: 11 }} onClick={() => void createNewProjectSession()}>
                  + Mới
                </button>
              </div>
              {(activeProject.sessions || []).slice(-4).map(sess => (
                <button
                  key={sess.sessionId}
                  type="button"
                  className={`sidebar-mini-link ${activeProject.activeSessionId === sess.sessionId ? 'active' : ''}`}
                  onClick={() => void switchProjectSession(sess.sessionId)}
                >
                  <MessageSquareIcon size={12} />
                  <span>{sess.title}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => {
                setActiveProject(null)
                setPage('new-project')
              }}
            >
              <PlusIcon size={15} />
              Dự án mới
            </button>

            <span className="nav-section-label">Không gian làm việc</span>
            <nav className="nav-list" aria-label="Điều hướng chính">
              {ROOT_PAGES.map(([id, label, IconComp]) => (
                <button
                  key={id}
                  type="button"
                  className={`nav-btn ${page === id ? 'active' : ''}`}
                  onClick={() => setPage(id)}
                >
                  <IconComp size={16} />
                  <span>{label}</span>
                </button>
              ))}
            </nav>

            {projects.length > 0 && (
              <div className="sidebar-sessions">
                <span className="nav-section-label" style={{ padding: '0 4px 4px' }}>Dự án gần đây</span>
                {projects.slice(0, 6).map(p => (
                  <button
                    key={p.id}
                    type="button"
                    className="sidebar-mini-link"
                    onClick={() => void openProjectWorkspace(p.id)}
                  >
                    <CheckCircleIcon size={12} />
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        <div className="sidebar-footer">
          <div className="engine-status">
            <span className={`dot-live ${capabilities ? '' : 'warn'}`} />
            <span>{capabilities ? 'Core Engine & Agent sẵn sàng' : 'Đang kết nối…'}</span>
          </div>
          <div className="user-card">
            <span className="avatar-mono">{session.username.slice(0, 2).toUpperCase()}</span>
            <div className="user-meta">
              <strong>{session.username}</strong>
              <small>Workspace cá nhân</small>
            </div>
            <button type="button" className="btn-icon" onClick={logout} title="Đăng xuất" aria-label="Đăng xuất">
              <LogOutIcon size={14} />
            </button>
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb-bar">
            <span className="breadcrumb-muted">LoadSense</span>
            <span className="breadcrumb-muted">/</span>
            <strong>{activeNavLabel}</strong>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setChatPrompt('')
                setChatOpen(true)
              }}
            >
              <MessageSquareIcon size={14} />
              <span>Trợ lý Tài liệu</span>
              <span className="kbd-hint">Ctrl+K</span>
            </button>

            <button
              type="button"
              className="btn btn-sm"
              onClick={toggleTheme}
              aria-label="Chuyển đổi Sáng hoặc Tối"
              title={theme === 'light' ? 'Chuyển sang Chế độ Tối' : 'Chuyển sang Chế độ Sáng'}
            >
              {theme === 'light' ? <MoonIcon size={14} /> : <SunIcon size={14} />}
              <span>{theme === 'light' ? 'Tối' : 'Sáng'}</span>
            </button>

            <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>
              <SlidersIcon size={14} />
              <span>Cài đặt</span>
            </button>

            <button type="button" className="btn-icon" onClick={refresh} disabled={loading} title="Làm mới" aria-label="Làm mới dữ liệu">
              <RefreshIcon size={14} />
            </button>
          </div>
        </header>

        <div className="page-content">
          {error && <div className="alert-bar error" role="alert"><span>{error}</span><button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button></div>}
          {notice && <div className="alert-bar success" role="status"><span>{notice}</span></div>}

          {page === 'projects' && (
            <ProjectListView
              token={session.token}
              projects={projects}
              onProjectsChanged={refresh}
              onNewProject={() => setPage('new-project')}
              onOpenProject={id => void openProjectWorkspace(id)}
            />
          )}

          {page === 'new-project' && (
            <NewProjectWizard
              token={session.token}
              onCancel={() => setPage('projects')}
              onCreated={created => {
                setActiveProject(created)
                setProjectTab('setup')
                setPage('project-workspace')
                void refresh()
              }}
            />
          )}

          {page === 'project-workspace' && activeProject && (
            <ProjectWorkspace
              key={activeProject.id}
              token={session.token}
              theme={theme}
              project={activeProject}
              activeTab={projectTab}
              onTabChange={setProjectTab}
              initialRunId={activeSuiteId}
              onProjectUpdated={updated => {
                setActiveProject(updated)
                void refresh()
              }}
              onBackToProjects={() => {
                setActiveProject(null)
                setPage('projects')
              }}
            />
          )}

          {page === 'studio' && (
            <TestSuiteView
              token={session.token}
              theme={theme}
              selectedSuiteId={activeSuiteId}
              onSuiteIdChange={setActiveSuiteId}
              activeProject={activeProject}
              onProjectUpdated={updated => {
                setActiveProject(updated)
                void refresh()
              }}
              onBackToProjects={() => setPage('projects')}
            />
          )}

          {page === 'history' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div className="page-head">
                <div>
                  <h1>Lịch sử &amp; Báo cáo</h1>
                  <p>Xem lại các phiên Kiểm thử Tự hành, tải báo cáo bằng chứng và đối chiếu hiệu năng.</p>
                </div>
                <input
                  type="search"
                  value={historySearch}
                  onChange={e => setHistorySearch(e.target.value)}
                  placeholder="Tìm theo tên, URL hoặc Prompt…"
                  aria-label="Tìm lịch sử kiểm thử"
                  style={{ maxWidth: 320 }}
                />
              </div>

              <section className="surface-card" style={{ padding: 0, overflow: 'hidden' }}>
                <div className="card-head" style={{ padding: '14px 18px', marginBottom: 0, borderBottom: '1px solid var(--border-hairline)' }}>
                  <div>
                    <h3>Các phiên Kiểm thử Tự hành ({filteredSuites.length})</h3>
                    <p>Bấm mở phiên để xem lại toàn bộ ảnh chụp từng bước, bằng chứng lỗ hổng và biểu đồ điểm nghẽn.</p>
                  </div>
                </div>
                <div className="table-scroll">
                  <table className="mono-table">
                    <thead>
                      <tr>
                        <th>Mục tiêu &amp; Phạm vi</th>
                        <th>Trạng thái</th>
                        <th>Test Cases</th>
                        <th>Phát hiện</th>
                        <th>Đo thông lượng</th>
                        <th>Cập nhật</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {filteredSuites.map(s => (
                        <tr key={s.id}>
                          <td>
                            <strong style={{ display: 'block' }}>{s.name}</strong>
                            <small style={{ color: 'var(--fg-tertiary)', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{s.targetUrl}</small>
                            {s.promptScope && (
                              <small style={{ display: 'block', color: 'var(--fg-secondary)', marginTop: 2 }}>
                                Prompt: {s.promptScope.slice(0, 75)}{s.promptScope.length > 75 ? '…' : ''}
                              </small>
                            )}
                          </td>
                          <td><span className={`status-pill ${String(s.runStatus || 'IDLE').toLowerCase()}`}>{statusLabels[s.runStatus] || s.runStatus}</span></td>
                          <td className="mono-num">{s.passedCases}/{s.totalCases} đạt ({s.failedCases} lỗi)</td>
                          <td className="mono-num">{s.totalFindings ?? 0} vấn đề ({s.criticalFindings ?? 0} nghiêm trọng)</td>
                          <td>{s.loadProbeEnabled ? <span className="mono-badge">{s.loadProbeLevel || 'STANDARD'}</span> : <span style={{ color: 'var(--fg-tertiary)' }}>Không bật</span>}</td>
                          <td style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>{date(s.updatedAt)}</td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                onClick={() => {
                                  if (s.projectId) {
                                    void openProjectWorkspace(s.projectId, 'runs', s.id)
                                  } else {
                                    setActiveSuiteId(s.id)
                                    setPage('studio')
                                  }
                                }}
                              >
                                Mở Studio
                              </button>
                              <button type="button" className="btn btn-sm" onClick={() => exportSuiteJson(s.id)} title="Tải báo cáo JSON">
                                <DownloadIcon size={13} />
                              </button>
                              <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => deleteSuiteHistory(s.id)} title="Xóa bản ghi">
                                <TrashIcon size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!filteredSuites.length && (
                  <div className="empty-box" style={{ border: 0 }}>
                    <strong>Chưa có lịch sử kiểm thử tự hành</strong>
                    <p>Hãy chạy phiên kiểm thử đầu tiên tại mục Kiểm thử Tự hành.</p>
                  </div>
                )}
              </section>

              {executions.length >= 2 && (
                <ComparePanel
                  executions={executions}
                  baseId={compareBaseId}
                  currId={compareCurrId}
                  onBaseChange={setCompareBaseId}
                  onCurrChange={setCompareCurrId}
                />
              )}

              {executions.length > 0 && (
                <section className="surface-card" style={{ padding: 0, overflow: 'hidden' }}>
                  <div className="card-head" style={{ padding: '14px 18px', marginBottom: 0, borderBottom: '1px solid var(--border-hairline)' }}>
                    <div>
                      <h3>Lịch sử Đo tải Chuyên sâu ({executions.length})</h3>
                      <p>Chọn một lần chạy để xem biểu đồ p95/p99 và xuất CSV.</p>
                    </div>
                  </div>
                  <div className="table-scroll">
                    <table className="mono-table">
                      <thead>
                        <tr>
                          <th>Bài đo</th>
                          <th>Trạng thái</th>
                          <th>Requests</th>
                          <th>Throughput</th>
                          <th>p95 / p99</th>
                          <th>Lỗi</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {executions.map(e => (
                          <tr key={e.id}>
                            <td>
                              <strong>{e.name}</strong>
                              <small style={{ display: 'block', color: 'var(--fg-tertiary)', fontFamily: 'var(--font-mono)', fontSize: 11 }}>{e.httpMethod} {e.targetUrl}</small>
                            </td>
                            <td><span className={`status-pill ${String(e.status).toLowerCase()}`}>{statusLabels[e.status] || e.status}</span></td>
                            <td className="mono-num">{number(e.totalRequests)}</td>
                            <td className="mono-num">{number(e.throughput, 1)} rps</td>
                            <td className="mono-num">{number(e.p95LatencyMs)} / {number(e.p99LatencyMs)} ms</td>
                            <td className="mono-num">{number(e.errorRate, 2)}%</td>
                            <td>
                              <div style={{ display: 'flex', gap: 6 }}>
                                <button type="button" className="btn btn-sm" onClick={() => setSelectedExecId(e.id)}>Xem biểu đồ</button>
                                <button type="button" className="btn btn-sm" onClick={() => exportExecCsv(e.id)} disabled={!terminal(e.status)}>CSV</button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {selectedExec && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <Charts metrics={selectedExecMetrics} theme={theme} />
                  {parsedAiReport && (
                    <section className="surface-card">
                      <h3>Tóm tắt đánh giá</h3>
                      <p style={{ fontSize: 13, color: 'var(--fg-secondary)', marginTop: 6 }}>{parsedAiReport.summary}</p>
                      {parsedAiReport.capacitySummary && (
                        <p style={{ fontSize: 13, marginTop: 6, fontWeight: 500 }}>{parsedAiReport.capacitySummary}</p>
                      )}
                    </section>
                  )}
                </div>
              )}
            </div>
          )}

          {page === 'help' && (
            <Guide
              initialArticleId={helpArticleId}
              onOpenChat={prompt => {
                setChatPrompt(prompt || '')
                setChatOpen(true)
              }}
            />
          )}
        </div>
      </main>

      <DocChatDrawer
        open={chatOpen}
        initialPrompt={chatPrompt}
        token={session.token}
        onClose={() => setChatOpen(false)}
        onOpenArticle={id => {
          setHelpArticleId(id)
          setPage('help')
        }}
      />

      {settingsOpen && (
        <SettingsDialog
          settings={settings}
          busy={busy}
          onClose={() => setSettingsOpen(false)}
          onSave={saveSettings}
        />
      )}
    </div>
  )
}

function ComparePanel({ executions, baseId, currId, onBaseChange, onCurrChange }) {
  const base = executions.find(e => e.id === baseId) || executions[1]
  const curr = executions.find(e => e.id === currId) || executions[0]
  const delta = compareExecutions(base, curr)

  return (
    <section className="surface-card">
      <div className="card-head">
        <div>
          <h3>So sánh 2 lần đo tải (Baseline vs Current)</h3>
          <p>Đối chiếu độ trễ và thông lượng trước và sau khi tối ưu mã nguồn.</p>
        </div>
        <span className="mono-badge">COMPARE</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <label className="field-label">
          Lần chạy chuẩn (Baseline)
          <select value={base?.id || ''} onChange={e => onBaseChange(e.target.value)}>
            {executions.map(e => <option key={e.id} value={e.id}>{e.name} · {date(e.createdAt)}</option>)}
          </select>
        </label>
        <label className="field-label">
          Lần chạy hiện tại (Current)
          <select value={curr?.id || ''} onChange={e => onCurrChange(e.target.value)}>
            {executions.map(e => <option key={e.id} value={e.id}>{e.name} · {date(e.createdAt)}</option>)}
          </select>
        </label>
      </div>
      {delta && (
        <div className="kpi-strip" style={{ marginTop: 12 }}>
          <div className="kpi-tile"><span>Throughput</span><strong>{number(base.throughput, 1)} → {number(curr.throughput, 1)}</strong><small>Chênh {number(delta.throughputDelta, 1)} req/s</small></div>
          <div className="kpi-tile"><span>Độ trễ p95</span><strong>{number(base.p95LatencyMs)} → {number(curr.p95LatencyMs)} ms</strong><small>Chênh {number(delta.p95DeltaMs)} ms</small></div>
          <div className="kpi-tile"><span>Độ trễ p99</span><strong>{number(base.p99LatencyMs)} → {number(curr.p99LatencyMs)} ms</strong><small>Chênh {number(delta.p99DeltaMs)} ms</small></div>
          <div className="kpi-tile"><span>Tỷ lệ lỗi</span><strong>{number(base.errorRate, 2)}% → {number(curr.errorRate, 2)}%</strong><small>Chênh {number(delta.errorRateDelta, 2)}%</small></div>
        </div>
      )}
    </section>
  )
}

function SettingsDialog({ settings, busy, onClose, onSave }) {
  const [autoAiAnalyze, setAutoAiAnalyze] = useState(settings?.autoAiAnalyze ?? true)
  const [earlyAnomalyEnabled, setEarlyAnomalyEnabled] = useState(settings?.earlyAnomalyEnabled ?? true)
  const [anomalyErrorRateThreshold, setAnomalyErrorRateThreshold] = useState(settings?.anomalyErrorRateThreshold ?? 5.0)
  const [anomalyP95ThresholdMs, setAnomalyP95ThresholdMs] = useState(settings?.anomalyP95ThresholdMs ?? 1000)
  const [autoStopOnAnomaly, setAutoStopOnAnomaly] = useState(settings?.autoStopOnAnomaly ?? false)

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className="modal-card" role="dialog" aria-modal="true" aria-label="Cài đặt hệ thống" onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ fontSize: 18 }}>Cài đặt Bảo vệ &amp; Phân tích</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>Đóng</button>
        </div>

        <form
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          onSubmit={e => {
            e.preventDefault()
            onSave({
              autoAiAnalyze,
              earlyAnomalyEnabled,
              anomalyErrorRateThreshold: Number(anomalyErrorRateThreshold),
              anomalyP95ThresholdMs: Number(anomalyP95ThresholdMs),
              autoStopOnAnomaly,
            })
          }}
        >
          <label className="check-inline">
            <input type="checkbox" checked={autoAiAnalyze} onChange={e => setAutoAiAnalyze(e.target.checked)} />
            <span>Tự động phân tích chuyên sâu sau khi kết thúc phiên chạy.</span>
          </label>
          <label className="check-inline">
            <input type="checkbox" checked={earlyAnomalyEnabled} onChange={e => setEarlyAnomalyEnabled(e.target.checked)} />
            <span>Bật phát hiện bất thường sớm khi đo tải.</span>
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label className="field-label">
              Ngưỡng lỗi cảnh báo (%)
              <input type="number" step="0.5" min="0.5" max="100" value={anomalyErrorRateThreshold} onChange={e => setAnomalyErrorRateThreshold(e.target.value)} />
            </label>
            <label className="field-label">
              Ngưỡng p95 cảnh báo (ms)
              <input type="number" step="50" min="50" max="30000" value={anomalyP95ThresholdMs} onChange={e => setAnomalyP95ThresholdMs(e.target.value)} />
            </label>
          </div>
          <label className="check-inline">
            <input type="checkbox" checked={autoStopOnAnomaly} onChange={e => setAutoStopOnAnomaly(e.target.checked)} />
            <span>Tự động dừng bảo vệ khi quá ngưỡng 3 chu kỳ liên tiếp.</span>
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn" onClick={onClose}>Hủy</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu cài đặt'}</button>
          </div>
        </form>
      </section>
    </div>
  )
}
