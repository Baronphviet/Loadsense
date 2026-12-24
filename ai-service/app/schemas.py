"""Validated AI service request and response contracts."""
from typing import Any, Literal
from pydantic import BaseModel, Field, ConfigDict


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ParsePromptRequest(Contract):
    prompt: str = Field(min_length=1, max_length=4000)


class ProposedTestConfig(Contract):
    name: str
    targetUrl: str
    httpMethod: Literal["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]
    headers: dict[str, str] = Field(default_factory=dict)
    body: str | None = None
    virtualUsers: int = Field(ge=1, le=300)
    durationSeconds: int = Field(ge=1, le=600)
    requestsPerSecond: int = Field(ge=1, le=500)
    timeoutMs: int = Field(ge=100, le=30000)
    loadProfile: Literal["CONSTANT", "RAMP_UP", "STEP_STRESS", "SPIKE"] = "CONSTANT"
    rampUpSeconds: int = Field(default=0, ge=0, le=600)


class ParsePromptResponse(Contract):
    config: ProposedTestConfig
    warnings: list[str] = Field(default_factory=list)
    requiresApproval: bool = True


class GenerateMockDataRequest(Contract):
    schemaJson: dict[str, Any]
    count: int = Field(ge=1, le=1000)


class GenerateMockDataResponse(Contract):
    payloads: list[dict[str, Any]]


class ValidateMockDataRequest(Contract):
    schemaJson: dict[str, Any]
    payloads: list[dict[str, Any]] = Field(min_length=1, max_length=1000)


class LoadConfig(Contract):
    virtualUsers: int = Field(ge=1, le=300)
    durationSeconds: int = Field(ge=1, le=600)
    requestsPerSecond: int = Field(ge=1, le=500)
    timeoutMs: int = Field(ge=100, le=30000)
    loadProfile: Literal["CONSTANT", "RAMP_UP", "STEP_STRESS", "SPIKE"] = "CONSTANT"
    rampUpSeconds: int = Field(default=0, ge=0, le=600)


class MetricSample(Contract):
    elapsedSeconds: float = Field(ge=0)
    totalRequests: int = Field(ge=0)
    failedRequests: int = Field(ge=0)
    throughput: float = Field(ge=0)
    avgLatencyMs: float = Field(ge=0)
    p50LatencyMs: float = Field(ge=0)
    p95LatencyMs: float = Field(ge=0)
    p99LatencyMs: float = Field(default=0, ge=0)
    intervalP95Ms: float = Field(default=0, ge=0)
    intervalErrorRate: float = Field(default=0, ge=0, le=100)
    errorRate: float = Field(ge=0, le=100)
    activeUsers: int = Field(ge=0)


class AnalyzeLogRequest(Contract):
    totalRequests: int = Field(ge=0)
    failedRequests: int = Field(ge=0)
    throughput: float = Field(ge=0)
    avgLatencyMs: float = Field(ge=0)
    p50LatencyMs: float = Field(ge=0)
    p95LatencyMs: float = Field(ge=0)
    p99LatencyMs: float = Field(default=0, ge=0)
    maxLatencyMs: float = Field(default=0, ge=0)
    errorRate: float = Field(ge=0, le=100)
    status: Literal["COMPLETED", "STOPPED", "FAILED"] | None = None
    stopReason: str | None = None
    loadConfig: LoadConfig | None = None
    samples: list[MetricSample] = Field(default_factory=list, max_length=60)
    errorBreakdown: dict[str, int] = Field(default_factory=dict)
    anomalyWarning: str | None = None


class AnalysisFinding(Contract):
    kind: Literal["observation", "hypothesis"]
    title: str = Field(min_length=1)
    evidence: str = Field(min_length=1)
    meaning: str = Field(min_length=1)
    nextStep: str = Field(min_length=1)


class AnalyzeLogResponse(Contract):
    summary: str
    bottlenecks: list[str]
    recommendations: list[str]
    findings: list[AnalysisFinding]
    limitations: list[str]
    analysisMode: Literal["model", "insufficient_data"] = "model"
    healthScore: int = Field(default=100, ge=0, le=100)
    healthGrade: Literal["A", "B", "C", "D", "F"] = "A"
    capacitySummary: str = ""


class ExplainSuiteCaseRequest(Contract):
    caseId: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=256)
    httpMethod: str = Field(min_length=1, max_length=16)
    targetUrl: str = Field(min_length=1, max_length=2048)
    status: str = Field(min_length=1, max_length=32)
    httpStatus: int = Field(default=0, ge=0, le=999)
    latencyMs: int = Field(default=0, ge=0)
    visitedPages: list[str] = Field(default_factory=list, max_length=12)
    pageTitle: str = Field(default="", max_length=300)
    headings: list[str] = Field(default_factory=list, max_length=12)
    excerpt: str = Field(default="", max_length=1200)
    failureSummary: str | None = None
    findings: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    stepLogs: list[dict[str, Any]] = Field(default_factory=list, max_length=40)


