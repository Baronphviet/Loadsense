import { useCallback, useEffect, useState } from 'react'
import { api, date, number, statusLabels, terminal } from './api'
import useTheme from './useTheme'
import Auth from './components/Auth'
import Charts from './components/Charts'
import DocChatDrawer from './components/DocChatDrawer'
import GetStartedView from './components/GetStartedView'
import Guide from './components/Guide'
import HomeView from './components/HomeView'
import NewProjectWizard from './components/NewProjectWizard'
import ProjectListView from './components/ProjectListView'
import ProjectWorkspace from './components/ProjectWorkspace'
import TestSuiteView from './components/TestSuiteView'
import {
  ArrowLeftIcon,
  BookOpenIcon,
  BrandMark,
  BugIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CompassIcon,
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  GaugeIcon,
  HomeIcon,
  HistoryIcon,
  LayersIcon,
  LogOutIcon,
  MessageSquareIcon,
  MoonIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SlidersIcon,
  SunIcon,
  TrashIcon,
} from './components/Icons'
import { compareExecutions, parseAiAnalysis } from './reportModel'

const ROOT_PAGES = [
  ['get-started', 'Bắt đầu', CompassIcon],
  ['home', 'Tổng quan', HomeIcon],
  ['projects', 'Tất cả Dự án', FolderIcon],
  ['history', 'Lịch sử Chạy', HistoryIcon],
]

const PROJECT_RESOURCE_ITEMS = [
  ['sources', 'Nguồn ngữ cảnh', LayersIcon],
  ['cases', 'Test Cases', FileTextIcon],
  ['runs', 'Test Runs', PlayIcon],
  ['bugs', 'Bug Tickets', BugIcon],
  ['insights', 'Insights', GaugeIcon],
  ['knowledge', 'Bộ nhớ AI', BookOpenIcon],
]

