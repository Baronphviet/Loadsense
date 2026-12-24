import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { api, apiUpload, date, resolveMediaUrl, statusLabels, suiteRunning } from '../api'
import useSuiteStream from '../useSuiteStream'
import useWorkspaceSplit from '../useWorkspaceSplit'
import AgentActionGraph from './AgentActionGraph'
import AiRunReportPanel from './AiRunReportPanel'
import FindingEvidencePanel from './FindingEvidencePanel'
import GitHubConnectCard from './GitHubConnectCard'
import ProjectAgentChat from './ProjectAgentChat'
import ProjectBugTicketsPanel from './ProjectBugTicketsPanel'
import ProjectBrowserChecks from './ProjectBrowserChecks'
import ProjectDocsPanel, { resolveDocsStage } from './ProjectDocsPanel'
import {
  AlertTriangleIcon,
  BookOpenIcon,
  BugIcon,
  CheckCircleIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  FileTextIcon,
  GaugeIcon,
  GitBranchIcon,
  GlobeIcon,
  LayersIcon,
  LockIcon,
  MaximizeIcon,
  MinimizeIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  ShieldAlertIcon,
  SlidersIcon,
  SparklesIcon,
  StopIcon,
  TerminalIcon,
  WrenchIcon,
  XCircleIcon,
  XIcon,
} from './Icons'

const PINNED_TABS = [
  ['docs', 'Tài liệu', BookOpenIcon],
  ['setup', 'Thiết lập', SlidersIcon],
  ['exploration', 'Khám phá', GlobeIcon],
  ['plan', 'Kế hoạch', SparklesIcon],
]

const RESOURCE_TAB_META = {
  requirements: { label: 'Yêu cầu', Icon: BookOpenIcon },
  sources: { label: 'Sources', Icon: LayersIcon },
  cases: { label: 'Test Cases', Icon: FileTextIcon },
  runs: { label: 'Test Runs', Icon: PlayIcon },
  'browser-checks': { label: 'Kiểm thử trình duyệt', Icon: PlayIcon },
  bugs: { label: 'Bug Tickets', Icon: BugIcon },
  insights: { label: 'Insights', Icon: GaugeIcon },
  knowledge: { label: 'Bộ nhớ AI', Icon: BookOpenIcon },
}