class ExplainSuiteCaseResponse(Contract):
    previewSummary: str = Field(min_length=1)
    errorExplanation: str = Field(min_length=1)
    causeAnalysis: str = Field(min_length=1)
    fixSuggestions: str = Field(min_length=1)
    fixPrompt: str = Field(min_length=1)
    analysisMode: Literal["model", "deterministic"] = "model"


class BrowserAgentRunRequest(Contract):
    targetUrl: str = Field(min_length=1, max_length=2048)
    promptScope: str = Field(default="", max_length=4000)
    maxCases: int = Field(default=24, ge=1, le=60)
    allowedHosts: list[str] = Field(default_factory=list, max_length=32)
    plannedCases: list[dict[str, Any]] = Field(default_factory=list, max_length=30)
    authProfiles: list[dict[str, Any]] = Field(default_factory=list, max_length=10)
    normalizedSpec: dict[str, Any] | None = None
    concurrency: int = Field(default=3, ge=1, le=4)
    cachedLocators: list[dict[str, Any]] = Field(default_factory=list, max_length=200)
    gateRun: bool = False
    knowledgeItems: list[dict[str, Any]] = Field(default_factory=list, max_length=200)
    previousRunUseCases: list[dict[str, Any]] = Field(default_factory=list, max_length=50)
    environmentType: Literal["DEVELOPMENT", "STAGING", "PRODUCTION"] = "STAGING"
    allowMutations: bool = False
    recordTraces: bool = False
    retryFlaky: bool = False


class FunctionalBrowserRunRequest(Contract):
    targetUrl: str = Field(min_length=1, max_length=2048)
    promptScope: str = Field(default="", max_length=4000)
    maxCases: int = Field(default=24, ge=1, le=60)
    allowedHosts: list[str] = Field(min_length=1, max_length=32)
    plannedCases: list[dict[str, Any]] = Field(min_length=1, max_length=30)
    concurrency: int = Field(default=3, ge=1, le=4)


class DocChatMessage(Contract):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class DocChatRequest(Contract):
    question: str = Field(min_length=1, max_length=1200)
    history: list[DocChatMessage] = Field(default_factory=list, max_length=10)


class ProjectAnalyzeRequest(Contract):
    baseUrl: str = Field(min_length=1, max_length=2048)
    githubRepoUrl: str | None = None
    githubBranch: str | None = None
    githubToken: str | None = None
    docsContext: str = Field(default="", max_length=200000)
    allowedHosts: list[str] = Field(default_factory=list, max_length=32)


class ProjectGeneratePlanRequest(Contract):
    baseUrl: str = Field(min_length=1, max_length=2048)
    explorationNotes: dict[str, Any] = Field(default_factory=dict)
    codeSummary: dict[str, Any] = Field(default_factory=dict)
    docsContext: str = Field(default="", max_length=200000)
    clarificationQa: list[dict[str, Any]] = Field(default_factory=list)
    authRoles: list[dict[str, Any]] = Field(default_factory=list)
    promptScope: str = Field(default="", max_length=4000)
    previousPlan: list[dict[str, Any]] = Field(default_factory=list)
    knowledgeItems: list[dict[str, Any]] = Field(default_factory=list, max_length=200)
    caseRegistry: list[dict[str, Any]] = Field(default_factory=list, max_length=300)


class AutoSignupRequest(Contract):
    targetUrl: str = Field(min_length=1, max_length=2048)
    signupUrl: str | None = None
    allowedHosts: list[str] = Field(default_factory=list, max_length=32)


class ProjectRefinePlanRequest(Contract):
    baseUrl: str = Field(min_length=1, max_length=2048)
    currentPlan: list[dict[str, Any]] = Field(default_factory=list)
    normalizedSpec: dict[str, Any] = Field(default_factory=dict)
    explorationNotes: dict[str, Any] = Field(default_factory=dict)
    userFeedback: str = Field(min_length=1, max_length=3000)
    authRoles: list[dict[str, Any]] = Field(default_factory=list)


class ProjectAgentChatRequest(Contract):
    message: str = Field(default="", max_length=4000)
    cardAction: dict[str, Any] | None = None
    attachments: dict[str, Any] = Field(default_factory=dict)
    projectState: dict[str, Any] = Field(default_factory=dict)
    recentMessages: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    latestRun: dict[str, Any] | None = None
    allowedHosts: list[str] = Field(default_factory=list, max_length=32)


class SummarizeRunReportRequest(Contract):
    targetUrl: str = Field(min_length=1, max_length=2048)
    useCases: list[dict[str, Any]] = Field(default_factory=list)
    findings: list[dict[str, Any]] = Field(default_factory=list)
    bottleneckReport: dict[str, Any] | None = None
    normalizedSpec: dict[str, Any] | None = None
    previousRunUseCases: list[dict[str, Any]] = Field(default_factory=list, max_length=50)
    healProposals: list[dict[str, Any]] = Field(default_factory=list, max_length=100)
    telemetry: dict[str, Any] | None = None
    servedKnowledgeIds: list[str] = Field(default_factory=list, max_length=100)