const TAB_LABELS = {
  docs: 'Tài liệu',
  setup: 'Thiết lập',
  exploration: 'Khám phá',
  plan: 'Kế hoạch',
  sources: 'Sources',
  cases: 'Test Cases',
  runs: 'Test Runs',
  bugs: 'Bug Tickets',
  insights: 'Insights',
  knowledge: 'Bộ nhớ AI',
}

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
  const [page, setPage] = useState('home')
  const [projects, setProjects] = useState([])
  const [activeProject, setActiveProject] = useState(null)
  const [projectTab, setProjectTab] = useState('docs')
  const [openProjectPages, setOpenProjectPages] = useState([])
  const [checklistOpen, setChecklistOpen] = useState(false)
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

  const handleProjectUpdated = useCallback(updated => {
    setActiveProject(updated)
    void refresh()
  }, [refresh])

  const openProjectWorkspace = useCallback(async (projectId, targetTab = null, runId = null) => {
    if (!session || !projectId) return
    try {
      const proj = await api(`/projects/${projectId}`, { token: session.token })
      setActiveProject(proj)
      setActiveSuiteId(runId || proj.runs?.[0]?.id || null)
      const isResourceTab = t => ['sources', 'cases', 'runs', 'insights'].includes(t)
      if (targetTab) {
        setOpenProjectPages(isResourceTab(targetTab) ? [targetTab] : [])
        setProjectTab(targetTab)
      } else if (proj.onboardingStatus === 'DRAFT' && !proj.baseUrl) {
        setOpenProjectPages([])
        setProjectTab('docs')
      } else if (proj.onboardingStatus === 'DRAFT') {
        setOpenProjectPages([])
        setProjectTab('setup')
      } else if (proj.proposedPlan?.length) {
        setOpenProjectPages([])
        setProjectTab('plan')
      } else if (proj.runs?.length) {
        setOpenProjectPages(['runs'])
        setProjectTab('runs')
      } else if (proj.committedCases?.length) {
        setOpenProjectPages(['cases'])
        setProjectTab('cases')
      } else {
        setOpenProjectPages([])
        setProjectTab('docs')
      }
      setPage('project-workspace')
    } catch (e) {
      setError(e.message)
    }
  }, [session])

  const openProjectResourcePage = useCallback(tabId => {
    if (['sources', 'cases', 'runs', 'insights'].includes(tabId)) {
      setOpenProjectPages(prev => (prev.includes(tabId) ? prev : [...prev, tabId]))
    }
    setProjectTab(tabId)
  }, [])

  const closeProjectResourcePage = useCallback(tabId => {
    setOpenProjectPages(prev => prev.filter(p => p !== tabId))
    setProjectTab(curr => {
      if (curr !== tabId) return curr
      if (activeProject?.proposedPlan?.length) return 'plan'
      return 'docs'
    })
  }, [activeProject?.proposedPlan?.length])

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
      : page === 'help'
        ? 'Tài liệu hướng dẫn'
        : page === 'project-workspace' && activeProject
          ? `${activeProject.name} · ${TAB_LABELS[projectTab] || 'Tài liệu'}`
          : ROOT_PAGES.find(p => p[0] === page)?.[1] || 'Tổng quan'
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
          href="#home"
          onClick={e => {
            e.preventDefault()
            setActiveProject(null)
            setPage('home')
          }}
        >
          <span className="brand-box"><BrandMark size={16} /></span>
          <span>LoadSense</span>
        </a>

        {page === 'project-workspace' && activeProject ? (() => {
          const isDraftNoUrl = activeProject.onboardingStatus === 'DRAFT' && !(activeProject.baseUrl && activeProject.baseUrl.trim())
          const committedCnt = (activeProject.committedCases || []).reduce((s, g) => s + (g.testCases?.length || 0), 0)
          const runsCnt = activeProject.runs?.length || 0
          const hasInsight = activeProject.runs?.some(r => r.qualityScore != null)
          const projChecklist = [
            { label: 'Gắn URL & Thiết lập', done: Boolean(activeProject.baseUrl && activeProject.baseUrl.trim()), tab: 'setup' },
            { label: 'Khám phá & Kế hoạch', done: committedCnt > 0 || (activeProject.proposedPlan || []).length > 0, tab: 'plan' },
            { label: 'Chạy Test đầu tiên', done: runsCnt > 0, tab: 'runs' },
            { label: 'Xem Insights', done: Boolean(hasInsight), tab: 'insights' },
          ]
          const doneCount = projChecklist.filter(x => x.done).length
          return (
            <>
              <button
                type="button"
                className="project-back-btn"
                onClick={() => {
                  setActiveProject(null)
                  setPage('projects')
                }}
                title="Quay lại Tất cả Dự án"
              >
                <ArrowLeftIcon size={14} />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeProject.name}
                </span>
                {activeProject.onboardingStatus === 'DRAFT' && (
                  <span className="mono-badge subtle" style={{ fontSize: 10 }}>Draft</span>
                )}
              </button>

              <nav className="nav-list" aria-label="Tài nguyên Dự án" style={{ marginTop: 6 }}>
                {PROJECT_RESOURCE_ITEMS.map(([id, label, IconComp]) => {
                  const badge =
                    id === 'cases'
                      ? (committedCnt > 0 ? committedCnt : 'Chưa tạo')
                      : id === 'runs'
                        ? (runsCnt > 0 ? runsCnt : 'Chưa chạy')
                        : id === 'insights'
                          ? (hasInsight ? 'Sẵn sàng' : 'Chưa có')
                          : null
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={isDraftNoUrl}
                      title={isDraftNoUrl ? 'Dán URL và xác nhận tạo dự án để mở khóa' : label}
                      className={`nav-btn ${projectTab === id ? 'active' : ''} ${isDraftNoUrl ? 'locked' : ''}`}
                      onClick={() => openProjectResourcePage(id)}
                    >
                      <IconComp size={15} />
                      <span style={{ flex: 1, textAlign: 'left' }}>{label}</span>
                      {badge != null && (
                        <span className={typeof badge === 'number' ? 'mono-count' : 'sidebar-muted-tag'}>
                          {badge}
                        </span>
                      )}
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
                {(activeProject.sessions || []).slice(-5).map(sess => (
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

              <div className="sidebar-checklist-card">
                <button
                  type="button"
                  className="sidebar-checklist-toggle"
                  onClick={() => setChecklistOpen(v => !v)}
                  aria-expanded={checklistOpen}
                >
                  <div style={{ textAlign: 'left' }}>
                    <strong style={{ fontSize: 12, display: 'block' }}>Tiến độ Bắt đầu</strong>
                    <small style={{ fontSize: 11, color: 'var(--fg-tertiary)' }}>{doneCount}/4 bước hoàn thành</small>
                  </div>
                  {checklistOpen ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                </button>
                {checklistOpen && (
                  <div className="sidebar-checklist-items">
                    {projChecklist.map(item => (
                      <button
                        key={item.label}
                        type="button"
                        className={`sidebar-checklist-item ${item.done ? 'done' : ''}`}
                        disabled={isDraftNoUrl && item.tab !== 'setup'}
                        onClick={() => openProjectResourcePage(item.tab)}
                      >
                        <CheckCircleIcon size={12} />
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          )
        })() : (
          <>
            <nav className="nav-list" aria-label="Điều hướng chính" style={{ marginTop: 10 }}>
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
              <button
                type="button"
                className={`nav-btn ${settingsOpen ? 'active' : ''}`}
                onClick={() => setSettingsOpen(true)}
              >
                <SlidersIcon size={16} />
                <span>Cài đặt</span>
              </button>
            </nav>

            <div className="sidebar-sessions" style={{ marginTop: 12 }}>
              <span className="nav-section-label" style={{ padding: '4px 4px 4px' }}>Dự án gần đây</span>
              <button
                type="button"
                className={`nav-btn ${page === 'new-project' ? 'active' : ''}`}
                style={{ marginBottom: 4 }}
                onClick={() => {
                  setActiveProject(null)
                  setPage('new-project')
                }}
              >
                <PlusIcon size={15} />
                <span>Dự án mới</span>
              </button>
              {projects.slice(0, 6).map(p => (
                <button
                  key={p.id}
                  type="button"
                  className="sidebar-mini-link"
                  onClick={() => void openProjectWorkspace(p.id)}
                >
                  <CheckCircleIcon size={12} />
                  <span style={{ flex: 1 }}>{p.name}</span>
                  {p.onboardingStatus === 'DRAFT' && <span className="sidebar-muted-tag">Draft</span>}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="sidebar-footer">
          <button
            type="button"
            className={`nav-btn ${page === 'help' ? 'active' : ''}`}
            style={{ minHeight: 34, padding: '6px 8px' }}
            onClick={() => {
              setActiveProject(null)
              setPage('help')
            }}
          >
            <BookOpenIcon size={15} />
            <span>Tài liệu</span>
          </button>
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

            <button type="button" className="btn-icon" onClick={refresh} disabled={loading} title="Làm mới" aria-label="Làm mới dữ liệu">
              <RefreshIcon size={14} />
            </button>
          </div>
        </header>

        <div className={`page-content ${page === 'new-project' || page === 'project-workspace' ? 'page-content-split' : ''}`}>
          {error && <div className="alert-bar error" role="alert"><span>{error}</span><button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button></div>}
          {notice && <div className="alert-bar success" role="status"><span>{notice}</span></div>}

          {page === 'get-started' && (
            <GetStartedView
              projects={projects}
              suites={suites}
              onNewProject={() => {
                setActiveProject(null)
                setPage('new-project')
              }}
              onOpenProject={(id, tab) => void openProjectWorkspace(id, tab)}
              onOpenDocs={artId => {
                setHelpArticleId(artId || 'project-agent-quickstart')
                setPage('help')
              }}
            />
          )}

          {page === 'home' && (
            <HomeView
              projects={projects}
              suites={suites}
              onNewProject={() => {
                setActiveProject(null)
                setPage('new-project')
              }}
              onOpenProject={id => void openProjectWorkspace(id)}
              onNavigate={target => setPage(target)}
              onOpenDocs={artId => {
                setHelpArticleId(artId || 'project-agent-quickstart')
                setPage('help')
              }}
            />
          )}

          {page === 'projects' && (
            <ProjectListView
              token={session.token}
              projects={projects}
              onProjectsChanged={refresh}
              onNewProject={() => setPage('new-project')}
              onOpenProject={id => void openProjectWorkspace(id)}
              onOpenDocs={artId => {
                setHelpArticleId(artId || 'project-agent-quickstart')
                setPage('help')
              }}
            />
          )}

          {page === 'new-project' && (
            <NewProjectWizard
              token={session.token}
              onOpenDocs={artId => {
                setHelpArticleId(artId || 'project-agent-quickstart')
                setPage('help')
              }}
              onCreated={created => {
                setActiveProject(created)
                setOpenProjectPages([])
                setProjectTab(created.baseUrl ? 'setup' : 'docs')
                setPage('project-workspace')
                void refresh()
              }}
            />
          )}

          {page === 'project-workspace' && activeProject && (
            <ProjectWorkspace
              key={activeProject.id}
              token={session.token}
              username={session.username}
              theme={theme}
              project={activeProject}
              activeTab={projectTab}
              openPages={openProjectPages}
              onTabChange={setProjectTab}
              onOpenPage={openProjectResourcePage}
              onClosePage={closeProjectResourcePage}
              initialRunId={activeSuiteId}
              onProjectUpdated={handleProjectUpdated}
              onOpenFullDocs={artId => {
                setActiveProject(null)
                setHelpArticleId(artId || 'project-agent-quickstart')
                setPage('help')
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
              onProjectUpdated={handleProjectUpdated}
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
          token={session?.token}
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

function SettingsDialog({ token, settings, busy, onClose, onSave }) {
  const [autoAiAnalyze, setAutoAiAnalyze] = useState(settings?.autoAiAnalyze ?? true)
  const [earlyAnomalyEnabled, setEarlyAnomalyEnabled] = useState(settings?.earlyAnomalyEnabled ?? true)
  const [anomalyErrorRateThreshold, setAnomalyErrorRateThreshold] = useState(settings?.anomalyErrorRateThreshold ?? 5.0)
  const [anomalyP95ThresholdMs, setAnomalyP95ThresholdMs] = useState(settings?.anomalyP95ThresholdMs ?? 1000)
  const [autoStopOnAnomaly, setAutoStopOnAnomaly] = useState(settings?.autoStopOnAnomaly ?? false)
  const [apiKeys, setApiKeys] = useState([])
  const [newKeyName, setNewKeyName] = useState('')
  const [createdSecret, setCreatedSecret] = useState('')
  const [keyBusy, setKeyBusy] = useState(false)
  const [keyErr, setKeyErr] = useState('')
  const [copiedMsg, setCopiedMsg] = useState('')

  const loadKeys = useCallback(async () => {
    if (!token) return
    try {
      const list = await api('/api-keys', { token })
      setApiKeys(Array.isArray(list) ? list : [])
    } catch {
      setApiKeys([])
    }
  }, [token])

  useEffect(() => {
    void loadKeys()
  }, [loadKeys])

  async function handleCreateKey() {
    if (!newKeyName.trim()) return
    setKeyBusy(true)
    setKeyErr('')
    try {
      const created = await api('/api-keys', {
        token,
        method: 'POST',
        body: { name: newKeyName.trim(), expiresInDays: 90 },
      })
      setCreatedSecret(created?.apiKey || '')
      setNewKeyName('')
      await loadKeys()
    } catch (e) {
      setKeyErr(e.message)
    } finally {
      setKeyBusy(false)
    }
  }

  async function handleRevokeKey(id) {
    setKeyBusy(true)
    try {
      await api(`/api-keys/${id}`, { token, method: 'DELETE' })
      await loadKeys()
    } catch (e) {
      setKeyErr(e.message)
    } finally {
      setKeyBusy(false)
    }
  }

  const mcpSnippet = JSON.stringify({
    mcpServers: {
      loadsense: {
        command: 'node',
        args: ['cli-mcp/src/cli.mjs', 'mcp'],
        env: {
          LOADSENSE_URL: window.location.origin,
          LOADSENSE_API_KEY: createdSecret || 'ls_YOUR_API_KEY',
        },
      },
    },
  }, null, 2)

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className="modal-card" style={{ maxWidth: 640, maxHeight: '88vh', overflowY: 'auto' }} role="dialog" aria-modal="true" aria-label="Cài đặt hệ thống" onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ fontSize: 18 }}>Cài đặt Bảo vệ, Phân tích &amp; API Key</h2>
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

        <hr style={{ border: 'none', borderTop: '1px solid var(--border-hairline)', margin: '16px 0' }} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <h3 style={{ fontSize: 15, marginBottom: 4 }}>API Keys cho CLI &amp; MCP Server</h3>
            <p style={{ fontSize: 12.5, color: 'var(--fg-secondary)' }}>
              Dùng <code>X-API-Key</code> để kết nối Cursor, Claude Code, Antigravity hoặc GitHub Actions vào LoadSense.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              placeholder="Tên API key (ví dụ: Cursor Local / CI)"
              value={newKeyName}
              onChange={e => setNewKeyName(e.target.value)}
              style={{ flex: 1 }}
            />
            <button type="button" className="btn btn-primary btn-sm" disabled={keyBusy || !newKeyName.trim()} onClick={() => void handleCreateKey()}>
              Tạo Key
            </button>
          </div>
          {keyErr && <p style={{ color: 'var(--status-fail)', fontSize: 12 }}>{keyErr}</p>}
          {createdSecret && (
            <div className="agent-card" style={{ padding: 10 }}>
              <strong style={{ fontSize: 12 }}>API Key mới (chỉ hiển thị 1 lần):</strong>
              <div style={{ display: 'flex', gap: 8, marginTop: 6, alignItems: 'center' }}>
                <code style={{ flex: 1, fontSize: 12, wordBreak: 'break-all' }}>{createdSecret}</code>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => { navigator.clipboard?.writeText(createdSecret); setCopiedMsg('Đã sao chép API Key') }}
                >
                  Copy
                </button>
              </div>
            </div>
          )}
          {apiKeys.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {apiKeys.map(k => (
                <div key={k.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, border: '1px solid var(--border-hairline)', borderRadius: 6, padding: '6px 10px' }}>
                  <div>
                    <strong>{k.name}</strong> <code className="mono-badge subtle">{k.keyPrefix}…</code>
                    {k.revoked && <span className="status-pill failed" style={{ marginLeft: 6 }}>Đã thu hồi</span>}
                  </div>
                  {!k.revoked && (
                    <button type="button" className="btn btn-sm btn-danger" disabled={keyBusy} onClick={() => void handleRevokeKey(k.id)}>
                      Thu hồi
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <span className="block-label">Cấu hình MCP mẫu</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => { navigator.clipboard?.writeText(mcpSnippet); setCopiedMsg('Đã sao chép cấu hình MCP') }}
              >
                Copy JSON
              </button>
            </div>
            <pre className="mono-pre" style={{ fontSize: 11.5 }}>{mcpSnippet}</pre>
            {copiedMsg && <small style={{ color: 'var(--status-pass)', fontSize: 11.5 }}>{copiedMsg}</small>}
          </div>
        </div>
      </section>
    </div>
  )
}
