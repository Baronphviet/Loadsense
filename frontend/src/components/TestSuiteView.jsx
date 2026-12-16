import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, date, number, statusLabels, suiteRunning } from '../api'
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
  ShieldAlertIcon,
  SparklesIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
  XCircleIcon,
} from './Icons'

const PROMPT_PRESETS = [
  ['Quét toàn diện luồng chính', ''],
  ['Biểu mẫu & Xác thực', 'Chỉ kiểm thử biểu mẫu và luồng đăng nhập: gửi rỗng, nhập sai định dạng email, ký tự đặc biệt và kiểm tra HTTP 400/500 cùng bảo mật cookie.'],
  ['Rà soát lỗi HTTP 400/500 & Bảo mật', 'Kiểm tra các API ngầm trả lỗi HTTP 400 Bad Request / 422 / 500, Soft-Error 200, Security Headers và phản chiếu dữ liệu an toàn.'],
]

export default function TestSuiteView({
  token,
  theme = 'light',
  selectedSuiteId = null,
  onSuiteIdChange,
  activeProject = null,
  onProjectUpdated,
  onBackToProjects,
}) {
  const [suites, setSuites] = useState([])
  const [initialSuite, setInitialSuite] = useState(null)
  const [targetUrl, setTargetUrl] = useState(activeProject?.baseUrl || 'http://localhost:8080/demo/echo')
  const [promptScope, setPromptScope] = useState('')
  const [enableLoadProbe, setEnableLoadProbe] = useState(false)
  const [loadProbeLevel, setLoadProbeLevel] = useState('STANDARD')
  const [authorized, setAuthorized] = useState(true)
  const [busy, setBusy] = useState(false)
  const [aiExplaining, setAiExplaining] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // Workspace Split & 3-Pane Studio State
  const [chatVisible, setChatVisible] = useState(true)
  const [selectedCaseId, setSelectedCaseId] = useState(null)
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [caseSearch, setCaseSearch] = useState('')
  const [selectedIds, setSelectedIds] = useState([])
  const [centerTab, setCenterTab] = useState('browser') // 'browser' | 'graph' | 'bottleneck' | 'report'
  const [rightTab, setRightTab] = useState('findings') // 'findings' | 'code'

  // Plan Editor Modal
  const [editMode, setEditMode] = useState(null) // null | 'form' | 'yaml'
  const [yamlDraft, setYamlDraft] = useState('')
  const [formGroupsDraft, setFormGroupsDraft] = useState([])

  const stream = useSuiteStream(initialSuite?.id || null, token, initialSuite)
  const activeSuite = stream.suite || initialSuite
  const isRunning = suiteRunning(activeSuite?.runStatus)
  const refreshedCompletedRunRef = useRef(null)

  // Sync Project targetUrl when activeProject changes
  useEffect(() => {
    if (activeProject?.baseUrl && !initialSuite) {
      setTargetUrl(activeProject.baseUrl)
    }
  }, [activeProject?.id, activeProject?.baseUrl, initialSuite])

  // UI-07 Fix: Always synchronize live suite progress back into switcher options & Project detail on completion
  useEffect(() => {
    if (!activeSuite?.id) return
    setSuites(prev => {
      const idx = prev.findIndex(s => s.id === activeSuite.id)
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
      if (idx === -1) return [nextItem, ...prev]
      return prev.map(s => (s.id === activeSuite.id ? { ...s, ...nextItem } : s))
    })
  }, [
    activeSuite?.id,
    activeSuite?.totalCases,
    activeSuite?.passedCases,
    activeSuite?.failedCases,
    activeSuite?.runningCases,
    activeSuite?.runStatus,
    activeSuite?.name,
    activeSuite?.targetUrl,
    activeSuite?.loadProbeEnabled,
    activeSuite?.loadProbeLevel,
    activeSuite?.updatedAt,
  ])

  const loadSuiteDetail = useCallback(async id => {
    if (!id) {
      setInitialSuite(null)
      return
    }
    try {
      const detail = await api(`/suites/${id}`, { token })
      setInitialSuite(detail)
      setTargetUrl(detail.targetUrl || activeProject?.baseUrl || '')
      setPromptScope(detail.promptScope || '')
      setEnableLoadProbe(Boolean(detail.loadProbeEnabled))
      if (detail.loadProbeLevel) setLoadProbeLevel(detail.loadProbeLevel)
    } catch (e) {
      setError(e.message)
    }
  }, [token, activeProject?.baseUrl])

  const loadSuites = useCallback(async (preferId = null) => {
    try {
      const list = await api('/suites', { token })
      const projectFiltered = activeProject?.id
        ? list.filter(s => s.projectId === activeProject.id)
        : list
      const effectiveList = projectFiltered.length ? projectFiltered : (activeProject?.id ? [] : list)
      setSuites(effectiveList)
      const pick = preferId || selectedSuiteId || effectiveList[0]?.id || null
      if (pick) {
        await loadSuiteDetail(pick)
      } else {
        setInitialSuite(null)
      }
    } catch (e) {
      setError(e.message)
    }
  }, [token, selectedSuiteId, activeProject?.id, loadSuiteDetail])

  useEffect(() => { void loadSuites() }, [loadSuites])

  useEffect(() => {
    if (selectedSuiteId && selectedSuiteId !== initialSuite?.id) {
      void loadSuiteDetail(selectedSuiteId)
    }
  }, [selectedSuiteId, initialSuite?.id, loadSuiteDetail])

  // Refresh Project messages when a live run reaches a terminal status
  useEffect(() => {
    if (
      activeProject?.id
      && activeSuite?.id
      && activeSuite?.runStatus === 'COMPLETED'
      && activeSuite?.aiReport
      && refreshedCompletedRunRef.current !== activeSuite.id
    ) {
      refreshedCompletedRunRef.current = activeSuite.id
      api(`/projects/${activeProject.id}`, { token })
        .then(p => onProjectUpdated?.(p))
        .catch(() => {})
    }
  }, [activeProject?.id, activeSuite?.id, activeSuite?.runStatus, activeSuite?.aiReport, token, onProjectUpdated])

  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(''), 4500)
      return () => clearTimeout(t)
    }
  }, [notice])

  useEffect(() => {
    if (activeSuite?.runStatus === 'RUNNING_LOAD_PROBE') {
      setCenterTab('bottleneck')
    }
  }, [activeSuite?.runStatus])

  // Show either live executed suite cases or the Project's proposed plan preview before first run
  const effectiveGroups = useMemo(() => {
    if (activeSuite?.useCases?.length) return activeSuite.useCases
    if (activeProject?.proposedPlan?.length) return activeProject.proposedPlan
    return []
  }, [activeSuite?.useCases, activeProject?.proposedPlan])

  const allCases = useMemo(
    () => effectiveGroups.flatMap(g => (g.testCases || []).map(tc => ({ ...tc, groupName: g.useCase, slug: g.slug }))),
    [effectiveGroups],
  )

  useEffect(() => {
    if (isRunning && stream.activeCaseId) {
      setSelectedCaseId(stream.activeCaseId)
    } else if (allCases.length && !allCases.some(c => c.id === selectedCaseId)) {
      setSelectedCaseId(allCases.find(c => c.status === 'FAILED')?.id || allCases[0].id)
    }
  }, [isRunning, stream.activeCaseId, allCases, selectedCaseId])

  const selectedCase = useMemo(
    () => allCases.find(c => c.id === selectedCaseId) || allCases[0] || null,
    [allCases, selectedCaseId],
  )

  const filteredGroups = useMemo(() => {
    const q = caseSearch.trim().toLowerCase()
    return effectiveGroups
      .map(g => ({
        ...g,
        testCases: (g.testCases || []).filter(tc => {
          if (statusFilter !== 'ALL' && tc.status !== statusFilter) return false
          if (q && !`${tc.id} ${tc.name} ${tc.targetUrl} ${tc.failureSummary || ''}`.toLowerCase().includes(q)) return false
          return true
        }),
      }))
      .filter(g => g.testCases.length > 0)
  }, [effectiveGroups, statusFilter, caseSearch])

  const findings = useMemo(
    () => (stream.liveFindings?.length ? stream.liveFindings : activeSuite?.findings || []),
    [stream.liveFindings, activeSuite?.findings],
  )

  const criticalOrHighCount = useMemo(
    () => findings.filter(f => f.severity === 'CRITICAL' || f.severity === 'HIGH').length,
    [findings],
  )

  async function startAutonomous(event) {
    event.preventDefault()
    if (isRunning) return
    setBusy(true)
    setError('')
    setNotice('')
    setSelectedIds([])
    setCenterTab('browser')
    setRightTab('findings')
    try {
      let created
      if (activeProject?.id) {
        created = await api(`/projects/${activeProject.id}/runs`, {
          token,
          method: 'POST',
          body: {
            promptScope,
            caseIds: null,
            enableLoadProbe,
            loadProbeLevel,
          },
        })
      } else {
        created = await api('/suites/autonomous', {
          token,
          method: 'POST',
          body: {
            targetUrl,
            promptScope,
            authorizedTarget: authorized,
            maxCases: 24,
            enableLoadProbe,
            loadProbeLevel,
          },
        })
      }
      setInitialSuite(created)
      onSuiteIdChange?.(created.id)
      setNotice('Đã khởi chạy Browser Agent kiểm thử tự hành.')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function stopAutonomous() {
    if (!activeSuite) return
    setBusy(true)
    try {
      const stopped = await api(`/suites/${activeSuite.id}/stop`, { token, method: 'POST', body: {} })
      setInitialSuite(stopped)
      setNotice('Đã gửi tín hiệu dừng phiên kiểm thử.')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function rerunSelectedCases() {
    if (!selectedIds.length) return
    setBusy(true)
    setError('')
    try {
      let updated
      if (activeProject?.id && activeProject?.proposedPlan?.length && !activeSuite) {
        updated = await api(`/projects/${activeProject.id}/runs`, {
          token,
          method: 'POST',
          body: { promptScope, caseIds: selectedIds, enableLoadProbe, loadProbeLevel },
        })
      } else if (activeSuite) {
        updated = await api(`/suites/${activeSuite.id}/run`, {
          token,
          method: 'POST',
          body: { caseIds: selectedIds },
        })
      }
      if (updated) {
        setInitialSuite(updated)
        onSuiteIdChange?.(updated.id)
        setNotice(`Đã chạy ${selectedIds.length} kịch bản đã chọn.`)
      }
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function deleteSuite() {
    if (!activeSuite) return
    setBusy(true)
    try {
      await api(`/suites/${activeSuite.id}`, { token, method: 'DELETE' })
      const rest = suites.filter(s => s.id !== activeSuite.id)
      setSuites(rest)
      const nextId = rest[0]?.id || null
      onSuiteIdChange?.(nextId)
      await loadSuiteDetail(nextId)
      setNotice('Đã xóa phiên kiểm thử.')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function explainSelectedWithAi() {
    if (!activeSuite || !selectedCase) return
    setAiExplaining(true)
    try {
      const updated = await api(`/suites/${activeSuite.id}/cases/${selectedCase.id}/ai-explain`, {
        token,
        method: 'POST',
        body: {},
      })
      setInitialSuite(updated)
      setNotice(`Đã cập nhật phân tích AI chuyên sâu cho ${selectedCase.id}.`)
    } catch (e) {
      setError(e.message)
    } finally {
      setAiExplaining(false)
    }
  }

  function openPlanEditor(mode = 'form') {
    setYamlDraft(activeSuite?.planYaml || '')
    setFormGroupsDraft(JSON.parse(JSON.stringify(effectiveGroups || [])))
    setEditMode(mode)
  }

  async function savePlanChanges() {
    setBusy(true)
    try {
      if (activeSuite && (!activeProject?.id || editMode === 'yaml')) {
        const body = editMode === 'yaml' ? { planYaml: yamlDraft } : { useCases: formGroupsDraft }
        const updated = await api(`/suites/${activeSuite.id}/plan`, { token, method: 'PUT', body })
        setInitialSuite(updated)
      }
      if (activeProject?.id && editMode === 'form') {
        const updatedProj = await api(`/projects/${activeProject.id}/plan`, {
          token,
          method: 'PUT',
          body: { useCases: formGroupsDraft },
        })
        onProjectUpdated?.(updatedProj)
      }
      setEditMode(null)
      setNotice('Đã lưu và đồng bộ kế hoạch kiểm thử.')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  function copyText(text, label) {
    navigator.clipboard?.writeText(text)
    setNotice(label)
  }

  const activeScreenshot = isRunning
    ? (stream.liveScreenshot || selectedCase?.preview?.screenshotDataUrl || '')
    : (selectedCase?.preview?.screenshotDataUrl || stream.liveScreenshot || '')

  const activeBrowserUrl = isRunning
    ? (stream.liveCurrentUrl || selectedCase?.preview?.finalUrl || activeSuite?.targetUrl || targetUrl)
    : (selectedCase?.preview?.finalUrl || selectedCase?.targetUrl || activeSuite?.targetUrl || targetUrl)

  const activeSteps = useMemo(() => {
    if (isRunning && stream.liveSteps.length) {
      return stream.liveSteps.filter(s => !selectedCase || s.caseId === selectedCase.id)
    }
    return selectedCase?.runLog || []
  }, [isRunning, stream.liveSteps, selectedCase])

  const totalDisplayedCases = activeSuite ? activeSuite.totalCases : allCases.length

  return (
    <div className="studio-stack">
      {/* Top Project Context & Run Switcher Bar (UI-07 Fix) */}
      <div className="workspace-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0 }}>
          {activeProject ? (
            <>
              <button type="button" className="btn btn-sm" onClick={onBackToProjects}>
                ← Dự án
              </button>
              <strong style={{ fontSize: 15 }}>{activeProject.name}</strong>
              <code style={{ fontSize: 11.5, color: 'var(--fg-tertiary)', overflowWrap: 'anywhere' }}>{activeProject.baseUrl}</code>
              {activeProject.githubRepoUrl && (
                <span className="mono-badge subtle">
                  <GitBranchIcon size={11} />
                  {activeProject.hasGithubToken ? 'GitHub Private' : 'GitHub'}
                </span>
              )}
              {activeProject.docsContext && (
                <span className="mono-badge subtle">
                  <FileTextIcon size={11} /> PRD/Docs
                </span>
              )}
              {activeProject.authRoles?.length > 0 && (
                <span className="mono-badge subtle">
                  <LockIcon size={11} /> {activeProject.authRoles.length} Role
                </span>
              )}
            </>
          ) : (
            <div>
              <strong style={{ fontSize: 15 }}>Workspace Kiểm thử Tự hành</strong>
              <small style={{ display: 'block', fontSize: 11.5, color: 'var(--fg-secondary)' }}>
                Khuyên dùng tạo Project ở mục Dự án để gắn GitHub/PRD và trò chuyện với Project Testing Agent.
              </small>
            </div>
          )}
        </div>

        <div className="project-run-bar">
          {activeProject && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setChatVisible(v => !v)}
            >
              <PanelLeftIcon size={13} />
              {chatVisible ? 'Ẩn Agent Chat' : 'Mở Agent Chat'}
            </button>
          )}
          {suites.length > 0 && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <select
                aria-label="Chọn phiên chạy"
                value={activeSuite?.id || ''}
                onChange={e => {
                  const id = e.target.value
                  onSuiteIdChange?.(id)
                  void loadSuiteDetail(id)
                }}
                style={{ minWidth: 230, maxWidth: 320 }}
              >
                {suites.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.passedCases}/{s.totalCases} đạt ({statusLabels[s.runStatus] || s.runStatus})
                  </option>
                ))}
              </select>
              {activeSuite && (
                <button type="button" className="btn btn-icon btn-danger" onClick={deleteSuite} disabled={busy || isRunning} title="Xóa phiên này" aria-label="Xóa phiên kiểm thử">
                  <TrashIcon size={14} />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="workspace-split">
        {activeProject && chatVisible && (
          <ProjectAgentChat
            project={activeProject}
            token={token}
            latestRun={activeSuite}
            onProjectUpdated={updated => onProjectUpdated?.(updated)}
            onRunStarted={started => {
              setInitialSuite(started)
              onSuiteIdChange?.(started.id)
              setCenterTab('browser')
            }}
            onOpenReport={() => setCenterTab('report')}
            onCopyText={(t, lbl) => copyText(t, lbl)}
          />
        )}

        <div className="workspace-main">
          {/* Quick Launch Bar */}
          <form className="launch-bar" onSubmit={startAutonomous}>
            <div className="launch-row-top">
              <div className="url-input-wrap">
                <GlobeIcon size={16} />
                <input
                  type="url"
                  value={targetUrl}
                  onChange={e => setTargetUrl(e.target.value)}
                  required
                  maxLength={2048}
                  readOnly={Boolean(activeProject?.id)}
                  placeholder="Dán URL website cần kiểm thử (hoặc cấu hình trong Project)"
                  aria-label="URL website cần kiểm thử"
                />
              </div>
              {isRunning ? (
                <button type="button" className="btn btn-danger" onClick={stopAutonomous} disabled={busy}>
                  <StopIcon size={15} />
                  Dừng phiên
                </button>
              ) : (
                <button type="submit" className="btn btn-primary" disabled={busy || !authorized}>
                  <PlayIcon size={15} />
                  {busy ? 'Đang khởi chạy…' : activeProject?.proposedPlan?.length ? 'Chạy Kế hoạch Project' : 'Bắt đầu kiểm thử'}
                </button>
              )}
            </div>

            <div className="launch-row-controls">
              <div className="prompt-scope-box">
                <input
                  type="text"
                  value={promptScope}
                  onChange={e => setPromptScope(e.target.value)}
                  maxLength={4000}
                  placeholder="Khoanh vùng Use Case (Prompt tùy chọn): ví dụ 'Chỉ kiểm thử đăng nhập sai định dạng và HTTP 400 trên form'"
                  aria-label="Phạm vi Use Case theo Prompt"
                />
                <div className="preset-row">
                  {PROMPT_PRESETS.map(([label, text]) => (
                    <button key={label} type="button" className="preset-chip" onClick={() => setPromptScope(text)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="probe-switch-card">
                <div className="switch-row">
                  <span className="switch-label">
                    <GaugeIcon size={15} />
                    Đo thông lượng &amp; Dò điểm nghẽn
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enableLoadProbe}
                    aria-label="Đo thông lượng và Dò điểm nghẽn"
                    className="switch-btn"
                    onClick={() => setEnableLoadProbe(prev => !prev)}
                  >
                    <span className="switch-thumb" />
                  </button>
                </div>
                {enableLoadProbe ? (
                  <div className="level-pills" role="group" aria-label="Cường độ đo tải">
                    {[['QUICK', 'Nhanh'], ['STANDARD', 'Tiêu chuẩn'], ['DEEP', 'Chuyên sâu']].map(([val, lbl]) => (
                      <button key={val} type="button" className={loadProbeLevel === val ? 'active' : ''} onClick={() => setLoadProbeLevel(val)}>
                        {lbl}
                      </button>
                    ))}
                  </div>
                ) : (
                  <small style={{ fontSize: 11.5, color: 'var(--fg-tertiary)' }}>
                    Bật để tự động tìm ngưỡng req/s an toàn &amp; endpoint nghẽn nhất.
                  </small>
                )}
              </div>
            </div>

            {!activeProject && (
              <div className="launch-meta-bar">
                <label className="check-inline">
                  <input type="checkbox" checked={authorized} onChange={e => setAuthorized(e.target.checked)} />
                  <span>Tôi xác nhận có quyền kiểm thử URL/hệ thống đích này.</span>
                </label>
              </div>
            )}
          </form>

          {error && <div className="alert-bar error" role="alert"><span>{error}</span><button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button></div>}
          {notice && <div className="alert-bar success" role="status"><span>{notice}</span></div>}

          {/* KPI Strip */}
          {activeSuite && (
            <div className="kpi-strip">
              <div className="kpi-tile">
                <span>Trạng thái phiên</span>
                <strong style={{ fontSize: 15, marginTop: 6 }}>{statusLabels[activeSuite.runStatus] || activeSuite.runStatus}</strong>
                <small>{activeSuite.lastRunAt ? `Cập nhật ${date(activeSuite.lastRunAt)}` : 'Phiên mới tạo'}</small>
              </div>
              <div className="kpi-tile">
                <span>Tiến độ Test Case</span>
                <strong>{activeSuite.passedCases}/{activeSuite.totalCases}</strong>
                <small>{activeSuite.failedCases} thất bại · {activeSuite.runningCases} đang chạy</small>
              </div>
              <div className="kpi-tile">
                <span>Lỗi &amp; Điểm AI</span>
                <strong>{findings.length} · {activeSuite.aiReport?.qualityScore != null ? `${activeSuite.aiReport.qualityScore}/100` : '—'}</strong>
                <small>{criticalOrHighCount} mức Nghiêm trọng / Cao</small>
              </div>
              <div className="kpi-tile">
                <span>Ngưỡng Thông lượng</span>
                <strong>
                  {activeSuite.bottleneckReport
                    ? `${number(activeSuite.bottleneckReport.safeThroughputRps, 1)} rps`
                    : enableLoadProbe || activeSuite.loadProbeEnabled ? 'Đang chờ đo' : 'Chưa bật'}
                </strong>
                <small>{activeSuite.bottleneckReport ? activeSuite.bottleneckReport.primaryBottleneckEndpoint : 'Tự động định vị điểm gãy'}</small>
              </div>
            </div>
          )}

          {/* 3-Pane Studio Workspace */}
          {activeSuite || effectiveGroups.length > 0 ? (
            <div className="three-pane">
              {/* LEFT PANE: UC & Test Cases */}
              <section className="pane-box" aria-label="Danh sách Use Case và Test Case">
                <div className="pane-head">
                  <h3>Use Cases ({totalDisplayedCases})</h3>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="btn btn-sm" onClick={() => openPlanEditor('form')} disabled={isRunning}>
                      <EditIcon size={13} />
                      Kế hoạch
                    </button>
                    {selectedIds.length > 0 && (
                      <button type="button" className="btn btn-primary btn-sm" onClick={rerunSelectedCases} disabled={busy || isRunning}>
                        Chạy ({selectedIds.length})
                      </button>
                    )}
                  </div>
                </div>

                <div className="case-filter-row">
                  <input
                    type="search"
                    value={caseSearch}
                    onChange={e => setCaseSearch(e.target.value)}
                    placeholder="Tìm ID, tên case hoặc URL…"
                    aria-label="Lọc danh sách test case"
                  />
                  <div className="seg-tabs" style={{ width: '100%' }}>
                    {[['ALL', 'Tất cả'], ['FAILED', 'Lỗi'], ['PASSED', 'Đạt']].map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        style={{ flex: 1, justifyContent: 'center' }}
                        className={statusFilter === k ? 'active' : ''}
                        onClick={() => setStatusFilter(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pane-scroll">
                  {filteredGroups.map(g => (
                    <div key={g.slug} className="uc-group">
                      <div className="uc-group-title">
                        <span className="uc-title-text">{g.useCase}</span>
                        <span className="mono-count">{g.testCases.length}</span>
                      </div>
                      {g.testCases.map(tc => {
                        const isSel = selectedCase?.id === tc.id
                        const st = String(tc.status || 'PLANNED').toLowerCase()
                        return (
                          <div key={tc.id} className={`case-row ${isSel ? 'selected' : ''}`}>
                            <div className="case-row-top">
                              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', minWidth: 0 }}>
                                <input
                                  type="checkbox"
                                  checked={selectedIds.includes(tc.id)}
                                  onChange={() => setSelectedIds(prev => (prev.includes(tc.id) ? prev.filter(x => x !== tc.id) : [...prev, tc.id]))}
                                  aria-label={`Chọn ${tc.id}`}
                                  style={{ width: 14, height: 14, flexShrink: 0 }}
                                />
                                <code style={{ fontSize: 11 }}>{tc.id}</code>
                              </label>
                              <span className={`status-pill ${st}`}>
                                {tc.status === 'PASSED' ? <CheckCircleIcon size={11} /> : tc.status === 'FAILED' ? <XCircleIcon size={11} /> : null}
                                {tc.status || 'PLANNED'}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSelectedCaseId(tc.id)}
                              style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 3 }}
                            >
                              <strong>{tc.name}</strong>
                              <small>{tc.httpMethod} {tc.targetUrl}{tc.latencyMs != null ? ` · ${tc.latencyMs}ms` : ''}</small>
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  ))}
                  {!filteredGroups.length && (
                    <div className="empty-box">
                      <p>{isRunning ? 'Browser Agent đang phân tích giao diện và lập kế hoạch…' : 'Chưa có Test Case khớp bộ lọc.'}</p>
                    </div>
                  )}
                </div>
              </section>

              {/* CENTER PANE: Browser / Flow Graph / Bottleneck / AI Report (UI-02 Fix) */}
              <section className="pane-box" aria-label="Màn hình trình duyệt, biểu đồ và báo cáo AI">
                <div className="pane-head">
                  <div className="seg-tabs">
                    <button type="button" className={centerTab === 'browser' ? 'active' : ''} onClick={() => setCenterTab('browser')}>
                      <GlobeIcon size={13} />
                      Browser
                    </button>
                    <button type="button" className={centerTab === 'graph' ? 'active' : ''} onClick={() => setCenterTab('graph')}>
                      <GitBranchIcon size={13} />
                      Bản đồ
                    </button>
                    <button type="button" className={centerTab === 'bottleneck' ? 'active' : ''} onClick={() => setCenterTab('bottleneck')}>
                      <GaugeIcon size={13} />
                      Thông lượng
                    </button>
                    <button type="button" className={centerTab === 'report' ? 'active' : ''} onClick={() => setCenterTab('report')}>
                      <SparklesIcon size={13} />
                      Báo cáo AI
                    </button>
                  </div>
                  {isRunning && (
                    <span className="mono-badge">
                      <span className="pulse-dot" />
                      {stream.connection === 'live' ? 'LIVE' : 'ĐANG CHẠY'}
                    </span>
                  )}
                </div>

                <div className="pane-scroll">
                  {centerTab === 'browser' && (
                    <div>
                      <div className="browser-frame">
                        <div className="browser-chrome">
                          <div className="chrome-dots"><span /><span /><span /></div>
                          <div className="chrome-url">{activeBrowserUrl || 'about:blank'}</div>
                          {selectedCase?.preview?.httpStatus ? (
                            <span className="mono-badge">HTTP {selectedCase.preview.httpStatus}</span>
                          ) : null}
                        </div>
                        <div className="browser-viewport">
                          {activeScreenshot ? (
                            <>
                              <img src={activeScreenshot} alt={`Trình duyệt tại ${activeBrowserUrl}`} />
                              {isRunning && stream.liveHighlightBox && (
                                <div
                                  className="highlight-overlay"
                                  style={{
                                    left: `${(stream.liveHighlightBox.x / 1280) * 100}%`,
                                    top: `${(stream.liveHighlightBox.y / 760) * 100}%`,
                                    width: `${Math.max(2, (stream.liveHighlightBox.width / 1280) * 100)}%`,
                                    height: `${Math.max(2, (stream.liveHighlightBox.height / 760) * 100)}%`,
                                  }}
                                />
                              )}
                            </>
                          ) : (
                            <div className="empty-box" style={{ border: 0 }}>
                              <GlobeIcon size={24} />
                              <strong>{isRunning ? 'Chromium đang mở trang và chụp bước đầu tiên…' : 'Chọn một Test Case hoặc chạy phiên để xem ảnh trình duyệt'}</strong>
                              <p>Mọi thao tác click, điền biểu mẫu và assertion đều chạy trên Chromium Pool song song.</p>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="step-timeline">
                        <span className="block-label" style={{ marginTop: 4 }}>Nhật ký thao tác từng bước ({activeSteps.length})</span>
                        {activeSteps.map((s, idx) => (
                          <div key={idx} className="timeline-item">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                              <span className="mono-badge">#{s.stepNumber || idx + 1}</span>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.action || s}</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                              {s.durationMs != null && <small className="mono-num" style={{ color: 'var(--fg-tertiary)' }}>{s.durationMs}ms</small>}
                              <span className={`status-pill ${String(s.status || 'PASSED').toLowerCase()}`}>{s.status || 'PLANNED'}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {centerTab === 'graph' && (
                    <AgentActionGraph
                      suite={activeSuite || { targetUrl }}
                      filteredGroups={filteredGroups}
                      onSelectCase={cid => setSelectedCaseId(cid)}
                    />
                  )}

                  {centerTab === 'bottleneck' && (
                    <BottleneckPanel
                      report={activeSuite?.bottleneckReport}
                      liveSamples={stream.liveBottleneckSamples}
                      running={activeSuite?.runStatus === 'RUNNING_LOAD_PROBE'}
                      theme={theme}
                    />
                  )}

                  {centerTab === 'report' && (
                    <AiRunReportPanel
                      suite={activeSuite}
                      onCopyText={(t, lbl) => copyText(t, lbl)}
                    />
                  )}
                </div>
              </section>

              {/* RIGHT PANE: Findings & Evidence / Code */}
              <section className="pane-box" aria-label="Bằng chứng lỗi và chi tiết kỹ thuật">
                <div className="pane-head">
                  <div className="seg-tabs">
                    <button type="button" className={rightTab === 'findings' ? 'active' : ''} onClick={() => setRightTab('findings')}>
                      <ShieldAlertIcon size={13} />
                      Bằng chứng ({findings.length})
                    </button>
                    <button type="button" className={rightTab === 'code' ? 'active' : ''} onClick={() => setRightTab('code')}>
                      <TerminalIcon size={13} />
                      Chi tiết &amp; Mã
                    </button>
                  </div>
                </div>

                <div className="pane-scroll">
                  {rightTab === 'findings' && (
                    <FindingEvidencePanel
                      findings={findings}
                      selectedCaseId={selectedCase?.id || null}
                      onCopyFixPrompt={(promptText, fid) => copyText(promptText, `Đã sao chép Fix Prompt cho ${fid}`)}
                    />
                  )}

                  {rightTab === 'code' && (
                    selectedCase ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <div className="surface-card" style={{ padding: 12 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <code className="mono-id">{selectedCase.id}</code>
                            {activeSuite && (
                              <button type="button" className="btn btn-sm" disabled={aiExplaining} onClick={explainSelectedWithAi}>
                                {aiExplaining ? 'Đang phân tích…' : 'Phân tích AI'}
                              </button>
                            )}
                          </div>
                          <h4 style={{ marginTop: 6, fontSize: 13.5 }}>{selectedCase.name}</h4>
                          <p style={{ fontSize: 12, color: 'var(--fg-secondary)', marginTop: 4 }}>
                            {selectedCase.diagnosis?.previewSummary || selectedCase.description}
                          </p>
                          {selectedCase.failureSummary && (
                            <p style={{ fontSize: 12, color: 'var(--status-fail)', marginTop: 6, display: 'flex', gap: 5, alignItems: 'center' }}>
                              <AlertTriangleIcon size={13} />
                              {selectedCase.failureSummary}
                            </p>
                          )}
                        </div>

                        {selectedCase.diagnosis?.fix && (
                          <div className="surface-card" style={{ padding: 12 }}>
                            <span className="block-label">Chẩn đoán &amp; Khắc phục</span>
                            <p style={{ fontSize: 12.5 }}>{selectedCase.diagnosis.cause}</p>
                            <p style={{ fontSize: 12.5, marginTop: 6, fontWeight: 500 }}>{selectedCase.diagnosis.fix}</p>
                          </div>
                        )}

                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                            <span className="block-label" style={{ marginBottom: 0 }}>Mã Playwright tái hiện</span>
                            {selectedCase.playwrightCode && (
                              <button type="button" className="btn btn-sm" onClick={() => copyText(selectedCase.playwrightCode, 'Đã sao chép mã Playwright')}>
                                <CopyIcon size={12} />
                                Sao chép
                              </button>
                            )}
                          </div>
                          <pre className="mono-pre">{selectedCase.playwrightCode || '// Mã Playwright sẽ sinh khi chạy thực thi'}</pre>
                        </div>
                      </div>
                    ) : (
                      <div className="empty-box"><p>Chọn một Test Case ở cột trái để xem chi tiết.</p></div>
                    )
                  )}
                </div>
              </section>
            </div>
          ) : (
            <section className="empty-box" style={{ padding: '44px 20px' }}>
              <GlobeIcon size={28} />
              <strong>{activeProject ? 'Project chưa có Kế hoạch hoặc Phiên chạy nào' : 'Chưa có phiên kiểm thử tự hành nào'}</strong>
              <p>
                {activeProject
                  ? 'Hãy bấm "Khám phá & Phân tích" trong khung Project Testing Agent bên trái để Agent quét ứng dụng, hỏi làm rõ và đề xuất bộ Test Plan.'
                  : 'Dán URL trang web vào ô phía trên và bấm Bắt đầu kiểm thử.'}
              </p>
            </section>
          )}
        </div>
      </div>

      {/* Plan Editor Modal (UI-09 Responsive Form <-> YAML) */}
      {editMode && (
        <div className="modal-backdrop" onClick={() => setEditMode(null)}>
          <section className="modal-card wide" role="dialog" aria-modal="true" aria-label="Chỉnh sửa Kế hoạch Kiểm thử" onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h2 style={{ fontSize: 17 }}>Chỉnh sửa Kế hoạch Kiểm thử</h2>
                <p style={{ fontSize: 12.5, color: 'var(--fg-secondary)' }}>Cập nhật danh sách Use Case và Test Case trước khi chạy lại.</p>
              </div>
              {activeSuite && (
                <div className="seg-tabs">
                  <button type="button" className={editMode === 'form' ? 'active' : ''} onClick={() => setEditMode('form')}>Form</button>
                  <button type="button" className={editMode === 'yaml' ? 'active' : ''} onClick={() => setEditMode('yaml')}>YAML</button>
                </div>
              )}
            </div>

            {editMode === 'yaml' ? (
              <textarea
                rows={16}
                value={yamlDraft}
                onChange={e => setYamlDraft(e.target.value)}
                style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}
              />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {formGroupsDraft.map((g, gi) => (
                  <div key={g.slug + gi} className="surface-card" style={{ padding: 12 }}>
                    <strong style={{ fontSize: 13 }}>{g.useCase}</strong>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                      {(g.testCases || []).map((tc, ci) => (
                        <div key={tc.id + ci} className="plan-case-grid">
                          <input
                            value={tc.id}
                            onChange={e => setFormGroupsDraft(prev => prev.map((grp, idx) => idx !== gi ? grp : { ...grp, testCases: grp.testCases.map((item, cIdx) => cIdx === ci ? { ...item, id: e.target.value } : item) }))}
                          />
                          <input
                            value={tc.name}
                            onChange={e => setFormGroupsDraft(prev => prev.map((grp, idx) => idx !== gi ? grp : { ...grp, testCases: grp.testCases.map((item, cIdx) => cIdx === ci ? { ...item, name: e.target.value } : item) }))}
                          />
                          <input
                            value={tc.targetUrl}
                            onChange={e => setFormGroupsDraft(prev => prev.map((grp, idx) => idx !== gi ? grp : { ...grp, testCases: grp.testCases.map((item, cIdx) => cIdx === ci ? { ...item, targetUrl: e.target.value } : item) }))}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setEditMode(null)}>Đóng</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={savePlanChanges}>
                {busy ? 'Đang lưu…' : 'Lưu thay đổi'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