class CurateMemoryRequest(Contract):
    runSummary: dict[str, Any] = Field(default_factory=dict)
    existingItems: list[dict[str, Any]] = Field(default_factory=list, max_length=300)
    runId: str | None = None


class InvestigateCaseRequest(Contract):
    caseId: str = Field(min_length=1, max_length=80)
    caseName: str = Field(default="", max_length=240)
    name: str = Field(default="", max_length=240)
    description: str = Field(default="", max_length=2000)
    targetUrl: str = Field(default="", max_length=2048)
    httpMethod: str = Field(default="GET", max_length=16)
    status: str = Field(default="PLANNED", max_length=24)
    blockReasonType: str | None = Field(default=None, max_length=64)
    httpStatus: int = Field(default=0, ge=0, le=599)
    latencyMs: int = Field(default=0, ge=0)
    failureSummary: str = Field(default="", max_length=2000)
    expectedOutcome: str = Field(default="", max_length=1000)
    pageTitle: str = Field(default="", max_length=300)
    excerpt: str = Field(default="", max_length=2000)
    visitedPages: list[str] = Field(default_factory=list, max_length=20)
    findings: list[dict[str, Any]] = Field(default_factory=list, max_length=30)
    stepLogs: list[dict[str, Any]] = Field(default_factory=list, max_length=40)
    codeSummary: dict[str, Any] = Field(default_factory=dict)
    mode: Literal["CAUSE", "FIX", "TICKET_DRAFT", "ALL"] = "ALL"


class ExtractRequirementsRequest(Contract):
    docsContext: str = Field(default="", max_length=200000)
    openapiSpec: dict[str, Any] | str | None = None
    codeSummary: dict[str, Any] = Field(default_factory=dict)
    stateGraph: dict[str, Any] | None = None
    clarificationQa: list[dict[str, Any]] = Field(default_factory=list)
    authRoles: list[dict[str, Any]] = Field(default_factory=list)


class ExploreV2Request(Contract):
    baseUrl: str = Field(min_length=1, max_length=2048)
    allowedHosts: list[str] = Field(default_factory=list, max_length=32)
    authProfiles: list[dict[str, Any]] = Field(default_factory=list, max_length=10)
    maxStepsPerRole: int = Field(default=8, ge=2, le=16)
    environmentType: Literal["DEVELOPMENT", "STAGING", "PRODUCTION"] = "STAGING"
    allowMutations: bool = False


class DesignPlanV2Request(Contract):
    baseUrl: str = Field(min_length=1, max_length=2048)
    requirements: list[dict[str, Any]] = Field(default_factory=list)
    stateGraph: dict[str, Any] | None = None
    docsContext: str = Field(default="", max_length=200000)
    openapiSpec: dict[str, Any] | str | None = None
    authRoles: list[dict[str, Any]] = Field(default_factory=list)
    promptScope: str = Field(default="", max_length=4000)


class RunAgenticCaseRequest(Contract):
    baseUrl: str = Field(min_length=1, max_length=2048)
    allowedHosts: list[str] = Field(default_factory=list, max_length=32)
    caseId: str = Field(default="AGENT-001", max_length=80)
    requirementCode: str = Field(default="", max_length=40)
    testGoal: str = Field(min_length=1, max_length=2000)
    role: str = Field(default="guest", max_length=40)
    targetUrl: str = Field(default="", max_length=2048)
    testData: dict[str, Any] = Field(default_factory=dict)
    expectedOutcome: str = Field(default="", max_length=1000)
    authProfiles: list[dict[str, Any]] = Field(default_factory=list, max_length=10)
    maxSteps: int = Field(default=16, ge=2, le=25)
    environmentType: Literal["DEVELOPMENT", "STAGING", "PRODUCTION"] = "STAGING"
    allowMutations: bool = False
    recordTracePath: str = Field(default="", max_length=512)


class GitHubSyncRequest(Contract):
    githubRepoUrl: str = Field(min_length=1, max_length=1024)
    githubBranch: str | None = Field(default=None, max_length=160)
    githubToken: str | None = Field(default=None, max_length=512)


class GitHubSearchRequest(Contract):
    repoFullName: str = Field(min_length=3, max_length=256)
    ref: str = Field(default="", max_length=160)
    query: str = Field(min_length=1, max_length=300)
    pathPrefix: str = Field(default="", max_length=256)
    limit: int = Field(default=8, ge=1, le=20)
    githubToken: str | None = Field(default=None, max_length=512)


class GitHubReadFileRequest(Contract):
    repoFullName: str = Field(min_length=3, max_length=256)
    ref: str = Field(default="", max_length=160)
    path: str = Field(min_length=1, max_length=512)
    startLine: int = Field(default=1, ge=1)
    endLine: int = Field(default=160, ge=1)
    githubToken: str | None = Field(default=None, max_length=512)


class ExtractDocBase64Request(Contract):
    filename: str = Field(min_length=1, max_length=255)
    contentType: str = Field(default="", max_length=120)
    contentBase64: str = Field(min_length=1, max_length=15_000_000)
