import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, number, statusLabels, suiteRunning } from '../api'
import useSuiteStream from '../useSuiteStream'
import AgentActionGraph from './AgentActionGraph'
import AiRunReportPanel from './AiRunReportPanel'
import BottleneckPanel from './BottleneckPanel'
import FindingEvidencePanel from './FindingEvidencePanel'
import ProjectAgentChat from './ProjectAgentChat'
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CopyIcon,
  EditIcon,
  FileTextIcon,
  GaugeIcon,
  GitBranchIcon,
  GlobeIcon,
  LockIcon,
  PanelLeftIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  ShieldAlertIcon,
  SparklesIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
  XCircleIcon,
} from './Icons'

export default function ProjectWorkspace({
  token,
  theme = 'light',
  project,
  activeTab = 'setup',
  onTabChange,
  initialRunId = null,
  onProjectUpdated,
  onBackToProjects,
}) {
  const [chatVisible, setChatVisible] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // Run & Studio state (strictly scoped to this Project via key={project.id})
  const [runs, setRuns] = useState(project?.runs || [])
  const [initialSuite, setInitialSuite] = useState(null)
  const [selectedCaseId, setSelectedCaseId] = useState(null)
  const [runSubTab, setRunSubTab] = useState('replay') // 'replay' | 'graph' | 'bottleneck' | 'report'
  const [rightInspectorTab, setRightInspectorTab] = useState('findings') // 'findings' | 'code'
  const [aiExplaining, setAiExplaining] = useState(false)

  // Setup Form State
  const [setupName, setSetupName] = useState(project?.name || '')
  const [setupUrl, setSetupUrl] = useState(project?.baseUrl || '')
  const [setupType, setSetupType] = useState(project?.projectType || 'UI')
  const [setupEnv, setSetupEnv] = useState(project?.environmentType || 'STAGING')
  const [setupDesc, setSetupDesc] = useState(project?.description || '')
  const [setupRepo, setSetupRepo] = useState(project?.githubRepoUrl || '')
  const [setupBranch, setSetupBranch] = useState(project?.githubBranch || '')
  const [setupPat, setSetupPat] = useState('')
  const [setupDocs, setSetupDocs] = useState(project?.docsContext || '')
  const [newRole, setNewRole] = useState({ roleName: 'admin', loginUrl: '', username: '', password: '' })

  // Plan Diff selection state
  const [checkedPlanIds, setCheckedPlanIds] = useState(() => new Set())
  const [planEnableProbe, setPlanEnableProbe] = useState(false)
  const [planProbeLevel, setPlanProbeLevel] = useState('STANDARD')

  // Test Cases tab selection & filter state
  const [caseSearch, setCaseSearch] = useState('')
  const [caseStatusFilter, setCaseStatusFilter] = useState('ALL')
  const [checkedCommittedIds, setCheckedCommittedIds] = useState([])
  const [casesEnableProbe, setCasesEnableProbe] = useState(false)
  const [casesProbeLevel, setCasesProbeLevel] = useState('STANDARD')

  // Form Modal Editor for either 'plan' or 'cases'
  const [editTarget, setEditTarget] = useState(null) // null | 'plan' | 'cases'
  const [editDraft, setEditDraft] = useState([])

  const stream = useSuiteStream(initialSuite?.id || null, token, initialSuite)
  const activeSuite = stream.suite || initialSuite
  const isRunning = suiteRunning(activeSuite?.runStatus)

  // Sync Setup form when project refreshes from server
  useEffect(() => {
    setSetupName(project?.name || '')
    setSetupUrl(project?.baseUrl || '')
    setSetupType(project?.projectType || 'UI')
    setSetupEnv(project?.environmentType || 'STAGING')
    setSetupDesc(project?.description || '')
    setSetupRepo(project?.githubRepoUrl || '')
    setSetupBranch(project?.githubBranch || '')
    setSetupDocs(project?.docsContext || '')
    setRuns(project?.runs || [])
  }, [project])

  // Initialize checked Plan IDs whenever proposedPlan updates
  useEffect(() => {
    const ids = new Set()
    for (const g of project?.proposedPlan || []) {
      for (const tc of g.testCases || []) {
        if (tc.selected !== false) ids.add(tc.id)
      }
    }
    setCheckedPlanIds(ids)
  }, [project?.proposedPlan])

  const loadRunDetail = useCallback(async runId => {
    if (!runId) {
      setInitialSuite(null)
      return
    }
    try {
      const detail = await api(`/suites/${runId}`, { token })
      setInitialSuite(detail)
    } catch (e) {
      setError(e.message)
    }
  }, [token])

  // Load initial/latest run for this project
  useEffect(() => {
    const pick = initialRunId || project?.runs?.[0]?.id || null
    if (pick && pick !== initialSuite?.id) {
      void loadRunDetail(pick)
    }
  }, [project?.id, initialRunId, project?.runs, initialSuite?.id, loadRunDetail])

  // Keep `runs` switcher synced with live activeSuite progress & status
  useEffect(() => {
    if (!activeSuite?.id) return
    setRuns(prev => {
      const nextItem = {
        id: activeSuite.id,
        name: activeSuite.name,
        targetUrl: activeSuite.targetUrl,
        totalCases: activeSuite.totalCases,
        passedCases: activeSuite.passedCases,
        failedCases: activeSuite.failedCases,
        runningCases: activeSuite.runningCases,
        runStatus: activeSuite.runStatus,
        loadProbeEnabled: activeSuite.loadProbeEnabled,
        loadProbeLevel: activeSuite.loadProbeLevel,
        updatedAt: activeSuite.updatedAt,
      }
      if (!prev.some(r => r.id === activeSuite.id)) return [nextItem, ...prev]
      return prev.map(r => (r.id === activeSuite.id ? { ...r, ...nextItem } : r))
    })
  }, [
    activeSuite?.id,
    activeSuite?.name,
    activeSuite?.targetUrl,
    activeSuite?.totalCases,
    activeSuite?.passedCases,
    activeSuite?.failedCases,
    activeSuite?.runningCases,
    activeSuite?.runStatus,
    activeSuite?.loadProbeEnabled,
    activeSuite?.loadProbeLevel,
    activeSuite?.updatedAt,
  ])

  // Refresh parent project when live run reaches terminal state
  useEffect(() => {
    if (project?.id && activeSuite?.runStatus === 'COMPLETED' && activeSuite?.aiReport) {
      api(`/projects/${project.id}`, { token })
        .then(updated => onProjectUpdated?.(updated))
        .catch(() => {})
    }
  }, [project?.id, activeSuite?.runStatus, activeSuite?.aiReport, token, onProjectUpdated])

  useEffect(() => {
    if (activeSuite?.runStatus === 'RUNNING_LOAD_PROBE') {
      setRunSubTab('bottleneck')
    }
  }, [activeSuite?.runStatus])

  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(''), 4500)
      return () => clearTimeout(t)
    }
  }, [notice])

  function copyText(text, label) {
    navigator.clipboard?.writeText(text)
    setNotice(label)
  }

  async function refreshProject() {
    const updated = await api(`/projects/${project.id}`, { token })
    onProjectUpdated?.(updated)
    return updated
  }

  async function saveSetup(e) {
    e?.preventDefault()
    setBusy(true)
    setError('')
    try {
      const body = {
        name: setupName.trim(),
        description: setupDesc.trim(),
        baseUrl: setupUrl.trim(),
        projectType: setupType,
        environmentType: setupEnv,
        githubRepoUrl: setupRepo.trim(),
        githubBranch: setupBranch.trim(),
        docsContext: setupDocs.trim(),
      }
      if (setupPat.trim()) body.githubToken = setupPat.trim()
      const updated = await api(`/projects/${project.id}`, { token, method: 'PUT', body })
      setSetupPat('')
      onProjectUpdated?.(updated)
      setNotice('Đã lưu Thiết lập & Ngữ cảnh Project.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function addSecretRbacRole(e) {
    e.preventDefault()
    if (!newRole.roleName.trim() || !newRole.username.trim()) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(`/projects/${project.id}`, {
        token,
        method: 'PUT',
        body: { authRoles: [{ ...newRole, loginUrl: newRole.loginUrl.trim() || setupUrl.trim() }] },
      })
      setNewRole({ roleName: 'member', loginUrl: '', username: '', password: '' })
      onProjectUpdated?.(updated)
      setNotice('Đã mã hóa AES-256-GCM và lưu tài khoản RBAC.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function triggerConfirmAndExplore() {
    setBusy(true)
    setError('')
    onTabChange?.('exploration')
    try {
      const res = await api(`/projects/${project.id}/agent/chat`, {
        token,
        method: 'POST',
        body: {
          message: 'Xác nhận Thiết lập & Khám phá ứng dụng',
          cardAction: { type: 'CONFIRM_SETUP_AND_EXPLORE' },
        },
      })
      if (res.project) onProjectUpdated?.(res.project)
      onTabChange?.('plan')
      setNotice('Agent đã khám phá xong và đề xuất Kế hoạch Test Case!')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleApplyPlan({ selectedCaseIds = null, runImmediately = false, enableLoadProbe = false, loadProbeLevel = 'STANDARD' } = {}) {
    setBusy(true)
    setError('')
    try {
      const idsToApply = selectedCaseIds ?? Array.from(checkedPlanIds)
      const res = await api(`/projects/${project.id}/plan/apply`, {
        token,
        method: 'POST',
        body: {
          selectedCaseIds: idsToApply,
          runImmediately,
          enableLoadProbe,
          loadProbeLevel,
        },
      })
      if (res.project) onProjectUpdated?.(res.project)
      if (res.startedRun) {
        setInitialSuite(res.startedRun)
        setRunSubTab('replay')
        onTabChange?.('runs')
        setNotice('Đã lưu Test Cases và khởi chạy phiên kiểm thử chức năng.')
      } else {
        onTabChange?.('cases')
        setNotice('Đã áp dụng kế hoạch vào tab Test Cases.')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleRejectPlan(reason = '') {
    setBusy(true)
    setError('')
    try {
      const updated = await api(`/projects/${project.id}/plan/reject`, {
        token,
        method: 'POST',
        body: { reason },
      })
      onProjectUpdated?.(updated)
      setNotice('Đã hủy bản đề xuất; bộ Test Cases đã lưu vẫn giữ nguyên.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleNewSession() {
    setBusy(true)
    setError('')
    try {
      const updated = await api(`/projects/${project.id}/sessions/new`, {
        token,
        method: 'POST',
        body: {},
      })
      onProjectUpdated?.(updated)
      setNotice('Đã mở Phiên Agent mới.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function runCommittedTests(caseIds = null) {
    if (isRunning) return
    setBusy(true)
    setError('')
    try {
      const started = await api(`/projects/${project.id}/runs`, {
        token,
        method: 'POST',
        body: {
          caseIds: caseIds && caseIds.length ? caseIds : null,
          enableLoadProbe: casesEnableProbe,
          loadProbeLevel: casesProbeLevel,
        },
      })
      setInitialSuite(started)
      setRunSubTab('replay')
      onTabChange?.('runs')
      await refreshProject()
      setNotice('Đã khởi chạy Browser Agent song song trên Test Cases.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function stopRun() {
    if (!activeSuite) return
    setBusy(true)
    try {
      const stopped = await api(`/suites/${activeSuite.id}/stop`, { token, method: 'POST', body: {} })
      setInitialSuite(stopped)
      setNotice('Đã gửi tín hiệu dừng phiên kiểm thử.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function explainCaseAi(caseId) {
    if (!activeSuite || !caseId) return
    setAiExplaining(true)
    try {
      const updated = await api(`/suites/${activeSuite.id}/cases/${caseId}/ai-explain`, {
        token,
        method: 'POST',
        body: {},
      })
      setInitialSuite(updated)
      setNotice(`Đã cập nhật chẩn đoán AI cho ${caseId}.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setAiExplaining(false)
    }
  }

  async function saveEditedGroups() {
    setBusy(true)
    setError('')
    try {
      const endpoint = editTarget === 'plan' ? `/projects/${project.id}/plan` : `/projects/${project.id}/cases`
      const updated = await api(endpoint, { token, method: 'PUT', body: { useCases: editDraft } })
      onProjectUpdated?.(updated)
      setEditTarget(null)
      setNotice('Đã lưu chỉnh sửa Test Cases.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  // Computed lists
  const proposedGroups = project?.proposedPlan || []
  const committedGroups = useMemo(() => {
    if (project?.committedCases?.length) return project.committedCases
    if (activeSuite?.useCases?.length) return activeSuite.useCases
    return []
  }, [project?.committedCases, activeSuite?.useCases])

  // Latest run case status map for cross-referencing Test Cases tab
  const latestCaseStatusById = useMemo(() => {
    const map = {}
    for (const g of activeSuite?.useCases || []) {
      for (const tc of g.testCases || []) {
        map[tc.id] = tc
      }
    }
    return map
  }, [activeSuite?.useCases])

  const committedTotal = committedGroups.reduce((s, g) => s + (g.testCases?.length || 0), 0)
  const proposedTotal = proposedGroups.reduce((s, g) => s + (g.testCases?.length || 0), 0)

  const filteredCommitted = useMemo(() => {
    const q = caseSearch.trim().toLowerCase()
    return committedGroups
      .map(g => ({
        ...g,
        testCases: (g.testCases || []).filter(tc => {
          const live = latestCaseStatusById[tc.id]
          const st = live?.status || tc.status || 'PLANNED'
          if (caseStatusFilter !== 'ALL' && st !== caseStatusFilter) return false
          if (q && !`${tc.id} ${tc.name} ${tc.targetUrl || ''}`.toLowerCase().includes(q)) return false
          return true
        }),
      }))
      .filter(g => g.testCases.length > 0)
  }, [committedGroups, latestCaseStatusById, caseSearch, caseStatusFilter])

  // Run viewer cases
  const runCases = useMemo(
    () => (activeSuite?.useCases || []).flatMap(g => (g.testCases || []).map(tc => ({ ...tc, groupName: g.useCase, slug: g.slug }))),
    [activeSuite?.useCases],
  )

  useEffect(() => {
    if (stream.activeCaseId) {
      setSelectedCaseId(stream.activeCaseId)
    } else if (runCases.length && !runCases.some(c => c.id === selectedCaseId)) {
      setSelectedCaseId(runCases.find(c => c.status === 'FAILED')?.id || runCases[0].id)
    }
  }, [stream.activeCaseId, runCases, selectedCaseId])

  const selectedRunCase = useMemo(
    () => runCases.find(c => c.id === selectedCaseId) || runCases[0] || null,
    [runCases, selectedCaseId],
  )

  const runFindings = useMemo(
    () => (stream.liveFindings?.length ? stream.liveFindings : activeSuite?.findings || []),
    [stream.liveFindings, activeSuite?.findings],
  )

  const activeScreenshot = isRunning
    ? (stream.liveScreenshot || selectedRunCase?.preview?.screenshotDataUrl || '')
    : (selectedRunCase?.preview?.screenshotDataUrl || stream.liveScreenshot || '')

  const activeBrowserUrl = isRunning
    ? (stream.liveCurrentUrl || selectedRunCase?.preview?.finalUrl || activeSuite?.targetUrl || project?.baseUrl)
    : (selectedRunCase?.preview?.finalUrl || selectedRunCase?.targetUrl || activeSuite?.targetUrl || project?.baseUrl)

  const activeSteps = useMemo(() => {
    if (isRunning && stream.liveSteps.length) {
      return stream.liveSteps.filter(s => !selectedRunCase || s.caseId === selectedRunCase.id)
    }
    return selectedRunCase?.runLog || []
  }, [isRunning, stream.liveSteps, selectedRunCase])

  // Insights metrics
  const latestAiReport = activeSuite?.aiReport || null
  const latestFailedIds = runCases.filter(c => c.status === 'FAILED').map(c => c.id)

  const TAB_ITEMS = [
    ['setup', 'Thiết lập & Nguồn', project?.onboardingStatus === 'DRAFT' ? 'Draft' : null],
    ['exploration', 'Khám phá & Ghi chú', project?.explorationNotes?.pagesVisited?.length || null],
    ['plan', 'Đề xuất Kế hoạch', proposedTotal > 0 ? `+${proposedTotal}` : null],
    ['cases', 'Test Cases', committedTotal || null],
    ['runs', 'Test Runs', runs.length || null],
    ['insights', 'Insights', latestAiReport?.qualityScore != null ? `${latestAiReport.qualityScore}` : null],
  ]

  return (
    <div className="studio-stack">
      {/* Unified Project Context Header */}
      <div className="workspace-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0 }}>
          <button type="button" className="btn btn-sm" onClick={onBackToProjects}>
            ← Dự án
          </button>
          <strong style={{ fontSize: 15 }}>{project.name}</strong>
          <span className="mono-badge">{project.projectType || 'UI'} · {project.environmentType || 'STAGING'}</span>
          <code style={{ fontSize: 11.5, color: 'var(--fg-tertiary)', overflowWrap: 'anywhere' }}>{project.baseUrl}</code>
          {project.githubRepoUrl && (
            <span className="mono-badge subtle">
              <GitBranchIcon size={11} />
              {project.hasGithubToken ? 'GitHub Private' : 'GitHub'}
            </span>
          )}
          {project.docsContext && (
            <span className="mono-badge subtle">
              <FileTextIcon size={11} /> PRD/Docs
            </span>
          )}
          {project.authRoles?.length > 0 && (
            <span className="mono-badge subtle">
              <LockIcon size={11} /> {project.authRoles.length} Role
            </span>
          )}
        </div>

        <div className="project-run-bar">
          <button type="button" className="btn btn-sm" onClick={() => setChatVisible(v => !v)}>
            <PanelLeftIcon size={13} />
            {chatVisible ? 'Ẩn Agent Chat' : 'Mở Agent Chat'}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void handleNewSession()} disabled={busy}>
            <PlusIcon size={13} />
            Phiên mới
          </button>
        </div>
      </div>

      {/* Inline Tab Bar (Synced with Sidebar Project Nav) */}
      <div className="seg-tabs project-tabs-bar" role="tablist" aria-label="Các phân hệ của Project">
        {TAB_ITEMS.map(([key, label, badge]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            className={activeTab === key ? 'active' : ''}
            onClick={() => onTabChange?.(key)}
          >
            <span>{label}</span>
            {badge != null && <span className="tab-pill-count">{badge}</span>}
          </button>
        ))}
      </div>

      {error && <div className="alert-bar error" role="alert"><span>{error}</span><button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button></div>}
      {notice && <div className="alert-bar success" role="status"><span>{notice}</span></div>}

      <div className="workspace-split">
        {chatVisible && (
          <ProjectAgentChat
            project={project}
            token={token}
            latestRun={activeSuite}
            onProjectUpdated={onProjectUpdated}
            onRunStarted={started => {
              setInitialSuite(started)
              setRunSubTab('replay')
              onTabChange?.('runs')
            }}
            onSelectTab={t => onTabChange?.(t)}
            onApplyPlan={handleApplyPlan}
            onRejectPlan={handleRejectPlan}
            onNewSession={handleNewSession}
            onCopyText={copyText}
          />
        )}

        <div className="workspace-main">
          {/* TAB 1: SETUP & SOURCES */}
          {activeTab === 'setup' && (
            <div className="tab-panel-stack">
              <section className="surface-card">
                <div className="card-head">
                  <div>
                    <h3>Thiết lập &amp; Môi trường Ứng dụng</h3>
                    <p>Cấu hình URL kiểm thử, loại ứng dụng và ngữ cảnh GitHub / PRD để Agent lập kế hoạch chính xác nhất.</p>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void triggerConfirmAndExplore()}>
                      <SparklesIcon size={14} />
                      Xác nhận &amp; Khám phá ngay
                    </button>
                  </div>
                </div>

                <form onSubmit={saveSetup} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 1fr', gap: 10 }}>
                    <label className="field-label">
                      Tên Project
                      <input value={setupName} onChange={e => setSetupName(e.target.value)} required maxLength={160} />
                    </label>
                    <label className="field-label">
                      Loại hệ thống
                      <select value={setupType} onChange={e => setSetupType(e.target.value)}>
                        <option value="UI">UI (Web App)</option>
                        <option value="API">API (Backend)</option>
                      </select>
                    </label>
                    <label className="field-label">
                      Môi trường chạy
                      <select value={setupEnv} onChange={e => setSetupEnv(e.target.value)}>
                        <option value="STAGING">Staging / Local</option>
                        <option value="PRODUCTION">Production (An toàn)</option>
                      </select>
                    </label>
                  </div>

                  <label className="field-label">
                    URL Ứng dụng Đích (Environment)
                    <input type="url" value={setupUrl} onChange={e => setSetupUrl(e.target.value)} required maxLength={2048} />
                  </label>

                  <label className="field-label">
                    Mô tả ngắn
                    <input value={setupDesc} onChange={e => setSetupDesc(e.target.value)} maxLength={2000} />
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 0.7fr', gap: 10 }}>
                    <label className="field-label">
                      GitHub Repository URL
                      <input type="url" placeholder="https://github.com/org/repo" value={setupRepo} onChange={e => setSetupRepo(e.target.value)} />
                    </label>
                    <label className="field-label">
                      Branch
                      <input placeholder="main" value={setupBranch} onChange={e => setSetupBranch(e.target.value)} />
                    </label>
                  </div>

                  <div className="secret-card-box">
                    <span style={{ fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <LockIcon size={13} />
                      GitHub PAT {project.hasGithubToken ? '(Đã lưu & mã hóa AES-256-GCM)' : '(Chỉ cần cho Private Repo)'}
                    </span>
                    <input
                      type="password"
                      placeholder={project.hasGithubToken ? 'Nhập token mới nếu muốn thay thế…' : 'ghp_...'}
                      value={setupPat}
                      onChange={e => setSetupPat(e.target.value)}
                    />
                  </div>

                  <label className="field-label">
                    Tài liệu PRD / OpenAPI / Quy tắc nghiệp vụ
                    <textarea rows={5} value={setupDocs} onChange={e => setSetupDocs(e.target.value)} placeholder="Dán yêu cầu sản phẩm, acceptance criteria hoặc đặc tả endpoint…" />
                  </label>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="submit" className="btn btn-sm" disabled={busy}>
                      {busy ? 'Đang lưu…' : 'Lưu Thiết lập'}
                    </button>
                  </div>
                </form>
              </section>

              {/* RBAC Secret Card Credentials Manager */}
              <section className="surface-card">
                <div className="card-head">
                  <div>
                    <h3>Tài khoản Kiểm thử &amp; Phân quyền RBAC (Secret Card)</h3>
                    <p>Mật khẩu được mã hóa AES-256-GCM trên server và tự động đăng nhập tạo phiên `storageState` khi chạy.</p>
                  </div>
                  <span className="mono-badge subtle">{project.authRoles?.length || 0} Role</span>
                </div>

                {project.authRoles?.length > 0 && (
                  <div className="table-scroll" style={{ marginBottom: 12 }}>
                    <table className="mono-table">
                      <thead>
                        <tr><th>Vai trò</th><th>Login URL</th><th>Tài khoản (Che kín)</th><th>Mật khẩu</th></tr>
                      </thead>
                      <tbody>
                        {project.authRoles.map(r => (
                          <tr key={r.roleName}>
                            <td><span className="mono-badge">{r.roleName}</span></td>
                            <td><code>{r.loginUrl || project.baseUrl}</code></td>
                            <td><code>{r.usernameHint}</code></td>
                            <td>{r.hasPassword ? '•••••••• (Đã mã hóa)' : 'Chưa đặt'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <form onSubmit={addSecretRbacRole} style={{ display: 'grid', gridTemplateColumns: '0.8fr 1.3fr 1fr 1fr auto', gap: 8, alignItems: 'end' }}>
                  <label className="field-label">Vai trò<input value={newRole.roleName} onChange={e => setNewRole(p => ({ ...p, roleName: e.target.value }))} placeholder="admin" required /></label>
                  <label className="field-label">Login URL<input value={newRole.loginUrl} onChange={e => setNewRole(p => ({ ...p, loginUrl: e.target.value }))} placeholder={project.baseUrl} /></label>
                  <label className="field-label">Username<input value={newRole.username} onChange={e => setNewRole(p => ({ ...p, username: e.target.value }))} placeholder="user@example.com" required /></label>
                  <label className="field-label">Mật khẩu<input type="password" value={newRole.password} onChange={e => setNewRole(p => ({ ...p, password: e.target.value }))} placeholder="••••••" /></label>
                  <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>+ Lưu Role</button>
                </form>
              </section>
            </div>
          )}

          {/* TAB 2: EXPLORATION & NOTES */}
          {activeTab === 'exploration' && (
            <div className="tab-panel-stack">
              <section className="surface-card">
                <div className="card-head">
                  <div>
                    <h3>Ghi chú Khám phá Ứng dụng (Exploration Notes)</h3>
                    <p>Agent lưu lại toàn bộ trang đã mở, biểu mẫu phát hiện và tiêu chuẩn đúng để mọi Phiên Agent dùng chung.</p>
                  </div>
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void triggerConfirmAndExplore()}>
                    <RefreshIcon size={13} />
                    Khám phá lại &amp; Sinh Kế hoạch
                  </button>
                </div>

                {project.explorationNotes?.appOverview ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="agent-card">
                      <strong style={{ fontSize: 13 }}>Tổng quan Hệ thống đã quan sát</strong>
                      <p style={{ fontSize: 13, color: 'var(--fg-secondary)' }}>{project.explorationNotes.appOverview}</p>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {(project.explorationNotes.detectedRoles || []).map(r => (
                          <span key={r} className="mono-badge subtle">Role: {r}</span>
                        ))}
                        {(project.explorationNotes.authGates || []).map(g => (
                          <span key={g} className="mono-badge">Auth Gate: {g}</span>
                        ))}
                      </div>
                    </div>

                    {project.explorationNotes.pagesVisited?.length > 0 && (
                      <div>
                        <span className="block-label">Các trang Agent đã mở ({project.explorationNotes.pagesVisited.length})</span>
                        <div className="table-scroll">
                          <table className="mono-table">
                            <thead><tr><th>Đường dẫn</th><th>Tiêu đề</th><th>Tầng</th><th>HTTP</th><th>Forms / Buttons</th></tr></thead>
                            <tbody>
                              {project.explorationNotes.pagesVisited.map((pg, idx) => (
                                <tr key={idx}>
                                  <td><code>{pg.path || pg.url}</code></td>
                                  <td>{pg.title || '—'}</td>
                                  <td className="mono-num">L{pg.depth ?? 0}</td>
                                  <td className="mono-num">{pg.status || 200}</td>
                                  <td className="mono-num">{pg.formCount ?? (pg.forms?.length || 0)} form · {pg.buttonCount ?? (pg.buttons?.length || 0)} btn</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {project.explorationNotes.whatCountsAsCorrect?.length > 0 && (
                      <div className="agent-card">
                        <strong style={{ fontSize: 13 }}>Tiêu chuẩn đúng (What counts as correct)</strong>
                        <ul style={{ margin: '4px 0 0 18px', fontSize: 12.5, color: 'var(--fg-secondary)' }}>
                          {project.explorationNotes.whatCountsAsCorrect.map((item, idx) => (
                            <li key={idx}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="empty-box" style={{ padding: '44px 20px' }}>
                    <GlobeIcon size={26} />
                    <strong>Agent chưa khám phá ứng dụng này</strong>
                    <p>Bấm <strong>Xác nhận &amp; Khám phá ngay</strong> để Agent mở trình duyệt thật, đọc cấu trúc trang và ghi chú trước khi lập kế hoạch.</p>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void triggerConfirmAndExplore()} style={{ marginTop: 6 }}>
                      <SparklesIcon size={13} />
                      Khám phá ngay
                    </button>
                  </div>
                )}
              </section>

              {project.codeSummary?.connected && (
                <section className="surface-card">
                  <div className="card-head">
                    <div>
                      <h3>Ngữ cảnh Mã nguồn GitHub ({project.codeSummary.repoFullName})</h3>
                      <p>Tự động phân tích framework, routes và API surface.</p>
                    </div>
                    <span className="mono-badge">{(project.codeSummary.frameworks || []).join(', ') || 'GitHub Connected'}</span>
                  </div>
                  {project.codeSummary.detectedApis?.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {project.codeSummary.detectedApis.slice(0, 18).map(apiPath => (
                        <code key={apiPath} className="mono-badge subtle">{apiPath}</code>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {/* TAB 3: PROPOSED TEST PLAN (DIFF + SELECTIVE APPLY / REJECT) */}
          {activeTab === 'plan' && (
            <div className="tab-panel-stack">
              <section className="surface-card">
                <div className="card-head">
                  <div>
                    <h3>Đề xuất Kế hoạch Test Case (Chờ phê duyệt)</h3>
                    <p>Chọn các case cần lưu. Chạy chức năng hỗ trợ điều hướng và kiểm tra chỉ đọc với vai trò khách.</p>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {proposedGroups.length > 0 && (
                      <>
                        <button type="button" className="btn btn-sm" onClick={() => { setEditTarget('plan'); setEditDraft(JSON.parse(JSON.stringify(proposedGroups))) }}>
                          <EditIcon size={13} />
                          Chỉnh sửa
                        </button>
                        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleRejectPlan('')}>
                          Từ chối
                        </button>
                        <button type="button" className="btn btn-sm" disabled={busy || checkedPlanIds.size === 0} onClick={() => void handleApplyPlan({ runImmediately: false })}>
                          Chỉ lưu ({checkedPlanIds.size})
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy || checkedPlanIds.size === 0}
                          onClick={() => void handleApplyPlan({ runImmediately: true, enableLoadProbe: planEnableProbe, loadProbeLevel: planProbeLevel })}
                        >
                          <PlayIcon size={13} />
                          Áp dụng &amp; Chạy chức năng ({checkedPlanIds.size})
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {proposedGroups.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="probe-bar-inline">
                      <label className="check-inline" style={{ fontSize: 12.5 }}>
                        <input type="checkbox" checked={planEnableProbe} onChange={e => setPlanEnableProbe(e.target.checked)} />
                        <GaugeIcon size={14} />
                        <strong>Đo thông lượng &amp; Dò điểm nghẽn</strong>
                        <span style={{ color: 'var(--fg-secondary)' }}>(chạy ngay sau kiểm thử chức năng)</span>
                      </label>
                      {planEnableProbe && (
                        <div className="level-pills">
                          {[['QUICK', 'Nhanh'], ['STANDARD', 'Tiêu chuẩn'], ['DEEP', 'Chuyên sâu']].map(([v, lbl]) => (
                            <button key={v} type="button" className={planProbeLevel === v ? 'active' : ''} onClick={() => setPlanProbeLevel(v)}>
                              {lbl}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {proposedGroups.map(g => (
                      <div key={g.slug} className="agent-card">
                        <div className="agent-card-head">
                          <strong style={{ fontSize: 13.5 }}>{g.useCase}</strong>
                          <span className="mono-badge">{g.testCases?.length || 0} cases</span>
                        </div>
                        {(g.testCases || []).map(tc => {
                          const checked = checkedPlanIds.has(tc.id)
                          return (
                            <div key={tc.id} className={`plan-diff-row ${checked ? '' : 'left-out'}`}>
                              <input
                                type="checkbox"
                                checked={checked}
                                aria-label={`Chọn ${tc.id}`}
                                onChange={e => {
                                  const next = new Set(checkedPlanIds)
                                  if (e.target.checked) next.add(tc.id)
                                  else next.delete(tc.id)
                                  setCheckedPlanIds(next)
                                }}
                              />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <span className="mono-id">{tc.id}</span>
                                  <strong style={{ fontSize: 13 }}>{tc.name}</strong>
                                  <span className="diff-pill add">{checked ? 'Mới' : 'Bỏ qua'}</span>
                                  {tc.priority && <span className="mono-badge subtle">{tc.priority}</span>}
                                  {tc.role && <span className="mono-badge subtle">{tc.role}</span>}
                                </div>
                                {tc.description && <p style={{ fontSize: 12, color: 'var(--fg-secondary)', marginTop: 3 }}>{tc.description}</p>}
                                {tc.steps?.length > 0 && (
                                  <div style={{ fontSize: 11.5, color: 'var(--fg-tertiary)', marginTop: 4 }}>
                                    {(tc.steps || []).slice(0, 4).join(' → ')}
                                  </div>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="empty-box" style={{ padding: '44px 20px' }}>
                    <SparklesIcon size={26} />
                    <strong>Hiện không có bản Đề xuất Kế hoạch nào đang chờ duyệt</strong>
                    <p>Mọi Test Cases đã được lưu ở tab <strong>Test Cases</strong> ({committedTotal} cases). Bạn có thể gõ <code>/plan</code> trong chat hoặc bấm nút bên dưới để AI đề xuất thêm kịch bản mới.</p>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void triggerConfirmAndExplore()} style={{ marginTop: 6 }}>
                      <SparklesIcon size={13} />
                      Đề xuất Test Cases mới với AI
                    </button>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 4: COMMITTED TEST CASES */}
          {activeTab === 'cases' && (
            <div className="tab-panel-stack">
              <section className="surface-card">
                <div className="card-head">
                  <div>
                    <h3>Kho Test Cases đã Áp dụng ({committedTotal})</h3>
                    <p>Danh sách kịch bản chính thức của Project. Chọn từng case hoặc chạy toàn bộ Suite trên Chromium Context Pool.</p>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {committedTotal > 0 && (
                      <button type="button" className="btn btn-sm" onClick={() => { setEditTarget('cases'); setEditDraft(JSON.parse(JSON.stringify(committedGroups))) }}>
                        <EditIcon size={13} />
                        Chỉnh sửa
                      </button>
                    )}
                    {checkedCommittedIds.length > 0 ? (
                      <button type="button" className="btn btn-primary btn-sm" disabled={busy || isRunning} onClick={() => void runCommittedTests(checkedCommittedIds)}>
                        <PlayIcon size={13} />
                        Chạy ({checkedCommittedIds.length}) đã chọn
                      </button>
                    ) : (
                      <button type="button" className="btn btn-primary btn-sm" disabled={busy || isRunning || committedTotal === 0} onClick={() => void runCommittedTests(null)}>
                        <PlayIcon size={13} />
                        Chạy toàn bộ Suite ({committedTotal})
                      </button>
                    )}
                  </div>
                </div>

                {committedTotal > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div className="probe-bar-inline">
                      <label className="check-inline" style={{ fontSize: 12 }}>
                        <input type="checkbox" checked={casesEnableProbe} onChange={e => setCasesEnableProbe(e.target.checked)} />
                        <GaugeIcon size={14} />
                        <strong>Đo thông lượng &amp; Dò điểm nghẽn cùng lúc</strong>
                      </label>
                      {casesEnableProbe && (
                        <div className="level-pills">
                          {[['QUICK', 'Nhanh'], ['STANDARD', 'Tiêu chuẩn'], ['DEEP', 'Chuyên sâu']].map(([v, lbl]) => (
                            <button key={v} type="button" className={casesProbeLevel === v ? 'active' : ''} onClick={() => setCasesProbeLevel(v)}>
                              {lbl}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        type="search"
                        value={caseSearch}
                        onChange={e => setCaseSearch(e.target.value)}
                        placeholder="Tìm theo ID, tên case hoặc URL…"
                        style={{ maxWidth: 320 }}
                      />
                      <div className="seg-tabs">
                        {[['ALL', 'Tất cả'], ['FAILED', 'Lỗi gần nhất'], ['PASSED', 'Đạt']].map(([k, lbl]) => (
                          <button key={k} type="button" className={caseStatusFilter === k ? 'active' : ''} onClick={() => setCaseStatusFilter(k)}>
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    {filteredCommitted.map(g => (
                      <div key={g.slug} className="agent-card">
                        <div className="agent-card-head">
                          <strong style={{ fontSize: 13.5 }}>{g.useCase}</strong>
                          <span className="mono-badge">{g.testCases.length} cases</span>
                        </div>
                        {g.testCases.map(tc => {
                          const live = latestCaseStatusById[tc.id]
                          const st = live?.status || tc.status || 'PLANNED'
                          const isChecked = checkedCommittedIds.includes(tc.id)
                          return (
                            <div key={tc.id} className="plan-diff-row">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={e => setCheckedCommittedIds(prev => e.target.checked ? [...prev, tc.id] : prev.filter(x => x !== tc.id))}
                              />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <span className="mono-id">{tc.id}</span>
                                  <strong style={{ fontSize: 13 }}>{tc.name}</strong>
                                  <span className={`status-pill ${String(st).toLowerCase()}`}>{st}</span>
                                  {tc.priority && <span className="mono-badge subtle">{tc.priority}</span>}
                                </div>
                                <small style={{ fontSize: 11.5, color: 'var(--fg-tertiary)', fontFamily: 'var(--font-mono)' }}>
                                  {tc.httpMethod || 'GET'} {tc.targetUrl}
                                </small>
                              </div>
                              {live && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => {
                                    setSelectedCaseId(tc.id)
                                    setRunSubTab('replay')
                                    onTabChange?.('runs')
                                  }}
                                >
                                  Xem Replay →
                                </button>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                )}

                {committedTotal === 0 && (
                  <div className="empty-box" style={{ padding: '44px 20px' }}>
                    <FileTextIcon size={26} />
                    <strong>Chưa có Test Case chính thức</strong>
                    <p>Hãy xác nhận Khám phá và Áp dụng bộ kế hoạch từ tab <strong>Đề xuất Kế hoạch</strong> để đưa Test Cases vào đây.</p>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 5: TEST RUNS (LIVE REPLAY + MAP + BOTTLENECK + AI EXECUTIVE REPORT) */}
          {activeTab === 'runs' && (
            <div className="tab-panel-stack">
              <div className="surface-card" style={{ padding: '12px 16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13.5 }}>Phiên chạy:</strong>
                    {runs.length > 0 ? (
                      <select
                        aria-label="Chọn phiên chạy"
                        value={activeSuite?.id || ''}
                        onChange={e => void loadRunDetail(e.target.value)}
                        style={{ minWidth: 260, maxWidth: 380 }}
                      >
                        {runs.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name} · {s.passedCases}/{s.totalCases} đạt ({statusLabels[s.runStatus] || s.runStatus})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span style={{ fontSize: 12.5, color: 'var(--fg-tertiary)' }}>Chưa có phiên chạy nào</span>
                    )}
                    {activeSuite && (
                      <span className={`status-pill ${String(activeSuite.runStatus || 'IDLE').toLowerCase()}`}>
                        {statusLabels[activeSuite.runStatus] || activeSuite.runStatus}
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {isRunning && (
                      <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void stopRun()}>
                        <StopIcon size={13} /> Dừng
                      </button>
                    )}
                    {!isRunning && latestFailedIds.length > 0 && (
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void runCommittedTests(latestFailedIds)}>
                        <RefreshIcon size={13} /> Chạy lại {latestFailedIds.length} lỗi
                      </button>
                    )}
                    <div className="seg-tabs">
                      {[
                        ['replay', 'Replay & Bằng chứng', GlobeIcon],
                        ['graph', 'Bản đồ', GitBranchIcon],
                        ['bottleneck', 'Thông lượng', GaugeIcon],
                        ['report', 'Báo cáo AI', SparklesIcon],
                      ].map(([k, lbl, IconC]) => (
                        <button key={k} type="button" className={runSubTab === k ? 'active' : ''} onClick={() => setRunSubTab(k)}>
                          <IconC size={13} />
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {activeSuite ? (
                <>
                  {runSubTab === 'replay' && (
                    <div className="three-pane">
                      <section className="pane-box" aria-label="Danh sách Test Case đã chạy">
                        <div className="pane-head">
                          <h3>Kết quả ({activeSuite.passedCases}/{activeSuite.totalCases})</h3>
                        </div>
                        <div className="pane-scroll">
                          {(activeSuite.useCases || []).map(g => (
                            <div key={g.slug} className="uc-group">
                              <div className="uc-group-title">
                                <span className="uc-title-text">{g.useCase}</span>
                                <span className="mono-count">{g.testCases.length}</span>
                              </div>
                              {g.testCases.map(tc => {
                                const active = selectedRunCase?.id === tc.id
                                const StatusIcon = tc.status === 'PASSED' ? CheckCircleIcon : tc.status === 'FAILED' ? XCircleIcon : AlertTriangleIcon
                                return (
                                  <div
                                    key={tc.id}
                                    className={`case-row ${active ? 'selected' : ''}`}
                                    onClick={() => setSelectedCaseId(tc.id)}
                                    style={{ cursor: 'pointer' }}
                                  >
                                    <div className="case-row-top">
                                      <code>{tc.id}</code>
                                      <span className={`status-pill ${String(tc.status || 'PLANNED').toLowerCase()}`}>
                                        <StatusIcon size={11} />
                                        {statusLabels[tc.status] || tc.status}
                                      </span>
                                    </div>
                                    <strong>{tc.name}</strong>
                                    <small>{tc.httpMethod} {tc.targetUrl}{tc.latencyMs != null ? ` · ${tc.latencyMs}ms` : ''}</small>
                                  </div>
                                )
                              })}
                            </div>
                          ))}
                        </div>
                      </section>

                      <section className="pane-box" aria-label="Trình duyệt & Replay">
                        <div className="pane-head">
                          <h3>Trình duyệt &amp; Bước thao tác</h3>
                          {isRunning && <span className="mono-badge"><span className="pulse-dot" /> LIVE</span>}
                        </div>
                        <div className="pane-scroll">
                          <div className="browser-frame">
                            <div className="browser-chrome">
                              <div className="chrome-dots"><span /><span /><span /></div>
                              <div className="chrome-url">{activeBrowserUrl || 'about:blank'}</div>
                              {selectedRunCase?.preview?.httpStatus && <span className="mono-badge">HTTP {selectedRunCase.preview.httpStatus}</span>}
                            </div>
                            <div className="browser-viewport">
                              {activeScreenshot ? (
                                <img src={activeScreenshot} alt={`Trình duyệt tại ${activeBrowserUrl}`} />
                              ) : (
                                <div className="empty-box" style={{ border: 0 }}>
                                  <GlobeIcon size={24} />
                                  <strong>{isRunning ? 'Chromium đang mở trang…' : 'Chọn một Test Case để xem ảnh chụp'}</strong>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="step-timeline">
                            <span className="block-label">Nhật ký thao tác ({activeSteps.length})</span>
                            {activeSteps.map((s, idx) => (
                              <div key={idx} className="timeline-item">
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>#{s.stepNumber || idx + 1} {s.action || s}</span>
                                <span className={`status-pill ${String(s.status || 'PASSED').toLowerCase()}`}>{s.status || 'PASSED'}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </section>

                      <section className="pane-box" aria-label="Bằng chứng Lỗi & Mã Playwright">
                        <div className="pane-head">
                          <div className="seg-tabs">
                            <button type="button" className={rightInspectorTab === 'findings' ? 'active' : ''} onClick={() => setRightInspectorTab('findings')}>
                              <ShieldAlertIcon size={13} /> Bằng chứng ({runFindings.length})
                            </button>
                            <button type="button" className={rightInspectorTab === 'code' ? 'active' : ''} onClick={() => setRightInspectorTab('code')}>
                              <TerminalIcon size={13} /> Chi tiết &amp; Mã
                            </button>
                          </div>
                        </div>
                        <div className="pane-scroll">
                          {rightInspectorTab === 'findings' ? (
                            <FindingEvidencePanel findings={runFindings} selectedCaseId={selectedRunCase?.id || null} onCopyPrompt={t => copyText(t, 'Đã sao chép Fix Prompt')} />
                          ) : selectedRunCase ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                              <div className="agent-card">
                                <strong>{selectedRunCase.id} · {selectedRunCase.name}</strong>
                                <small style={{ color: 'var(--fg-secondary)' }}>{selectedRunCase.description}</small>
                                {selectedRunCase.failureSummary && <div className="alert-bar error" style={{ padding: '6px 10px' }}>{selectedRunCase.failureSummary}</div>}
                                <button type="button" className="btn btn-sm" disabled={aiExplaining} onClick={() => void explainCaseAi(selectedRunCase.id)}>
                                  <SparklesIcon size={13} />
                                  {aiExplaining ? 'Đang phân tích…' : 'Giải thích lỗi bằng AI'}
                                </button>
                                {selectedRunCase.diagnosis && (
                                  <div style={{ fontSize: 12.5, borderTop: '1px solid var(--border-hairline)', paddingTop: 6 }}>
                                    <p><strong>Nguyên nhân:</strong> {selectedRunCase.diagnosis.cause}</p>
                                    <p style={{ marginTop: 4 }}><strong>Đề xuất sửa:</strong> {selectedRunCase.diagnosis.fix}</p>
                                  </div>
                                )}
                              </div>
                              {selectedRunCase.playwrightCode && (
                                <pre className="code-pre" style={{ maxHeight: 260, overflow: 'auto' }}>{selectedRunCase.playwrightCode}</pre>
                              )}
                            </div>
                          ) : null}
                        </div>
                      </section>
                    </div>
                  )}

                  {runSubTab === 'graph' && (
                    <div className="surface-card">
                      <AgentActionGraph useCases={activeSuite.useCases || []} selectedCaseId={selectedRunCase?.id} onSelectCase={id => { setSelectedCaseId(id); setRunSubTab('replay') }} />
                    </div>
                  )}

                  {runSubTab === 'bottleneck' && (
                    <div className="surface-card">
                      <BottleneckPanel
                        report={activeSuite.bottleneckReport}
                        liveSamples={stream.liveBottleneckSamples}
                        running={activeSuite.runStatus === 'RUNNING_LOAD_PROBE'}
                        theme={theme}
                      />
                    </div>
                  )}

                  {runSubTab === 'report' && (
                    <AiRunReportPanel suite={activeSuite} onCopyText={copyText} />
                  )}
                </>
              ) : (
                <section className="empty-box" style={{ padding: '48px 20px' }}>
                  <PlayIcon size={26} />
                  <strong>Chưa có phiên chạy nào cho Project này</strong>
                  <p>Áp dụng kế hoạch hoặc bấm <strong>Chạy Suite</strong> từ tab Test Cases để bắt đầu kiểm thử tự hành.</p>
                </section>
              )}
            </div>
          )}

          {/* TAB 6: PROJECT INSIGHTS */}
          {activeTab === 'insights' && (
            <div className="tab-panel-stack">
              <div className="kpi-strip">
                <div className="kpi-tile">
                  <span>Điểm Chất lượng Mới nhất</span>
                  <strong>{latestAiReport?.qualityScore != null ? `${latestAiReport.qualityScore}/100` : '—'}</strong>
                  <small>{latestAiReport?.releaseReadiness || 'Chưa có báo cáo AI'}</small>
                </div>
                <div className="kpi-tile">
                  <span>Tỷ lệ Đạt</span>
                  <strong>{activeSuite && activeSuite.totalCases > 0 ? `${Math.round((activeSuite.passedCases / activeSuite.totalCases) * 100)}%` : '—'}</strong>
                  <small>{activeSuite ? `${activeSuite.passedCases}/${activeSuite.totalCases} cases` : 'Chưa chạy'}</small>
                </div>
                <div className="kpi-tile">
                  <span>Số lần chạy (Runs)</span>
                  <strong>{runs.length}</strong>
                  <small>{committedTotal} Test Cases đã lưu</small>
                </div>
                <div className="kpi-tile">
                  <span>Ngưỡng Thông lượng</span>
                  <strong>{activeSuite?.bottleneckReport ? `${number(activeSuite.bottleneckReport.safeThroughputRps, 1)} rps` : '—'}</strong>
                  <small>{activeSuite?.bottleneckReport?.primaryBottleneckEndpoint || 'Bật đo tải khi chạy'}</small>
                </div>
              </div>

              {latestAiReport ? (
                <>
                  <section className="surface-card">
                    <div className="card-head">
                      <div>
                        <h3>Hành động Tiếp theo (Next Steps)</h3>
                        <p>{latestAiReport.executiveSummary}</p>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {latestFailedIds.length > 0 && (
                          <button type="button" className="btn btn-primary btn-sm" disabled={busy || isRunning} onClick={() => void runCommittedTests(latestFailedIds)}>
                            <PlayIcon size={13} />
                            Chạy lại {latestFailedIds.length} case lỗi
                          </button>
                        )}
                        {latestAiReport.masterFixPrompt && (
                          <button type="button" className="btn btn-sm" onClick={() => copyText(latestAiReport.masterFixPrompt, 'Đã sao chép Master Fix Prompt')}>
                            <CopyIcon size={13} />
                            Sao chép Master Fix Prompt
                          </button>
                        )}
                      </div>
                    </div>
                  </section>

                  <AiRunReportPanel suite={activeSuite} onCopyText={copyText} />
                </>
              ) : (
                <section className="empty-box" style={{ padding: '48px 20px' }}>
                  <SparklesIcon size={26} />
                  <strong>Insights sẽ tổng hợp ngay sau khi hoàn tất phiên chạy đầu tiên</strong>
                  <p>Trang này hiển thị xu hướng chất lượng, hàng đợi lỗi phân loại theo nguyên nhân gốc và độ phủ Use Case của toàn Project.</p>
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Shared Plan / Cases Modal Form Editor */}
      {editTarget && (
        <div className="modal-backdrop" onClick={() => setEditTarget(null)}>
          <section className="modal-card modal-wide" role="dialog" aria-modal="true" aria-label="Chỉnh sửa danh sách Test Cases" onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ fontSize: 17 }}>Chỉnh sửa {editTarget === 'plan' ? 'Đề xuất Kế hoạch' : 'Test Cases đã lưu'}</h2>
              <button type="button" className="btn btn-sm" onClick={() => setEditTarget(null)}>Đóng</button>
            </div>
            <div style={{ maxHeight: 460, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {editDraft.map((g, gi) => (
                <div key={gi} className="agent-card">
                  <strong style={{ fontSize: 13 }}>{g.useCase}</strong>
                  {(g.testCases || []).map((tc, ti) => (
                    <div key={tc.id || ti} className="plan-case-grid">
                      <select
                        value={tc.priority || 'Medium'}
                        onChange={e => setEditDraft(prev => prev.map((gr, x) => x === gi ? { ...gr, testCases: gr.testCases.map((c, y) => y === ti ? { ...c, priority: e.target.value } : c) } : gr))}
                      >
                        <option value="High">High</option>
                        <option value="Medium">Medium</option>
                        <option value="Low">Low</option>
                      </select>
                      <input
                        value={tc.name || ''}
                        onChange={e => setEditDraft(prev => prev.map((gr, x) => x === gi ? { ...gr, testCases: gr.testCases.map((c, y) => y === ti ? { ...c, name: e.target.value } : c) } : gr))}
                      />
                      <input
                        value={tc.targetUrl || ''}
                        onChange={e => setEditDraft(prev => prev.map((gr, x) => x === gi ? { ...gr, testCases: gr.testCases.map((c, y) => y === ti ? { ...c, targetUrl: e.target.value } : c) } : gr))}
                      />
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setEditTarget(null)}>Hủy</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void saveEditedGroups()}>
                {busy ? 'Đang lưu…' : 'Lưu thay đổi'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