export default function ProjectWorkspace({
  token,
  username = '',
  githubAccountsVersion = 0,
  onOpenSettings,
  project,
  activeTab = 'docs',
  openPages = [],
  onTabChange,
  onOpenPage,
  onClosePage,
  initialRunId = null,
  onProjectUpdated,
  onOpenFullDocs,
}) {
  const [rightVisible, setRightVisible] = useState(true)
  const [rightExpanded, setRightExpanded] = useState(false)
  const [mobilePane, setMobilePane] = useState('chat') // 'chat' | 'panel'
  const [openPageMenu, setOpenPageMenu] = useState(false)
  const [externalPrompt, setExternalPrompt] = useState(null)
  const { containerRef, width: chatWidth, separatorProps } = useWorkspaceSplit()
  const rightPanelId = useId()

  const [busy, setBusy] = useState(false)
  const [chatBusy, setChatBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // Run & Studio state (strictly scoped to this Project via key={project.id})
  const [runs, setRuns] = useState(project?.runs || [])
  const [selectedRunId, setSelectedRunId] = useState(initialRunId || project?.runs?.[0]?.id || null)
  const [initialSuite, setInitialSuite] = useState(null)
  const [selectedCaseId, setSelectedCaseId] = useState(null)
  const prevActiveCaseIdRef = useRef(null)
  const [runSubTab, setRunSubTab] = useState('replay') // 'replay' | 'graph' | 'report'
  const [rightInspectorTab, setRightInspectorTab] = useState('findings') // 'findings' | 'code'
  const [aiExplaining, setAiExplaining] = useState(false)
  const prevActiveTabRef = useRef(activeTab)
  const refreshedCompletedRunRef = useRef(null)

  // Setup & Sources Form State
  const [setupName, setSetupName] = useState(project?.name || '')
  const [setupUrl, setSetupUrl] = useState(project?.baseUrl || '')
  const [setupType, setSetupType] = useState(project?.projectType || 'UI')
  const [setupEnv, setSetupEnv] = useState(project?.environmentType || 'STAGING')
  const [setupDesc, setSetupDesc] = useState(project?.description || '')
  const [setupRepo, setSetupRepo] = useState(project?.githubRepoUrl || '')
  const [setupPat, setSetupPat] = useState('')
  const [setupDocs, setSetupDocs] = useState(project?.docsContext || '')
  const [newRole, setNewRole] = useState({ roleName: `account-${crypto.randomUUID().slice(0, 8)}`, username: '', password: '' })
  const [replacingRole, setReplacingRole] = useState(false)
  const [showAddRole, setShowAddRole] = useState(false)

  // Plan Diff selection state
  const [checkedPlanIds, setCheckedPlanIds] = useState(() => new Set())

  // Test Cases tab selection & filter state
  const [caseSearch, setCaseSearch] = useState('')
  const [caseStatusFilter, setCaseStatusFilter] = useState('ALL')
  const [checkedCommittedIds, setCheckedCommittedIds] = useState([])

  // V2 Requirements & State Graph
  const [requirements, setRequirements] = useState([])
  const [reqLoading, setReqLoading] = useState(false)
  const [stateGraph, setStateGraph] = useState(null)
  const [exploringV2, setExploringV2] = useState(false)
  const [showAddFact, setShowAddFact] = useState(false)

  // Form Modal Editor for either 'plan' or 'cases'
  const [editTarget, setEditTarget] = useState(null) // null | 'plan' | 'cases'
  const [editDraft, setEditDraft] = useState([])

  // Milestone 2: Product Memory (Memidex) & Staging-Gated Heal Proposals
  const [knowledgeItems, setKnowledgeItems] = useState([])
  const [healProposals, setHealProposals] = useState([])
  const [newFact, setNewFact] = useState({ kind: 'PRODUCT_FACT', scopePath: '/', title: '', summary: '' })

  // Thesis Milestone 2: Case Investigation & Manual Bug Tickets
  const [investigatingMode, setInvestigatingMode] = useState(null) // null | 'CAUSE' | 'FIX' | 'TICKET_DRAFT'
  const [investigationByCaseId, setInvestigationByCaseId] = useState({})
  const [bugDraft, setBugDraft] = useState(null)
  const [savingBug, setSavingBug] = useState(false)
  const [bugTicketsCount, setBugTicketsCount] = useState(0)

  const stream = useSuiteStream(initialSuite?.id || null, token, initialSuite)
  const activeSuite = stream.suite || initialSuite
  const isRunning = suiteRunning(activeSuite?.runStatus)
  const hasUrl = Boolean(project?.baseUrl && project.baseUrl.trim())
  const isDraftNoUrl = project?.onboardingStatus === 'DRAFT' && !hasUrl

  // Sync Setup form when project refreshes from server
  useEffect(() => {
    setSetupName(project?.name || '')
    setSetupUrl(project?.baseUrl || '')
    setSetupType(project?.projectType || 'UI')
    setSetupEnv(project?.environmentType || 'STAGING')
    setSetupDesc(project?.description || '')
    setSetupRepo(project?.githubRepoUrl || '')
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

  // Sync external initialRunId prop
  useEffect(() => {
    if (initialRunId) {
      setSelectedRunId(initialRunId)
    }
  }, [initialRunId])

  // Default to latest run only when no run is currently selected
  useEffect(() => {
    if (!selectedRunId && project?.runs?.[0]?.id) {
      setSelectedRunId(project.runs[0].id)
    }
  }, [selectedRunId, project?.runs])

  // Fetch suite detail whenever user or app selects a run
  useEffect(() => {
    if (!selectedRunId) return
    if (initialSuite?.id === selectedRunId) return
    void loadRunDetail(selectedRunId)
  }, [selectedRunId, loadRunDetail, initialSuite?.id])

  // Ensure clicking a resource item in the left sidebar reveals the panel on narrow screens
  useEffect(() => {
    if (prevActiveTabRef.current !== activeTab) {
      prevActiveTabRef.current = activeTab
      setRightVisible(true)
      setMobilePane('panel')
    }
  }, [activeTab])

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

  // Refresh parent project when live run reaches terminal state (updates caseStats immediately)
  useEffect(() => {
    const terminalRun = ['COMPLETED', 'FAILED', 'STOPPED'].includes(activeSuite?.runStatus)
    if (
      project?.id
      && activeSuite?.id
      && terminalRun
      && refreshedCompletedRunRef.current !== `${activeSuite.id}:${activeSuite.runStatus}`
    ) {
      refreshedCompletedRunRef.current = `${activeSuite.id}:${activeSuite.runStatus}`
      api(`/projects/${project.id}`, { token })
        .then(updated => onProjectUpdated?.(updated))
        .catch(() => {})
    }
  }, [project?.id, activeSuite?.id, activeSuite?.runStatus, token, onProjectUpdated])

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

  function focusRightTab(tabId) {
    setRightVisible(true)
    setMobilePane('panel')
    if (RESOURCE_TAB_META[tabId]) {
      onOpenPage?.(tabId)
    } else {
      onTabChange?.(tabId)
    }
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
    if (!newRole.username.trim() || !newRole.password) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(`/projects/${project.id}`, {
        token,
        method: 'PUT',
        body: { authRoles: [newRole] },
      })
      setNewRole({ roleName: `account-${crypto.randomUUID().slice(0, 8)}`, username: '', password: '' })
      setReplacingRole(false)
      setShowAddRole(false)
      onProjectUpdated?.(updated)
      setNotice('Đã mã hóa AES-256-GCM và lưu tài khoản RBAC.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function removeSecretRbacRole(roleName) {
    setBusy(true)
    setError('')
    try {
      const updated = await api(`/projects/${project.id}/auth-roles/${encodeURIComponent(roleName)}`, { token, method: 'DELETE' })
      onProjectUpdated?.(updated)
      setNotice('Đã xóa tài khoản đăng nhập.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleDocsFileUpload(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 10 * 1024 * 1024) {
      setError('Tài liệu vượt quá giới hạn tối đa 10 MB.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await apiUpload(`/projects/${project.id}/docs/upload`, { token, file })
      const updated = await refreshProject()
      setSetupDocs(updated?.docsContext || '')
      setNotice(`Đã nạp ${res?.docMeta?.filename || file.name} (${res?.docMeta?.pageCount || 1} trang).`)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function triggerConfirmAndExplore() {
    if (!setupUrl.trim() && !project?.baseUrl) {
      setError('Vui lòng nhập URL đích trước khi Tạo Dự án & Khám phá.')
      focusRightTab('setup')
      return
    }
    setBusy(true)
    setError('')
    try {
      // Save unsaved setupUrl / projectType / environmentType changes if edited
      if (setupUrl.trim() && setupUrl.trim() !== (project?.baseUrl || '')) {
        const saved = await api(`/projects/${project.id}`, {
          token,
          method: 'PUT',
          body: {
            name: setupName.trim() || undefined,
            baseUrl: setupUrl.trim(),
            projectType: setupType,
            environmentType: setupEnv,
          },
        })
        onProjectUpdated?.(saved)
      }
      focusRightTab('exploration')
      const res = await api(`/projects/${project.id}/agent/chat`, {
        token,
        method: 'POST',
        body: {
          message: 'Xác nhận Thiết lập & Khám phá ứng dụng',
          cardAction: { type: 'CONFIRM_SETUP_AND_EXPLORE' },
        },
      })
      if (res.project) onProjectUpdated?.(res.project)
      focusRightTab('plan')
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
        setSelectedRunId(res.startedRun.id)
        setInitialSuite(res.startedRun)
        setRightInspectorTab('findings')
        setRunSubTab('replay')
        focusRightTab('runs')
        setNotice('Đã lưu Test Cases và khởi chạy phiên kiểm thử!')
      } else {
        focusRightTab('cases')
        setNotice('Đã áp dụng kế hoạch vào Test Cases.')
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

  const loadKnowledge = useCallback(async () => {
    if (!project?.id || !token) return
    try {
      const list = await api(`/projects/${project.id}/knowledge`, { token })
      setKnowledgeItems(Array.isArray(list) ? list : [])
    } catch {
      setKnowledgeItems([])
    }
  }, [project?.id, token])

  const loadHealProposals = useCallback(async () => {
    if (!project?.id || !token) return
    try {
      const list = await api(`/projects/${project.id}/heal-proposals?status=PENDING`, { token })
      setHealProposals(Array.isArray(list) ? list : [])
    } catch {
      setHealProposals([])
    }
  }, [project?.id, token])

  const loadBugCount = useCallback(async () => {
    if (!project?.id || !token) return
    try {
      const list = await api(`/projects/${project.id}/bugs`, { token })
      setBugTicketsCount(Array.isArray(list) ? list.length : 0)
    } catch {
      setBugTicketsCount(0)
    }
  }, [project?.id, token])

  useEffect(() => {
    void loadBugCount()
  }, [loadBugCount])

  const loadRequirements = useCallback(async () => {
    if (!project?.id || !token) return
    setReqLoading(true)
    try {
      const list = await api(`/projects/${project.id}/requirements`, { token })
      setRequirements(Array.isArray(list) ? list : [])
    } catch {
      setRequirements([])
    } finally {
      setReqLoading(false)
    }
  }, [project?.id, token])

  const loadStateGraph = useCallback(async () => {
    if (!project?.id || !token) return
    try {
      const sg = await api(`/projects/${project.id}/state-graph`, { token })
      setStateGraph(sg && typeof sg === 'object' ? sg : null)
    } catch {
      setStateGraph(null)
    }
  }, [project?.id, token])

  async function handleExtractRequirements() {
    if (!project?.id) return
    setReqLoading(true)
    setError('')
    try {
      const list = await api(`/projects/${project.id}/requirements/extract`, { token, method: 'POST', body: {} })
      setRequirements(Array.isArray(list) ? list : [])
      setNotice('Đã trích xuất yêu cầu từ PRD/ngữ cảnh.')
    } catch (err) {
      setError(err.message)
    } finally {
      setReqLoading(false)
    }
  }

  async function handleConfirmRequirement(reqCode) {
    if (!project?.id || !reqCode) return
    setBusy(true)
    setError('')
    try {
      await api(`/projects/${project.id}/requirements/${encodeURIComponent(reqCode)}`, {
        token,
        method: 'PUT',
        body: { confirmed: true },
      })
      await loadRequirements()
      setNotice(`Đã xác nhận yêu cầu ${reqCode}.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleExploreV2() {
    if (!project?.id || !hasUrl) return
    setExploringV2(true)
    setError('')
    try {
      const res = await api(`/projects/${project.id}/explore-v2`, { token, method: 'POST', body: {} })
      setStateGraph(res?.stateGraph || res || null)
      setNotice('Đã hoàn tất khám phá đa vai trò (State Graph).')
    } catch (err) {
      setError(err.message)
    } finally {
      setExploringV2(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'knowledge') void loadKnowledge()
    if (activeTab === 'runs') void loadHealProposals()
    if (activeTab === 'requirements') void loadRequirements()
    if (activeTab === 'exploration') void loadStateGraph()
  }, [activeTab, loadKnowledge, loadHealProposals, loadRequirements, loadStateGraph, activeSuite?.runStatus])

  async function handleAddKnowledge(e) {
    e.preventDefault()
    if (!newFact.title.trim()) return
    setBusy(true)
    setError('')
    try {
      await api(`/projects/${project.id}/knowledge`, {
        token,
        method: 'POST',
        body: {
          kind: newFact.kind,
          scopePath: newFact.scopePath || '/',
          title: newFact.title.trim(),
          content: newFact.summary.trim() ? { summary: newFact.summary.trim() } : {},
          status: 'ACTIVE',
        },
      })
      setNewFact({ kind: 'PRODUCT_FACT', scopePath: '/', title: '', summary: '' })
      setShowAddFact(false)
      await loadKnowledge()
      setNotice('Đã lưu tri thức sản phẩm mới vào Bộ nhớ AI.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleKnowledgeStatus(itemId, status) {
    setBusy(true)
    try {
      await api(`/projects/${project.id}/knowledge/${itemId}`, {
        token,
        method: 'PATCH',
        body: { status },
      })
      await loadKnowledge()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteKnowledge(itemId) {
    setBusy(true)
    try {
      await api(`/projects/${project.id}/knowledge/${itemId}`, { token, method: 'DELETE' })
      await loadKnowledge()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleResolveHeal(proposalId, decision) {
    setBusy(true)
    setError('')
    try {
      await api(`/projects/${project.id}/heal-proposals/${proposalId}/${decision}`, {
        token,
        method: 'POST',
      })
      await loadHealProposals()
      if (decision === 'approve') {
        await refreshProject()
        setNotice('Đã chấp nhận Heal Proposal — cập nhật Test Case và Locator Cache.')
      } else {
        setNotice('Đã từ chối Heal Proposal.')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleGateRunDraft() {
    if (isRunning || checkedPlanIds.size === 0) return
    setBusy(true)
    setError('')
    try {
      const started = await api(`/projects/${project.id}/runs`, {
        token,
        method: 'POST',
        body: {
          caseIds: Array.from(checkedPlanIds),
          enableLoadProbe: false,
          loadProbeLevel: 'STANDARD',
          gateRun: true,
        },
      })
      setSelectedRunId(started.id)
      setInitialSuite(started)
      setRunSubTab('replay')
      focusRightTab('runs')
      setNotice('Đang chạy thử nháp (Gate Run) — không tính vào lịch sử pass-rate.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleExportJunit() {
    if (!activeSuite?.id) return
    try {
      const xml = await api(`/suites/${activeSuite.id}/junit`, { token, raw: true })
      const blob = new Blob([xml], { type: 'application/xml;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `loadsense-junit-${activeSuite.id.slice(0, 8)}.xml`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(err.message)
    }
  }

  const latestGateReport = useMemo(() => {
    const msgs = project?.messages || []
    for (let i = msgs.length - 1; i >= 0; i--) {
      const gr = msgs[i]?.cardPayload?.gateReport || msgs[i]?.cardPayload?.diff?.gateReport
      if (msgs[i]?.cardType === 'PLAN_DIFF' && gr) {
        return gr
      }
    }
    return null
  }, [project?.messages])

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
          enableLoadProbe: false,
          loadProbeLevel: 'STANDARD',
        },
      })
      setSelectedRunId(started.id)
      setInitialSuite(started)
      setRightInspectorTab('findings')
      setRunSubTab('replay')
      focusRightTab('runs')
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

  async function investigateCase(tc, mode) {
    if (!activeSuite?.id || !tc?.id) return
    setInvestigatingMode(mode)
    setError('')
    try {
      const res = await api(`/suites/${activeSuite.id}/cases/${tc.id}/investigate`, {
        token,
        method: 'POST',
        body: { mode },
      })
      setInvestigationByCaseId(prev => ({
        ...prev,
        [tc.id]: { ...(prev[tc.id] || {}), ...res },
      }))
      setRightInspectorTab('code')
      if (mode === 'TICKET_DRAFT') {
        const d = res.ticketDraft || {}
        setBugDraft({
          suiteId: activeSuite.id,
          caseId: d.caseId || tc.id,
          caseName: d.caseName || tc.name || '',
          title: d.title || `[${tc.id}] ${tc.name}`,
          severity: d.severity || 'HIGH',
          environmentName: project?.environmentType || 'default',
          targetUrl: d.targetUrl || tc.targetUrl || project?.baseUrl || '',
          rootCause: d.rootCause || res.rootCause || '',
          proposedFix: d.proposedFix || res.proposedFix || '',
          fixPrompt: d.fixPrompt || res.fixPrompt || '',
          stepsToReproduce: Array.isArray(d.stepsToReproduce) ? d.stepsToReproduce : [],
          expectedResult: d.expectedResult || tc.description || '',
          actualResult: d.actualResult || tc.failureSummary || '',
          evidenceFrames: Array.isArray(d.evidenceFrames) ? d.evidenceFrames : [],
          fingerprint: d.fingerprint || '',
        })
      } else {
        setNotice(mode === 'CAUSE' ? `Đã tìm nguyên nhân gốc cho ${tc.id}.` : `Đã đề xuất hướng khắc phục cho ${tc.id}.`)
        void loadRunDetail(activeSuite.id)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setInvestigatingMode(null)
    }
  }

  async function saveBugTicket(e) {
    e?.preventDefault()
    if (!bugDraft || !project?.id) return
    setSavingBug(true)
    setError('')
    try {
      const saved = await api(`/projects/${project.id}/bugs`, {
        token,
        method: 'POST',
        body: bugDraft,
      })
      setBugDraft(null)
      await loadBugCount()
      setNotice(`Đã lưu ${saved.ticketCode} vào mục Bug Tickets của dự án ${project.name}.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setSavingBug(false)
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

  const runCases = useMemo(
    () => (activeSuite?.useCases || []).flatMap(g => (g.testCases || []).map(tc => ({ ...tc, groupName: g.useCase, slug: g.slug }))),
    [activeSuite?.useCases],
  )

  useEffect(() => {
    if (isRunning && stream.activeCaseId && stream.activeCaseId !== prevActiveCaseIdRef.current) {
      prevActiveCaseIdRef.current = stream.activeCaseId
      setSelectedCaseId(stream.activeCaseId)
    } else if (!isRunning) {
      prevActiveCaseIdRef.current = null
      if (runCases.length && !runCases.some(c => c.id === selectedCaseId)) {
        setSelectedCaseId(runCases.find(c => c.status === 'FAILED')?.id || runCases[0].id)
      }
    }
  }, [isRunning, stream.activeCaseId, runCases, selectedCaseId])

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

  const latestAiReport = activeSuite?.aiReport || null
  const latestFailedIds = runCases.filter(c => c.status === 'FAILED').map(c => c.id)
  const docsStage = resolveDocsStage(project)

  return (
    <div className="studio-stack">
      {error && <div className="alert-bar error" role="alert"><span>{error}</span><button type="button" className="btn btn-sm" onClick={() => setError('')}>Đóng</button></div>}
      {notice && <div className="alert-bar success" role="status"><span>{notice}</span></div>}

      {/* Mobile / Narrow Switcher */}
      <div className="mobile-pane-switch">
        <div className="seg-tabs" style={{ width: '100%' }}>
          <button type="button" className={mobilePane === 'chat' ? 'active' : ''} style={{ flex: 1 }} onClick={() => setMobilePane('chat')}>
            Agent Chat
          </button>
          <button
            type="button"
            className={mobilePane === 'panel' ? 'active' : ''}
            style={{ flex: 1 }}
            onClick={() => {
              setRightVisible(true)
              setMobilePane('panel')
            }}
          >
            {RESOURCE_TAB_META[activeTab]?.label || PINNED_TABS.find(t => t[0] === activeTab)?.[1] || 'Tài liệu'}
          </button>
        </div>
      </div>

      <div ref={containerRef} style={{ '--workspace-chat-width': `${chatWidth}px` }} className={`workspace-split ${rightExpanded ? 'right-expanded' : ''} ${!rightVisible ? 'right-hidden' : ''} mobile-${mobilePane}`}>
        <ProjectAgentChat
          project={project}
          token={token}
          username={username}
          githubAccountsVersion={githubAccountsVersion}
          onOpenSettings={onOpenSettings}
          latestRun={activeSuite}
          activeRun={activeSuite}
          isRunning={isRunning}
          externalPrompt={externalPrompt}
          rightPanelVisible={rightVisible}
          onToggleRightPanel={() => setRightVisible(true)}
          onProjectUpdated={onProjectUpdated}
          onRunStarted={started => {
            setSelectedRunId(started.id)
            setInitialSuite(started)
            setRightInspectorTab('findings')
            setRunSubTab('replay')
            focusRightTab('runs')
          }}
          onSelectTab={t => focusRightTab(t)}
          onApplyPlan={handleApplyPlan}
          onRejectPlan={handleRejectPlan}
          onNewSession={handleNewSession}
          onCopyText={copyText}
          onBusyChange={setChatBusy}
        />

        {rightVisible && !rightExpanded && (
          <div
            {...separatorProps}
            className="workspace-separator"
            aria-controls={rightPanelId}
            title="Kéo hoặc dùng phím mũi tên để đổi độ rộng. Nhấp đúp để đặt lại."
          ><span aria-hidden="true" /></div>
        )}

        {rightVisible && (
          <section id={rightPanelId} className="right-fixed-panel" aria-label="Khung Tài liệu và Công cụ Dự án">
            {/* TestSprite-Style Unified Tab Bar: 4 Pinned Agent Tabs | Closable Resource Tabs | Expand / Hide */}
            <header className="right-panel-tabbar">
              <div className="tabbar-groups">
                <div className="tabbar-pinned" role="tablist" aria-label="Khung cố định cạnh Agent">
                  {PINNED_TABS.map(([id, label, IconComp]) => {
                    const badge =
                      id === 'plan' && proposedTotal > 0
                        ? `+${proposedTotal}`
                        : id === 'exploration' && project?.explorationNotes?.pagesVisited?.length
                          ? project.explorationNotes.pagesVisited.length
                          : null
                    return (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === id}
                        className={`panel-tab ${activeTab === id ? 'active' : ''}`}
                        onClick={() => focusRightTab(id)}
                      >
                        <IconComp size={13} />
                        <span>{label}</span>
                        {badge != null && <span className="tab-pill-count">{badge}</span>}
                      </button>
                    )
                  })}
                </div>

                <span className="tabbar-divider" aria-hidden="true" />

                <div className="tabbar-pages" role="tablist" aria-label="Trang tài nguyên mở kèm">
                  {openPages.map(pageKey => {
                    const meta = RESOURCE_TAB_META[pageKey]
                    if (!meta) return null
                    const IconComp = meta.Icon
                    return (
                      <div key={pageKey} className={`resource-tab-pill ${activeTab === pageKey ? 'active' : ''}`}>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeTab === pageKey}
                          className="resource-tab-btn"
                          onClick={() => focusRightTab(pageKey)}
                        >
                          <IconComp size={13} />
                          <span>{meta.label}</span>
                        </button>
                        <button
                          type="button"
                          className="resource-tab-close"
                          aria-label={`Đóng tab ${meta.label}`}
                          onClick={() => onClosePage?.(pageKey)}
                        >
                          <XIcon size={11} />
                        </button>
                      </div>
                    )
                  })}

                  <div className="open-page-wrap">
                    <button
                      type="button"
                      className="btn-icon"
                      style={{ width: 28, minHeight: 28 }}
                      title="Mở trang tài nguyên cạnh Chat"
                      aria-label="Mở trang tài nguyên"
                      disabled={isDraftNoUrl}
                      onClick={() => setOpenPageMenu(v => !v)}
                    >
                      <PlusIcon size={13} />
                    </button>
                    {openPageMenu && (
                      <div className="open-page-menu" role="menu">
                        {Object.entries(RESOURCE_TAB_META).map(([k, meta]) => {
                          const IconComp = meta.Icon
                          return (
                            <button
                              key={k}
                              type="button"
                              role="menuitem"
                              className="slash-item"
                              onClick={() => {
                                setOpenPageMenu(false)
                                focusRightTab(k)
                              }}
                            >
                              <IconComp size={13} />
                              <span>{meta.label}</span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="tabbar-controls">
                <button
                  type="button"
                  className="btn-icon"
                  style={{ width: 28, minHeight: 28 }}
                  onClick={() => setRightExpanded(v => !v)}
                  title={rightExpanded ? 'Thu nhỏ lại song song Chat' : 'Mở rộng toàn màn hình'}
                  aria-label={rightExpanded ? 'Thu nhỏ khung phải' : 'Mở rộng khung phải'}
                >
                  {rightExpanded ? <MinimizeIcon size={13} /> : <MaximizeIcon size={13} />}
                </button>
                <button
                  type="button"
                  className="btn-icon"
                  style={{ width: 28, minHeight: 28 }}
                  onClick={() => {
                    setRightExpanded(false)
                    setRightVisible(false)
                    setMobilePane('chat')
                  }}
                  title="Ẩn khung bên phải"
                  aria-label="Ẩn khung bên phải"
                >
                  <XIcon size={13} />
                </button>
              </div>
            </header>

            <div className="right-panel-body">
              {/* PINNED TAB 1: FIXED CONTEXTUAL DOCS */}
              {activeTab === 'docs' && (
                <ProjectDocsPanel
                  stage={docsStage}
                  project={project}
                  onAskAgent={(text, autoSend = false) => {
                    setExternalPrompt({ text, autoSend, ts: Date.now() })
                    setMobilePane('chat')
                  }}
                  onOpenFullDocs={onOpenFullDocs}
                  onSelectTab={t => focusRightTab(t)}
                />
              )}

              {/* PINNED TAB 2: CLEAN SETUP SHEET */}
              {activeTab === 'setup' && (
                <div className="tab-panel-stack">
                  <div className="setup-status-strip">
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: 13.5 }}>
                        {project.name} · {project.onboardingStatus === 'DRAFT' ? 'Đề xuất chưa tạo xong' : 'Đang hoạt động'}
                      </strong>
                      <small style={{ display: 'block', fontSize: 12, color: 'var(--fg-secondary)' }}>
                        {project.authRoles?.length > 0
                          ? `Đã gắn ${project.authRoles.length} tài khoản RBAC`
                          : 'Chưa gắn tài khoản test — chỉ kiểm thử các trang công khai'}
                      </small>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                      <button type="button" className="btn btn-sm" onClick={() => focusRightTab('docs')}>
                        <BookOpenIcon size={13} /> Tài liệu
                      </button>
                      <button type="button" className="btn btn-primary btn-sm" disabled={busy || !setupUrl.trim()} onClick={() => void triggerConfirmAndExplore()}>
                        <SparklesIcon size={13} />
                        {project.onboardingStatus === 'DRAFT' ? 'Tạo Dự án & Khám phá' : 'Khám phá lại'}
                      </button>
                    </div>
                  </div>

                  <form onSubmit={saveSetup} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <section className="surface-card">
                      <span className="block-label" style={{ marginBottom: 8 }}>Cấu hình Dự án</span>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <label className="field-label">
                          Tên Dự án
                          <input value={setupName} onChange={e => setSetupName(e.target.value)} required maxLength={160} placeholder="Tên dự án…" />
                        </label>
                        <label className="field-label">
                          URL Ứng dụng Đích
                          <input
                            type="url"
                            value={setupUrl}
                            onChange={e => setSetupUrl(e.target.value)}
                            placeholder="http://localhost:3000"
                            maxLength={2048}
                          />
                        </label>
                        <label className="field-label">
                          Loại hệ thống
                          <select value={setupType} onChange={e => setSetupType(e.target.value)}>
                            <option value="UI">UI (Frontend Web)</option>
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
                    </section>

                    <section className="surface-card">
                      <div className="card-head" style={{ marginBottom: 8 }}>
                        <div>
                          <h3>Ngữ cảnh tóm tắt (Context)</h3>
                          <p>Quản lý chi tiết mã nguồn GitHub, tài liệu PRD và tài khoản RBAC trong mục Sources.</p>
                        </div>
                        <button type="button" className="btn btn-sm" disabled={isDraftNoUrl} onClick={() => focusRightTab('sources')}>
                          <LayersIcon size={13} /> Quản lý Sources →
                        </button>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
                        <div className="context-summary-row">
                          <GitBranchIcon size={14} />
                          <span style={{ flex: 1 }}>
                            <strong>GitHub Repo:</strong> {project.githubRepoUrl || 'Chưa kết nối (có thể gửi link qua khung chat hoặc Sources)'}
                          </span>
                        </div>
                        <div className="context-summary-row">
                          <FileTextIcon size={14} />
                          <span style={{ flex: 1 }}>
                            <strong>Tài liệu PRD / OpenAPI:</strong> {project.docsContext ? `Đã gắn (${project.docsContext.length} ký tự)` : 'Chưa có tài liệu đính kèm'}
                          </span>
                        </div>
                        <div className="context-summary-row">
                          <LockIcon size={14} />
                          <span style={{ flex: 1 }}>
                            <strong>Tài khoản RBAC:</strong> {project.authRoles?.length ? `${project.authRoles.length} vai trò đã mã hóa` : 'Chưa cấu hình (chỉ test trang công khai)'}
                          </span>
                        </div>
                      </div>
                    </section>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                      <button type="submit" className="btn btn-sm" disabled={busy}>
                        {busy ? 'Đang lưu…' : 'Lưu Thiết lập'}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* PINNED TAB 3: EXPLORATION & NOTES */}
              {activeTab === 'exploration' && (
                <div className="tab-panel-stack">
                  <section className="surface-card">
                    <div className="card-head">
                      <div>
                        <h3>Ghi chú Khám phá Ứng dụng (Exploration)</h3>
                        <p>Agent lưu lại toàn bộ trang đã mở, biểu mẫu phát hiện và tiêu chuẩn đúng để mọi Phiên Agent dùng chung.</p>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn-sm" disabled={exploringV2 || !hasUrl} onClick={() => void handleExploreV2()}>
                          <GlobeIcon size={13} />
                          {exploringV2 ? 'Đang quét…' : 'Khám phá đa vai trò'}
                        </button>
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy || chatBusy || !hasUrl} onClick={() => void triggerConfirmAndExplore()}>
                          <RefreshIcon size={13} />
                          Khám phá &amp; Lập kế hoạch
                        </button>
                      </div>
                    </div>

                    {stateGraph && (
                      <div className="agent-card" style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                          <strong style={{ fontSize: 13 }}>Sơ đồ Trạng thái Ứng dụng (State Graph)</strong>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <span className="mono-badge">{(stateGraph.rolesExplored || stateGraph.roles || []).length} vai trò</span>
                            <span className="mono-badge subtle">{(stateGraph.states || []).length} trạng thái</span>
                            <span className="mono-badge subtle">{(stateGraph.transitions || []).length} chuyển tiếp</span>
                            {(stateGraph.unreachableAreas || []).length > 0 && (
                              <span className="status-pill blocked">{stateGraph.unreachableAreas.length} vùng chưa vào được</span>
                            )}
                          </div>
                        </div>
                        {(stateGraph.unreachableAreas || []).length > 0 && (
                          <div style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>
                            Chưa tiếp cận: {(stateGraph.unreachableAreas || []).slice(0, 5).map(u => typeof u === 'string' ? u : (u.path || u.url || JSON.stringify(u))).join(', ')}
                          </div>
                        )}
                      </div>
                    )}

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
                    ) : (busy || chatBusy) ? (
                      <div className="empty-box" style={{ padding: '44px 20px' }}>
                        <span className="pulse-dot" />
                        <strong>Agent đang mở trình duyệt khám phá ứng dụng…</strong>
                        <p>Đang đọc cấu trúc DOM, các biểu mẫu, nút bấm và chuẩn bị kế hoạch Test Case động.</p>
                      </div>
                    ) : (
                      <div className="empty-box" style={{ padding: '44px 20px' }}>
                        <GlobeIcon size={26} />
                        <strong>Agent chưa khám phá ứng dụng này</strong>
                        <p>
                          {hasUrl
                            ? 'Bấm Tạo Dự án & Khám phá ở tab Thiết lập (hoặc trong Agent Chat) để Agent mở trình duyệt rà soát cấu trúc trang.'
                            : 'Hãy cung cấp URL ứng dụng trong khung chat hoặc tab Thiết lập trước khi bắt đầu khám phá.'}
                        </p>
                        {hasUrl && (
                          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void triggerConfirmAndExplore()} style={{ marginTop: 6 }}>
                            <SparklesIcon size={13} />
                            Khám phá ngay
                          </button>
                        )}
                      </div>
                    )}
                  </section>

                  {project.codeSummary?.connected ? (
                    <section className="surface-card">
                      <div className="card-head">
                        <div>
                          <h3>Ngữ cảnh Mã nguồn GitHub ({project.codeSummary.repoFullName})</h3>
                          <p>
                            {project.codeSummary.defaultBranch}{project.codeSummary.commitSha ? ` · ${project.codeSummary.commitSha.slice(0, 7)}` : ''} · {project.codeSummary.filesIndexed || 0} file đã chỉ mục
                          </p>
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
                  ) : project.githubRepoUrl && project.codeSummary?.error ? (
                    <section className="alert-bar error" role="alert" style={{ marginBottom: 0 }}>
                      <span>GitHub ({project.githubRepoUrl}): {project.codeSummary.error}</span>
                      <button type="button" className="btn btn-sm" onClick={() => focusRightTab('sources')}>Mở Sources</button>
                    </section>
                  ) : null}
                </div>
              )}

              {/* PINNED TAB 4: PROPOSED TEST PLAN */}
              {activeTab === 'plan' && (
                <div className="tab-panel-stack">
                  <section className="surface-card">
                    <div className="card-head">
                      <div>
                        <h3>{proposedGroups.length > 0 ? 'Đề xuất Kế hoạch Test Case (Chờ phê duyệt)' : 'Kế hoạch Kiểm thử'}</h3>
                        <p>
                          {proposedGroups.length > 0
                            ? 'Đọc từng bước, hỏi Agent giải thích hoặc bỏ tick ca không cần trước khi lưu / chạy.'
                            : `Hiện đang có ${committedTotal} Test Cases đã lưu. Bạn có thể mở Test Cases hoặc yêu cầu Agent đề xuất thêm bằng /plan.`}
                        </p>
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
                              className="btn btn-sm"
                              disabled={busy || isRunning || checkedPlanIds.size === 0}
                              onClick={() => void handleGateRunDraft()}
                            >
                              Chạy thử nháp (Gate)
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy || checkedPlanIds.size === 0}
                              onClick={() => void handleApplyPlan({ runImmediately: true, enableLoadProbe: false, loadProbeLevel: 'STANDARD' })}
                            >
                              <PlayIcon size={13} />
                              Áp dụng &amp; Chạy ({checkedPlanIds.size})
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {proposedGroups.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        {latestGateReport && (
                          <div className="agent-card" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                              <strong style={{ fontSize: 12.5 }}>Authoring Keep-Gates:</strong>
                              <span className={`status-pill ${latestGateReport.passed ? 'passed' : 'failed'}`}>
                                Điểm {latestGateReport.score ?? 0}/100
                              </span>
                              <span className="mono-badge">
                                Stated Values: {latestGateReport.gates?.statedValues?.passed ? 'OK' : 'Thiếu'}
                              </span>
                              <span className="mono-badge">
                                Assertions: {latestGateReport.gates?.assertionStrength?.strongCount || 0} mạnh / {latestGateReport.gates?.assertionStrength?.weakCount || 0} yếu
                              </span>
                              {(latestGateReport.dedupRemoved || 0) > 0 && (
                                <span className="mono-badge subtle">Khử trùng: {latestGateReport.dedupRemoved}</span>
                              )}
                            </div>
                            {latestGateReport.warnings?.length > 0 && (
                              <ul className="repro-list" style={{ margin: 0, fontSize: 12, color: 'var(--fg-secondary)' }}>
                                {latestGateReport.warnings.slice(0, 4).map((w, i) => <li key={i}>{w}</li>)}
                              </ul>
                            )}
                          </div>
                        )}
                        {proposedGroups.map(g => (
                          <div key={g.slug} className="agent-card">
                            <div className="agent-card-head">
                              <strong style={{ fontSize: 13.5 }}>{g.useCase}</strong>
                              <span className="mono-badge">{g.testCases?.length || 0} case{(g.testCases?.length || 0) === 1 ? '' : 's'}</span>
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
                                      <ol style={{ margin: '6px 0 0 18px', fontSize: 11.5, color: 'var(--fg-tertiary)' }}>
                                        {(tc.steps || []).map((s, idx) => <li key={idx}>{s}</li>)}
                                      </ol>
                                    )}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        ))}
                      </div>
                    ) : committedTotal > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 12.5, color: 'var(--fg-secondary)' }}>
                            Đang hiển thị {committedTotal} Test Cases đã lưu (chỉ đọc nhanh). Mở tab <strong>Test Cases</strong> để lọc hoặc chạy chọn lọc.
                          </span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button type="button" className="btn btn-sm" onClick={() => focusRightTab('cases')}>
                              Mở Test Cases
                            </button>
                            <button type="button" className="btn btn-primary btn-sm" disabled={busy || isRunning} onClick={() => void runCommittedTests(null)}>
                              <PlayIcon size={13} /> Chạy {committedTotal} Tests
                            </button>
                          </div>
                        </div>
                        {committedGroups.map(g => (
                          <div key={g.slug} className="agent-card">
                            <div className="agent-card-head">
                              <strong style={{ fontSize: 13.5 }}>{g.useCase}</strong>
                              <span className="mono-badge">{g.testCases?.length || 0} case{(g.testCases?.length || 0) === 1 ? '' : 's'}</span>
                            </div>
                            {(g.testCases || []).map(tc => (
                              <details key={tc.id} className="plan-live-accordion">
                                <summary>
                                  <span className="mono-id">{tc.id}</span>
                                  <strong style={{ fontSize: 12.5, flex: 1 }}>{tc.name}</strong>
                                  <span className="mono-badge subtle">{tc.steps?.length || 0} bước</span>
                                </summary>
                                <div style={{ paddingTop: 6, fontSize: 12, color: 'var(--fg-secondary)' }}>
                                  {tc.description && <p style={{ marginBottom: 4 }}>{tc.description}</p>}
                                  {tc.steps?.length > 0 && (
                                    <ol style={{ margin: '0 0 0 18px' }}>
                                      {tc.steps.map((s, idx) => <li key={idx}>{s}</li>)}
                                    </ol>
                                  )}
                                </div>
                              </details>
                            ))}
                          </div>
                        ))}
                      </div>
                    ) : (busy || chatBusy) ? (
                      <div className="empty-box" style={{ padding: '44px 20px' }}>
                        <span className="pulse-dot" />
                        <strong>Agent đang mở trình duyệt khám phá ứng dụng…</strong>
                        <p>Đang đọc cấu trúc DOM, các biểu mẫu, nút bấm và chuẩn bị kế hoạch Test Case động.</p>
                      </div>
                    ) : (
                      <div className="empty-box" style={{ padding: '44px 20px' }}>
                        <SparklesIcon size={26} />
                        <strong>Chưa có Đề xuất Kế hoạch nào</strong>
                        <p>
                          {hasUrl
                            ? 'Bấm Tạo Dự án & Khám phá ở tab Thiết lập hoặc gõ /plan trong Agent Chat để sinh bộ Test Cases.'
                            : 'Dán URL ứng dụng vào Agent Chat hoặc tab Thiết lập trước khi sinh Kế hoạch Test.'}
                        </p>
                        {hasUrl && (
                          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void triggerConfirmAndExplore()} style={{ marginTop: 6 }}>
                            <SparklesIcon size={13} />
                            Khám phá &amp; Đề xuất Test Cases
                          </button>
                        )}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* CLOSABLE RESOURCE TAB: V2 REQUIREMENTS (PRD) */}
              {activeTab === 'requirements' && (
                <div className="tab-panel-stack">
                  <section className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="card-head" style={{ marginBottom: 0 }}>
                      <div>
                        <h3>Yêu cầu Đặc tả (PRD / Requirements · {requirements.length})</h3>
                        <p>Theo dõi nguồn gốc yêu cầu và xác nhận trước khi thiết kế kịch bản kiểm thử.</p>
                      </div>
                      <button type="button" className="btn btn-primary btn-sm" disabled={reqLoading} onClick={() => void handleExtractRequirements()}>
                        <SparklesIcon size={13} />
                        {reqLoading ? 'Đang trích xuất…' : 'Trích xuất từ PRD'}
                      </button>
                    </div>
                    {requirements.length === 0 ? (
                      <div className="empty-box" style={{ padding: '40px 20px' }}>
                        <BookOpenIcon size={24} />
                        <strong>Chưa có yêu cầu nào</strong>
                        <p>Đính kèm PRD/OpenAPI ở mục Sources rồi bấm Trích xuất từ PRD.</p>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {requirements.map(req => {
                          const code = req.reqCode || req.code || req.id
                          const source = String(req.sourceType || req.source || 'SPECIFIED').toUpperCase()
                          const isConfirmed = Boolean(req.confirmed)
                          return (
                            <div key={code} style={{ border: '1px solid var(--border-hairline)', borderRadius: 6, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                              <div style={{ flex: 1, minWidth: 200 }}>
                                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 4 }}>
                                  <span className="mono-id">{code}</span>
                                  <span className={`mono-badge ${source === 'SPECIFIED' ? '' : 'subtle'}`}>{source}</span>
                                  {req.priority && <span className="mono-badge subtle">{req.priority}</span>}
                                  {isConfirmed && <span className="status-pill passed">Đã xác nhận</span>}
                                </div>
                                <strong style={{ fontSize: 13 }}>{req.title}</strong>
                                {req.description && <p style={{ fontSize: 12, color: 'var(--fg-secondary)', marginTop: 2 }}>{req.description}</p>}
                              </div>
                              {!isConfirmed && (
                                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleConfirmRequirement(code)}>
                                  <CheckCircleIcon size={13} /> Xác nhận
                                </button>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* CLOSABLE RESOURCE TAB: SOURCES (GitHub + PRD + RBAC) */}
              {activeTab === 'sources' && (
                <div className="tab-panel-stack">
                  <GitHubConnectCard
                    token={token}
                    project={project}
                    githubAccountsVersion={githubAccountsVersion}
                    onOpenSettings={onOpenSettings}
                    onProjectUpdated={onProjectUpdated}
                    onNotice={msg => setNotice(msg)}
                  />

                  <section className="surface-card">
                    <div className="card-head">
                      <div>
                        <h3>Tài liệu đặc tả (PRD PDF / MD / OpenAPI)</h3>
                        <p>Tải file PDF, Markdown hoặc OpenAPI tối đa 10 MB để trích xuất yêu cầu.</p>
                      </div>
                    </div>

                    <form onSubmit={saveSetup} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      <label className="field-label">
                        Tải file PRD (PDF / MD / OpenAPI · tối đa 10 MB)
                        <input type="file" accept=".pdf,.md,.txt,.json,.yaml,.yml" onChange={e => void handleDocsFileUpload(e)} disabled={busy} />
                      </label>

                      <label className="field-label">
                        Nội dung PRD / OpenAPI
                        <textarea rows={5} value={setupDocs} onChange={e => setSetupDocs(e.target.value)} placeholder="Dán PRD hoặc OpenAPI…" />
                      </label>

                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                          {busy ? 'Đang lưu…' : 'Lưu PRD'}
                        </button>
                      </div>
                    </form>
                  </section>

                  <section className="surface-card">
                    <div className="card-head">
                      <div>
                        <h3>Tài khoản RBAC</h3>
                        <p>Credential được mã hóa trên server và chỉ dùng cho browser agent của project này. Agent tự tìm trang đăng nhập từ URL ứng dụng.</p>
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span className="mono-badge subtle">{project.authRoles?.length || 0} tài khoản</span>
                        <button type="button" className="btn btn-sm" onClick={() => { setReplacingRole(false); setNewRole({ roleName: `account-${crypto.randomUUID().slice(0, 8)}`, username: '', password: '' }); setShowAddRole(v => !v) }}>
                          {showAddRole ? 'Đóng' : '+ Thêm tài khoản'}
                        </button>
                      </div>
                    </div>

                    {project.authRoles?.length > 0 && (
                      <div className="table-scroll" style={{ marginBottom: showAddRole ? 12 : 0 }}>
                        <table className="mono-table">
                          <thead>
                            <tr><th>Tài khoản</th><th>Mật khẩu</th><th></th></tr>
                          </thead>
                          <tbody>
                            {project.authRoles.map(r => (
                              <tr key={r.roleName}>
                                <td><code>{r.usernameHint}</code></td>
                                <td>{r.hasPassword ? '••••••••' : 'Chưa đặt'}</td>
                                <td>
                                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setReplacingRole(true); setNewRole({ roleName: r.roleName, username: '', password: '' }); setShowAddRole(true) }}>Thay</button>
                                  <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void removeSecretRbacRole(r.roleName)}>Xóa</button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {showAddRole && (
                      <form onSubmit={addSecretRbacRole} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'end' }}>
                        <label className="field-label">Tài khoản<input value={newRole.username} onChange={e => setNewRole(p => ({ ...p, username: e.target.value }))} placeholder="user@example.com" required /></label>
                        <label className="field-label">Mật khẩu<input type="password" value={newRole.password} onChange={e => setNewRole(p => ({ ...p, password: e.target.value }))} placeholder="••••••" required /></label>
                        <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>{replacingRole ? 'Thay tài khoản' : 'Lưu'}</button>
                      </form>
                    )}
                  </section>
                </div>
              )}

              {/* CLOSABLE RESOURCE TAB: COMMITTED TEST CASES */}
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
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <input
                            type="search"
                            value={caseSearch}
                            onChange={e => setCaseSearch(e.target.value)}
                            placeholder="Tìm test case…"
                            style={{ maxWidth: 280 }}
                          />
                          <div className="seg-tabs">
                            {[['ALL', 'Tất cả'], ['FAILED', 'Lỗi'], ['FLAKY', 'Chập chờn'], ['BLOCKED', 'Bị chặn'], ['INCONCLUSIVE', 'Chưa đủ'], ['PASSED', 'Đạt']].map(([k, lbl]) => (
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
                              <span className="mono-badge">{g.testCases.length} case{g.testCases.length === 1 ? '' : 's'}</span>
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
                                      <span className={`status-pill ${String(st).toLowerCase()}`}>{statusLabels[st] || st}</span>
                                      {tc.requirementCode && <span className="mono-badge subtle">{tc.requirementCode}</span>}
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
                                        focusRightTab('runs')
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
                        <p>Hãy xác nhận Khám phá và Áp dụng bộ kế hoạch từ tab <strong>Kế hoạch</strong> để đưa Test Cases vào đây.</p>
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* CLOSABLE RESOURCE TAB: TEST RUNS */}
              {activeTab === 'runs' && (
                <div className="tab-panel-stack">
                  <div className="surface-card" style={{ padding: '12px 16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 13.5 }}>Phiên chạy:</strong>
                        {runs.length > 0 ? (
                          <select
                            aria-label="Chọn phiên chạy"
                            value={selectedRunId || activeSuite?.id || ''}
                            onChange={e => setSelectedRunId(e.target.value)}
                            style={{ minWidth: 240, maxWidth: 360 }}
                          >
                            {runs.map(s => (
                              <option key={s.id} value={s.id}>
                                {s.isGateRun ? '[Gate] ' : ''}{s.name} · {s.passedCases}/{s.totalCases} đạt ({statusLabels[s.runStatus] || s.runStatus}) · {date(s.lastRunAt || s.updatedAt)}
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
                        {activeSuite?.isGateRun && (
                          <span className="mono-badge">Gate Run (Nháp)</span>
                        )}
                        {(activeSuite?.blockedCases || 0) > 0 && (
                          <span className="status-pill blocked">{activeSuite.blockedCases} bị chặn</span>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {!isRunning && activeSuite && (
                          <button type="button" className="btn btn-sm" onClick={() => void handleExportJunit()}>
                            <DownloadIcon size={13} /> JUnit XML
                          </button>
                        )}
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
                        {!isRunning && committedTotal > 0 && (
                          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void runCommittedTests(null)}>
                            <PlayIcon size={13} /> Chạy lại
                          </button>
                        )}
                        <div className="seg-tabs">
                          {[
                            ['replay', 'Replay & Bằng chứng', GlobeIcon],
                            ['graph', 'Bản đồ', GitBranchIcon],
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

                  {healProposals.length > 0 && (
                    <section className="surface-card" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 13 }}>Đề xuất Self-Healing chờ duyệt ({healProposals.length})</strong>
                        <span className="mono-badge">STAGING-GATED</span>
                      </div>
                      {healProposals.map(hp => (
                        <div key={hp.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap', border: '1px solid var(--border-hairline)', borderRadius: 6, padding: '8px 10px' }}>
                          <div style={{ fontSize: 12.5 }}>
                            <strong>{hp.caseId} · Bước {hp.stepNumber}</strong>{' '}
                            <span className="mono-badge subtle">{Math.round((hp.confidence || 0) * 100)}%</span>
                            <div style={{ color: 'var(--fg-secondary)', marginTop: 2 }}>
                              <code>{hp.oldStep?.selector || '—'}</code> → <code>{hp.proposedStep?.selector || hp.proposedStep?.descriptor?.name || 'ARIA ref'}</code> · {hp.reason}
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void handleResolveHeal(hp.id, 'approve')}>
                              Chấp nhận
                            </button>
                            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleResolveHeal(hp.id, 'reject')}>
                              Từ chối
                            </button>
                          </div>
                        </div>
                      ))}
                    </section>
                  )}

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
                                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                                            {tc.requirementCode && <span className="mono-badge subtle" style={{ fontSize: 10 }}>{tc.requirementCode}</span>}
                                            <span className={`status-pill ${String(tc.status || 'PLANNED').toLowerCase()}`}>
                                              <StatusIcon size={11} />
                                              {statusLabels[tc.status] || tc.status}
                                            </span>
                                          </div>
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
                                    <img src={resolveMediaUrl(activeScreenshot, token)} alt={`Trình duyệt tại ${activeBrowserUrl}`} />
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
                                  <TerminalIcon size={13} /> Điều tra &amp; Mã
                                </button>
                              </div>
                            </div>
                            <div className="pane-scroll">
                              {rightInspectorTab === 'findings' ? (
                                <FindingEvidencePanel findings={runFindings} selectedCaseId={selectedRunCase?.id || null} onCopyFixPrompt={t => copyText(t, 'Đã sao chép Fix Prompt')} />
                              ) : selectedRunCase ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                  <div className="agent-card">
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                      <strong>{selectedRunCase.id} · {selectedRunCase.name}</strong>
                                      <span className={`status-pill ${String(selectedRunCase.status || 'PLANNED').toLowerCase()}`}>
                                        {statusLabels[selectedRunCase.status] || selectedRunCase.status}
                                      </span>
                                    </div>
                                    <small style={{ color: 'var(--fg-secondary)' }}>{selectedRunCase.description}</small>
                                    {selectedRunCase.failureSummary && <div className="alert-bar error" style={{ padding: '6px 10px' }}>{selectedRunCase.failureSummary}</div>}

                                    <div className="investigate-toolbar">
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        disabled={Boolean(investigatingMode)}
                                        onClick={() => void investigateCase(selectedRunCase, 'CAUSE')}
                                      >
                                        <SearchIcon size={12} />
                                        {investigatingMode === 'CAUSE' ? 'Đang tìm…' : 'Find the Cause'}
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        disabled={Boolean(investigatingMode)}
                                        onClick={() => void investigateCase(selectedRunCase, 'FIX')}
                                      >
                                        <WrenchIcon size={12} />
                                        {investigatingMode === 'FIX' ? 'Đang đề xuất…' : 'Find a Fix'}
                                      </button>
                                      {(selectedRunCase.status === 'FAILED' || selectedRunCase.status === 'BLOCKED' || selectedRunCase.status === 'FLAKY' || selectedRunCase.status === 'TEST_ERROR' || selectedRunCase.status === 'INCONCLUSIVE') && (
                                        <button
                                          type="button"
                                          className="btn btn-sm btn-primary"
                                          disabled={Boolean(investigatingMode)}
                                          onClick={() => void investigateCase(selectedRunCase, 'TICKET_DRAFT')}
                                        >
                                          <BugIcon size={12} />
                                          {investigatingMode === 'TICKET_DRAFT' ? 'Đang tạo bản nháp…' : 'Ticket Bug'}
                                        </button>
                                      )}
                                      {bugTicketsCount > 0 && (
                                        <button type="button" className="btn btn-sm" onClick={() => focusRightTab('bugs')}>
                                          Kho Bug ({bugTicketsCount})
                                        </button>
                                      )}
                                    </div>

                                    {(() => {
                                      const inv = investigationByCaseId[selectedRunCase.id]
                                      const causeText = inv?.rootCause || selectedRunCase.diagnosis?.cause
                                      const fixText = inv?.proposedFix || selectedRunCase.diagnosis?.fix
                                      const promptText = inv?.fixPrompt || selectedRunCase.diagnosis?.fixPrompt
                                      if (!inv && !causeText && !fixText) return null
                                      return (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--border-hairline)', paddingTop: 8 }}>
                                          {inv?.causeCategory && (
                                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                              <span className="mono-badge">{inv.causeCategory}</span>
                                              {inv.confidence != null && <span className="mono-badge subtle">tin cậy {Math.round(inv.confidence * 100)}%</span>}
                                            </div>
                                          )}
                                          {causeText && (
                                            <div className="investigate-result-box">
                                              <strong>Nguyên nhân gốc (Find the Cause)</strong>
                                              <p style={{ whiteSpace: 'pre-wrap' }}>{causeText}</p>
                                              {inv?.evidencePoints?.length > 0 && (
                                                <ul style={{ margin: '6px 0 0 16px', fontSize: 11.5, color: 'var(--fg-secondary)' }}>
                                                  {inv.evidencePoints.map((pt, idx) => <li key={idx}>{pt}</li>)}
                                                </ul>
                                              )}
                                            </div>
                                          )}
                                          {fixText && (
                                            <div className="investigate-result-box">
                                              <strong>Hướng khắc phục (Find a Fix)</strong>
                                              <p style={{ whiteSpace: 'pre-wrap' }}>{fixText}</p>
                                            </div>
                                          )}
                                          {promptText && (
                                            <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => copyText(promptText, 'Đã sao chép Fix Prompt')}>
                                              <CopyIcon size={12} /> Sao chép Fix Prompt
                                            </button>
                                          )}
                                        </div>
                                      )
                                    })()}

                                    {(selectedRunCase.status === 'FAILED' || selectedRunCase.failureSummary) && (
                                      <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} disabled={aiExplaining} onClick={() => void explainCaseAi(selectedRunCase.id)}>
                                        <SparklesIcon size={13} />
                                        {aiExplaining ? 'Đang phân tích…' : 'Giải thích sâu bằng AI'}
                                      </button>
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
                          <AgentActionGraph suite={activeSuite} filteredGroups={activeSuite.useCases || []} onSelectCase={id => { setSelectedCaseId(id); setRunSubTab('replay') }} />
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
                      <p>Áp dụng kế hoạch hoặc bấm <strong>Chạy Suite</strong> từ Test Cases để bắt đầu kiểm thử tự hành.</p>
                    </section>
                  )}
                </div>
              )}

              {/* CLOSABLE RESOURCE TAB: PROJECT BUG TICKETS */}
              {activeTab === 'browser-checks' && <ProjectBrowserChecks project={project} token={token} />}

              {activeTab === 'bugs' && (
                <ProjectBugTicketsPanel
                  project={project}
                  token={token}
                  onTicketsCountChange={setBugTicketsCount}
                  onCopyText={copyText}
                  onOpenRunCase={(suiteId, caseId) => {
                    setSelectedRunId(suiteId)
                    setSelectedCaseId(caseId)
                    setRunSubTab('replay')
                    setRightInspectorTab('code')
                    focusRightTab('runs')
                  }}
                />
              )}

              {/* CLOSABLE RESOURCE TAB: PRODUCT MEMORY (LOADSENSE MEMIDEX) */}
              {activeTab === 'knowledge' && (
                <div className="tab-panel-stack">
                  <section className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="card-head" style={{ marginBottom: 0 }}>
                      <div>
                        <h3>Bộ nhớ Tri thức Sản phẩm (LoadSense Memidex)</h3>
                        <p>Lưu giữ Product Facts, Locator đã xác minh và Quy tắc nghiệp vụ giúp AI Agent càng chạy càng chính xác.</p>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="btn btn-sm" onClick={() => setShowAddFact(v => !v)}>
                          {showAddFact ? 'Đóng' : '+ Thêm tri thức'}
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => void loadKnowledge()}>
                          <RefreshIcon size={13} /> Làm mới
                        </button>
                      </div>
                    </div>
                    {showAddFact && (
                      <form onSubmit={e => void handleAddKnowledge(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'grid', gridTemplateColumns: '160px 140px 1fr', gap: 8, alignItems: 'center' }}>
                          <select value={newFact.kind} onChange={e => setNewFact(p => ({ ...p, kind: e.target.value }))}>
                            <option value="PRODUCT_FACT">PRODUCT_FACT</option>
                            <option value="PROCEDURE">PROCEDURE</option>
                            <option value="AUTH_PATTERN">AUTH_PATTERN</option>
                            <option value="OVERLAY_RULE">OVERLAY_RULE</option>
                            <option value="BUSINESS_RULE">BUSINESS_RULE</option>
                          </select>
                          <input type="text" placeholder="Route" value={newFact.scopePath} onChange={e => setNewFact(p => ({ ...p, scopePath: e.target.value }))} />
                          <input type="text" placeholder="Tiêu đề" value={newFact.title} onChange={e => setNewFact(p => ({ ...p, title: e.target.value }))} />
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'center' }}>
                          <input type="text" placeholder="Mô tả ngắn" value={newFact.summary} onChange={e => setNewFact(p => ({ ...p, summary: e.target.value }))} />
                          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !newFact.title.trim()}>Thêm</button>
                        </div>
                      </form>
                    )}
                    {knowledgeItems.length === 0 ? (
                      <div className="empty-box">
                        <BookOpenIcon size={20} />
                        <strong>Chưa có mục tri thức nào</strong>
                        <p>Sau mỗi phiên chạy không phải Gate Run, AI Agent sẽ tự động trích xuất ứng viên tri thức từ bằng chứng thực tế.</p>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {knowledgeItems.map(item => (
                          <div key={item.id} style={{ border: '1px solid var(--border-hairline)', borderRadius: 6, padding: '10px 12px', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                            <div style={{ fontSize: 12.5 }}>
                              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 4 }}>
                                <span className={`status-pill ${item.status === 'ACTIVE' ? 'passed' : 'failed'}`}>{item.status}</span>
                                <span className="mono-badge">{item.kind}</span>
                                <code className="mono-badge subtle">{item.scopePath}</code>
                                <span className="mono-badge subtle">trust {Math.round((item.trustScore || 0) * 100)}%</span>
                                <span className="mono-badge subtle">xác minh ×{item.verifiedCount || 1}</span>
                              </div>
                              <strong>{item.title}</strong>
                              {item.content?.summary && (
                                <p style={{ color: 'var(--fg-secondary)', marginTop: 2 }}>{item.content.summary}</p>
                              )}
                            </div>
                            <div style={{ display: 'flex', gap: 6 }}>
                              {item.status !== 'ACTIVE' && (
                                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleKnowledgeStatus(item.id, 'ACTIVE')}>
                                  Kích hoạt
                                </button>
                              )}
                              {item.status !== 'RETIRED' && (
                                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleKnowledgeStatus(item.id, 'RETIRED')}>
                                  Loại bỏ
                                </button>
                              )}
                              <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void handleDeleteKnowledge(item.id)}>
                                Xóa
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* CLOSABLE RESOURCE TAB: PROJECT INSIGHTS */}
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
                      <span>Phát hiện lỗi</span>
                      <strong>{runFindings.length}</strong>
                      <small>{runFindings.filter(f => f.severity === 'CRITICAL' || f.severity === 'HIGH').length} mức Nghiêm trọng / Cao</small>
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
          </section>
        )}
      </div>

      {/* Manual Ticket Bug Modal */}
      {bugDraft && (
        <div className="modal-backdrop" onClick={() => setBugDraft(null)}>
          <form className="modal-card modal-wide" role="dialog" aria-modal="true" aria-label="Tạo Bug Ticket" onClick={e => e.stopPropagation()} onSubmit={e => void saveBugTicket(e)}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ fontSize: 17, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <BugIcon size={17} /> Lưu Bug Ticket vào Dự án {project.name}
              </h2>
              <button type="button" className="btn btn-sm" onClick={() => setBugDraft(null)}>Đóng</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 160px', gap: 10 }}>
              <label className="field-label">
                Tiêu đề Bug Ticket
                <input required maxLength={240} value={bugDraft.title} onChange={e => setBugDraft(p => ({ ...p, title: e.target.value }))} />
              </label>
              <label className="field-label">
                Mức độ nghiêm trọng
                <select value={bugDraft.severity} onChange={e => setBugDraft(p => ({ ...p, severity: e.target.value }))}>
                  <option value="CRITICAL">CRITICAL</option>
                  <option value="HIGH">HIGH</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="LOW">LOW</option>
                </select>
              </label>
            </div>
            <div className="bug-detail-grid">
              <label className="field-label">
                Nguyên nhân gốc (Find the Cause)
                <textarea rows={4} value={bugDraft.rootCause} onChange={e => setBugDraft(p => ({ ...p, rootCause: e.target.value }))} />
              </label>
              <label className="field-label">
                Hướng khắc phục (Find a Fix)
                <textarea rows={4} value={bugDraft.proposedFix} onChange={e => setBugDraft(p => ({ ...p, proposedFix: e.target.value }))} />
              </label>
            </div>
            <label className="field-label">
              Fix Prompt (dành cho Developer / AI Coding Agent)
              <textarea rows={3} value={bugDraft.fixPrompt} onChange={e => setBugDraft(p => ({ ...p, fixPrompt: e.target.value }))} />
            </label>
            {bugDraft.evidenceFrames?.length > 0 && (
              <div>
                <span className="block-label" style={{ marginBottom: 6 }}>Ảnh bằng chứng đính kèm ({bugDraft.evidenceFrames.length})</span>
                <div className="evidence-thumb-strip">
                  {bugDraft.evidenceFrames.map((src, idx) => (
                    <div key={idx} className="evidence-thumb-btn" style={{ cursor: 'default' }}>
                      <img src={resolveMediaUrl(src, token)} alt={`Frame #${idx + 1}`} />
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setBugDraft(null)}>Hủy</button>
              <button type="submit" className="btn btn-primary" disabled={savingBug || !bugDraft.title.trim()}>
                {savingBug ? 'Đang lưu…' : 'Lưu vào Bug Tickets'}
              </button>
            </div>
          </form>
        </div>
      )}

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
