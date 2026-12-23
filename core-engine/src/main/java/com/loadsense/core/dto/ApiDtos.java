package com.loadsense.core.dto;

import com.loadsense.core.entity.*;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.Instant;
import java.util.*;

public final class ApiDtos {
    private ApiDtos() {}
    public record Credentials(@NotBlank @Pattern(regexp="[a-zA-Z0-9_.-]{3,40}") String username,
                              @NotBlank @Size(min=8, max=72) String password) {}
    public record AuthResponse(String token, String username, UUID userId, Instant expiresAt) {}
    public record ScenarioStep(
        @Size(max=80) String name,
        @NotBlank @Size(max=2048) String targetUrl,
        @NotBlank @Pattern(regexp="GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS") String httpMethod,
        Map<String,String> headers,
        @Size(max=65536) String body,
        @Pattern(regexp="^$|^[a-zA-Z_][a-zA-Z0-9_]{0,63}$", message="Tên biến trích xuất chỉ gồm chữ, số và _") String extractVar,
        @Size(max=256) String extractPath) {}
    public record ConfigRequest(
        @NotBlank @Size(max=120) String name,
        @NotBlank @Size(max=2048) String targetUrl,
        @NotBlank @Pattern(regexp="GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS") String httpMethod,
        Map<String,String> headers, @Size(max=65536) String body,
        @Min(1) @Max(300) int virtualUsers, @Min(1) @Max(600) int durationSeconds,
        @Min(1) @Max(500) int requestsPerSecond, @Min(100) @Max(30000) int timeoutMs,
        @Pattern(regexp="CONSTANT|RAMP_UP|STEP_STRESS|SPIKE") String loadProfile,
        @Min(0) @Max(600) Integer rampUpSeconds,
        @Size(max=3) List<@Valid ScenarioStep> steps) {
        public ConfigRequest(String name, String targetUrl, String httpMethod, Map<String,String> headers,
            String body, int virtualUsers, int durationSeconds, int requestsPerSecond, int timeoutMs) {
            this(name, targetUrl, httpMethod, headers, body, virtualUsers, durationSeconds, requestsPerSecond, timeoutMs, "CONSTANT", 0, List.of());
        }
        public String resolvedProfile() {
            return (loadProfile == null || loadProfile.isBlank()) ? "CONSTANT" : loadProfile;
        }
        public int resolvedRampUpSeconds() {
            return rampUpSeconds == null ? 0 : rampUpSeconds;
        }
        public List<ScenarioStep> resolvedSteps() {
            return steps == null ? List.of() : steps;
        }
    }
    public record ConfigView(UUID id, String name, String targetUrl, String httpMethod,
        Map<String,String> headers, String body, int virtualUsers, int durationSeconds,
        int requestsPerSecond, int timeoutMs, String loadProfile, int rampUpSeconds,
        List<ScenarioStep> steps, Instant createdAt, Instant updatedAt) {}
    public record StartRequest(@AssertTrue(message="Cần xác nhận quyền kiểm thử API đích") boolean authorizedTarget,
                               UUID mockDataSetId, Boolean autoAiAnalyze) {}
    public record UserSettingsDto(
        boolean autoAiAnalyze,
        boolean earlyAnomalyEnabled,
        @DecimalMin("0.5") @DecimalMax("100.0") double anomalyErrorRateThreshold,
        @Min(50) @Max(30000) int anomalyP95ThresholdMs,
        boolean autoStopOnAnomaly) {}
    public record ApproveHostRequest(@NotBlank @Size(max=253) String host,
        @AssertTrue(message="Cần xác nhận quyền kiểm thử host") boolean authorized) {}
    public record DataSetRequest(@NotBlank @Size(max=120) String name,
                                @Size(max=65536) String schemaJson, @NotBlank @Size(max=262144) String payloadsJson) {}
    public record MetricView(UUID id, Instant sampleTime, double elapsedSeconds, long totalRequests,
        long failedRequests, double throughput, double avgLatencyMs, double p50LatencyMs,
        double p95LatencyMs, double errorRate, int activeUsers,
        double p99LatencyMs, double maxLatencyMs, double intervalP95Ms, double intervalErrorRate) {
        public MetricView(UUID id, Instant sampleTime, double elapsedSeconds, long totalRequests,
            long failedRequests, double throughput, double avgLatencyMs, double p50LatencyMs,
            double p95LatencyMs, double errorRate, int activeUsers) {
            this(id, sampleTime, elapsedSeconds, totalRequests, failedRequests, throughput,
                avgLatencyMs, p50LatencyMs, p95LatencyMs, errorRate, activeUsers, 0, 0, 0, 0);
        }
        public static MetricView of(TestMetric m) {
            return new MetricView(m.id,m.sampleTime,m.elapsedSeconds,m.totalRequests,m.failedRequests,
                m.throughput,m.avgLatencyMs,m.p50LatencyMs,m.p95LatencyMs,m.errorRate,m.activeUsers,
                m.p99LatencyMs,m.maxLatencyMs,m.intervalP95Ms,m.intervalErrorRate);
        }
    }
    public record ExecutionView(UUID id, UUID testConfigId, String name, String targetUrl,
        String httpMethod, int virtualUsers, int durationSeconds, int requestsPerSecond,
        ExecutionStatus status, Instant startTime, Instant endTime, Instant createdAt,
        String failureReason, long totalRequests, long failedRequests, double avgLatencyMs,
        double p50LatencyMs, double p95LatencyMs, double throughput, double errorRate,
        UUID mockDataSetId, Map<String, Long> errorBreakdown, String anomalyWarning,
        String loadProfile, double p99LatencyMs, double maxLatencyMs, String stopReason) {
        public ExecutionView(UUID id, UUID testConfigId, String name, String targetUrl,
            String httpMethod, int virtualUsers, int durationSeconds, int requestsPerSecond,
            ExecutionStatus status, Instant startTime, Instant endTime, Instant createdAt,
            String failureReason, long totalRequests, long failedRequests, double avgLatencyMs,
            double p50LatencyMs, double p95LatencyMs, double throughput, double errorRate,
            UUID mockDataSetId, Map<String, Long> errorBreakdown, String anomalyWarning) {
            this(id, testConfigId, name, targetUrl, httpMethod, virtualUsers, durationSeconds,
                requestsPerSecond, status, startTime, endTime, createdAt, failureReason,
                totalRequests, failedRequests, avgLatencyMs, p50LatencyMs, p95LatencyMs,
                throughput, errorRate, mockDataSetId, errorBreakdown, anomalyWarning,
                "CONSTANT", 0, 0, null);
        }
    }
    public record ExecutionEvent(ExecutionView execution, MetricView metric) {}
    public record ProbeRequest(
        @NotBlank @Size(max=2048) String targetUrl,
        @Pattern(regexp="GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS") String httpMethod,
        Map<String,String> headers,
        @Size(max=65536) String body,
        @AssertTrue(message="Cần xác nhận quyền kiểm thử API đích") boolean authorizedTarget) {
        public String resolvedMethod() {
            return (httpMethod == null || httpMethod.isBlank()) ? "GET" : httpMethod;
        }
    }
    public record ProbeResponse(
        String targetUrl, String httpMethod, int status, long latencyMs, String contentType,
        Map<String,String> responseHeaders, List<String> suggestedExtractPaths,
        String bodyPreview, boolean reachable, String error) {}
    public record DiscoverRequest(
        @NotBlank @Size(max=2048) String targetUrl,
        @AssertTrue(message="Cần xác nhận quyền kiểm thử URL/host đích") boolean authorizedTarget) {}
    public record DiscoveredEndpoint(
        String name, String targetUrl, String httpMethod, String source,
        Integer probeStatus, Long probeLatencyMs, List<String> suggestedExtractPaths,
        String sampleBody, ConfigRequest proposedConfig) {}
    public record DiscoverResponse(
        ProbeResponse primaryProbe, List<DiscoveredEndpoint> endpoints, List<String> notes) {}
    public record CreateSuiteRequest(
        @NotBlank @Size(max=2048) String targetUrl,
        @Size(max=160) String name,
        @AssertTrue(message="Cần xác nhận quyền kiểm thử URL đích") boolean authorizedTarget,
        Integer maxCases) {
        public CreateSuiteRequest(String targetUrl, String name, boolean authorizedTarget) {
            this(targetUrl, name, authorizedTarget, 100);
        }
    }
    public record SuiteStepLog(int stepNumber, String action, String status, long durationMs, String detail,
        String screenshot, Map<String, Object> highlightBox, String currentUrl) {
        public SuiteStepLog(int stepNumber, String action, String status, long durationMs, String detail) {
            this(stepNumber, action, status, durationMs, detail, null, null, null);
        }
    }
    public record SuitePreview(
        String finalUrl, int httpStatus, long latencyMs, String contentType,
        int contentBytes, String pageTitle, List<String> headings, String excerpt,
        String htmlSnapshot, List<String> touchedElements, String screenshotDataUrl) {
        public SuitePreview(String finalUrl, int httpStatus, long latencyMs, String contentType,
            int contentBytes, String pageTitle, List<String> headings, String excerpt) {
            this(finalUrl, httpStatus, latencyMs, contentType, contentBytes, pageTitle, headings, excerpt, "", List.of(), null);
        }
        public SuitePreview(String finalUrl, int httpStatus, long latencyMs, String contentType,
            int contentBytes, String pageTitle, List<String> headings, String excerpt,
            String htmlSnapshot, List<String> touchedElements) {
            this(finalUrl, httpStatus, latencyMs, contentType, contentBytes, pageTitle, headings, excerpt, htmlSnapshot, touchedElements, null);
        }
    }
    public record SuiteDiagnosis(
        String previewSummary, String error, String cause, String fix, String fixPrompt, boolean aiGenerated) {
        public SuiteDiagnosis(String error, String cause, String fix, String fixPrompt) {
            this("", error, cause, fix, fixPrompt, false);
        }
    }
    public record SuiteTestCase(
        String id, String priority, String name, String description,
        String targetUrl, String httpMethod, List<String> steps,
        String status, Instant lastRunAt, Long latencyMs, String failureSummary,
        List<SuiteStepLog> runLog, SuitePreview preview, String playwrightCode, SuiteDiagnosis diagnosis,
        List<String> visitedPages, String parentPath, int depth, String actionLabel) {
        public SuiteTestCase(String id, String priority, String name, String description,
            String targetUrl, String httpMethod, List<String> steps,
            String status, Instant lastRunAt, Long latencyMs, String failureSummary,
            List<SuiteStepLog> runLog, SuitePreview preview, String playwrightCode, SuiteDiagnosis diagnosis) {
            this(id, priority, name, description, targetUrl, httpMethod, steps, status, lastRunAt, latencyMs,
                failureSummary, runLog, preview, playwrightCode, diagnosis, List.of(), null, 0, null);
        }
    }
    public record SuiteUseCaseGroup(String useCase, String slug, List<SuiteTestCase> testCases) {}
    public record UpdateSuitePlanRequest(String planYaml, List<SuiteUseCaseGroup> useCases) {}
    public record SuiteRunRequest(List<String> caseIds) {}
    public record StartAutonomousSuiteRequest(
        @NotBlank @Size(max=2048) String targetUrl,
        @Size(max=160) String name,
        @Size(max=4000) String promptScope,
        @AssertTrue(message="Cần xác nhận quyền kiểm thử URL đích") boolean authorizedTarget,
        Integer maxCases,
        boolean enableLoadProbe,
        @Pattern(regexp="QUICK|STANDARD|DEEP") String loadProbeLevel,
        UUID projectId,
        List<Map<String, Object>> plannedCases,
        List<AuthRoleInput> authProfiles,
        Map<String, Object> normalizedSpec,
        boolean gateRun,
        String environmentType,
        boolean allowMutations,
        UUID planVersionId,
        String requirementsSnapshotJson) {
        public StartAutonomousSuiteRequest(String targetUrl, String name, String promptScope, boolean authorizedTarget,
            Integer maxCases, boolean enableLoadProbe, String loadProbeLevel,
            UUID projectId, List<Map<String, Object>> plannedCases, List<AuthRoleInput> authProfiles,
            Map<String, Object> normalizedSpec, boolean gateRun) {
            this(targetUrl, name, promptScope, authorizedTarget, maxCases, enableLoadProbe, loadProbeLevel,
                projectId, plannedCases, authProfiles, normalizedSpec, gateRun, "STAGING", false, null, null);
        }
        public StartAutonomousSuiteRequest(String targetUrl, String name, String promptScope, boolean authorizedTarget,
            Integer maxCases, boolean enableLoadProbe, String loadProbeLevel) {
            this(targetUrl, name, promptScope, authorizedTarget, maxCases, enableLoadProbe, loadProbeLevel,
                null, null, null, null, false, "STAGING", false, null, null);
        }
        public StartAutonomousSuiteRequest(String targetUrl, String name, String promptScope, boolean authorizedTarget,
            Integer maxCases, boolean enableLoadProbe, String loadProbeLevel,
            UUID projectId, List<Map<String, Object>> plannedCases, List<AuthRoleInput> authProfiles,
            Map<String, Object> normalizedSpec) {
            this(targetUrl, name, promptScope, authorizedTarget, maxCases, enableLoadProbe, loadProbeLevel,
                projectId, plannedCases, authProfiles, normalizedSpec, false, "STAGING", false, null, null);
        }
        public String resolvedEnvironmentType() {
            return (environmentType == null || environmentType.isBlank()) ? "STAGING" : environmentType.trim().toUpperCase(java.util.Locale.ROOT);
        }
        public String resolvedLoadProbeLevel() {
            return (loadProbeLevel == null || loadProbeLevel.isBlank()) ? "STANDARD" : loadProbeLevel;
        }
    }
    public record FindingDto(
        String findingId, String caseId, String ruleId, String domain, String severity,
        String title, String endpointOrSelector, Integer httpStatus,
        List<String> reproductionSteps, String hardEvidence, String impact,
        String concreteFix, String agentFixPrompt) {}
    public record BottleneckEndpointRankDto(
        int rank, String method, String url, String path,
        double baselineP95Ms, double peakP95Ms, double amplificationFactor,
        double avgThroughputRps, long totalRequests, long failedRequests,
        double errorRate, Map<String, Long> errorBreakdown) {}
    public record BottleneckStageSampleDto(
        int stageIndex, int targetRps, double elapsedSeconds, double throughputRps,
        double p50LatencyMs, double p95LatencyMs, double p99LatencyMs, double errorRate) {}
    public record BottleneckReportDto(
        String level, double safeThroughputRps, Double breakingPointRps,
        String primaryBottleneckEndpoint, String bottleneckType,
        String verdictHeadline, String evidenceSummary,
        List<BottleneckEndpointRankDto> endpointRankings,
        List<BottleneckStageSampleDto> timelineSamples) {}
    public record SuiteScopeSummaryDto(
        String mode, String promptScope, boolean strictBoundary,
        List<Map<String, String>> requestedUseCases) {}
    public record SuiteLiveEventDto(
        UUID suiteId, String type, String runStatus, String caseId,
        String message, String currentUrl, String screenshot,
        Map<String, Object> highlightBox, Map<String, Object> step,
        FindingDto finding, BottleneckStageSampleDto bottleneckStage,
        TestSuiteView suiteSnapshot) {}
    public record DocChatMessageDto(
        @NotBlank @Pattern(regexp="user|assistant") String role,
        @NotBlank @Size(max=2000) String content) {}
    public record DocChatRequestDto(
        @NotBlank @Size(max=1200) String question,
        List<@Valid DocChatMessageDto> history) {}
    public record TestSuiteSummary(
        UUID id, String name, String targetUrl, int totalCases, int passedCases,
        int failedCases, int runningCases, Instant lastRunAt, Instant updatedAt,
        String runStatus, boolean loadProbeEnabled, String loadProbeLevel,
        String promptScope, int criticalFindings, int highFindings, int totalFindings,
        UUID projectId, Integer qualityScore, String releaseReadiness, boolean isGateRun,
        int blockedCases) {
        public TestSuiteSummary(UUID id, String name, String targetUrl, int totalCases, int passedCases,
            int failedCases, int runningCases, Instant lastRunAt, Instant updatedAt,
            String runStatus, boolean loadProbeEnabled, String loadProbeLevel,
            String promptScope, int criticalFindings, int highFindings, int totalFindings,
            UUID projectId, Integer qualityScore, String releaseReadiness, boolean isGateRun) {
            this(id, name, targetUrl, totalCases, passedCases, failedCases, runningCases, lastRunAt, updatedAt,
                runStatus, loadProbeEnabled, loadProbeLevel, promptScope, criticalFindings, highFindings, totalFindings,
                projectId, qualityScore, releaseReadiness, isGateRun, 0);
        }
        public TestSuiteSummary(UUID id, String name, String targetUrl, int totalCases, int passedCases,
            int failedCases, int runningCases, Instant lastRunAt, Instant updatedAt) {
            this(id, name, targetUrl, totalCases, passedCases, failedCases, runningCases, lastRunAt, updatedAt,
                "IDLE", false, "STANDARD", null, 0, 0, 0, null, null, null, false, 0);
        }
        public TestSuiteSummary(UUID id, String name, String targetUrl, int totalCases, int passedCases,
            int failedCases, int runningCases, Instant lastRunAt, Instant updatedAt,
            String runStatus, boolean loadProbeEnabled, String loadProbeLevel,
            String promptScope, int criticalFindings, int highFindings, int totalFindings) {
            this(id, name, targetUrl, totalCases, passedCases, failedCases, runningCases, lastRunAt, updatedAt,
                runStatus, loadProbeEnabled, loadProbeLevel, promptScope, criticalFindings, highFindings, totalFindings,
                null, null, null, false, 0);
        }
        public TestSuiteSummary(UUID id, String name, String targetUrl, int totalCases, int passedCases,
            int failedCases, int runningCases, Instant lastRunAt, Instant updatedAt,
            String runStatus, boolean loadProbeEnabled, String loadProbeLevel,
            String promptScope, int criticalFindings, int highFindings, int totalFindings,
            UUID projectId, Integer qualityScore, String releaseReadiness) {
            this(id, name, targetUrl, totalCases, passedCases, failedCases, runningCases, lastRunAt, updatedAt,
                runStatus, loadProbeEnabled, loadProbeLevel, promptScope, criticalFindings, highFindings, totalFindings,
                projectId, qualityScore, releaseReadiness, false, 0);
        }
    }
    public record TestSuiteView(
        UUID id, String name, String targetUrl, String planYaml, List<SuiteUseCaseGroup> useCases,
        int totalCases, int passedCases, int failedCases, int runningCases,
        Instant lastRunAt, Instant createdAt, Instant updatedAt,
        String promptScope, String runStatus, boolean loadProbeEnabled, String loadProbeLevel,
        List<FindingDto> findings, BottleneckReportDto bottleneckReport, SuiteScopeSummaryDto scopeSummary,
        UUID projectId, Map<String, Object> aiReport, boolean isGateRun,
        Map<String, Object> telemetry, Map<String, Object> regressionDiff, int blockedCases) {
        public TestSuiteView(UUID id, String name, String targetUrl, String planYaml, List<SuiteUseCaseGroup> useCases,
            int totalCases, int passedCases, int failedCases, int runningCases,
            Instant lastRunAt, Instant createdAt, Instant updatedAt,
            String promptScope, String runStatus, boolean loadProbeEnabled, String loadProbeLevel,
            List<FindingDto> findings, BottleneckReportDto bottleneckReport, SuiteScopeSummaryDto scopeSummary,
            UUID projectId, Map<String, Object> aiReport, boolean isGateRun,
            Map<String, Object> telemetry, Map<String, Object> regressionDiff) {
            this(id, name, targetUrl, planYaml, useCases, totalCases, passedCases, failedCases, runningCases,
                lastRunAt, createdAt, updatedAt, promptScope, runStatus, loadProbeEnabled, loadProbeLevel,
                findings, bottleneckReport, scopeSummary, projectId, aiReport, isGateRun, telemetry, regressionDiff, 0);
        }
        public TestSuiteView(UUID id, String name, String targetUrl, String planYaml, List<SuiteUseCaseGroup> useCases,
            int totalCases, int passedCases, int failedCases, int runningCases,
            Instant lastRunAt, Instant createdAt, Instant updatedAt) {
            this(id, name, targetUrl, planYaml, useCases, totalCases, passedCases, failedCases, runningCases,
                lastRunAt, createdAt, updatedAt, null, "IDLE", false, "STANDARD", List.of(), null, null, null, null, false, null, null, 0);
        }
        public TestSuiteView(UUID id, String name, String targetUrl, String planYaml, List<SuiteUseCaseGroup> useCases,
            int totalCases, int passedCases, int failedCases, int runningCases,
            Instant lastRunAt, Instant createdAt, Instant updatedAt,
            String promptScope, String runStatus, boolean loadProbeEnabled, String loadProbeLevel,
            List<FindingDto> findings, BottleneckReportDto bottleneckReport, SuiteScopeSummaryDto scopeSummary) {
            this(id, name, targetUrl, planYaml, useCases, totalCases, passedCases, failedCases, runningCases,
                lastRunAt, createdAt, updatedAt, promptScope, runStatus, loadProbeEnabled, loadProbeLevel,
                findings, bottleneckReport, scopeSummary, null, null, false, null, null, 0);
        }
        public TestSuiteView(UUID id, String name, String targetUrl, String planYaml, List<SuiteUseCaseGroup> useCases,
            int totalCases, int passedCases, int failedCases, int runningCases,
            Instant lastRunAt, Instant createdAt, Instant updatedAt,
            String promptScope, String runStatus, boolean loadProbeEnabled, String loadProbeLevel,
            List<FindingDto> findings, BottleneckReportDto bottleneckReport, SuiteScopeSummaryDto scopeSummary,
            UUID projectId, Map<String, Object> aiReport) {
            this(id, name, targetUrl, planYaml, useCases, totalCases, passedCases, failedCases, runningCases,
                lastRunAt, createdAt, updatedAt, promptScope, runStatus, loadProbeEnabled, loadProbeLevel,
                findings, bottleneckReport, scopeSummary, projectId, aiReport, false, null, null, 0);
        }
    }

    // ---- v3 Project & Agent Session DTOs ----
    public record AuthRoleInput(
        @NotBlank @Size(max=40) String roleName,
        @Size(max=2048) String loginUrl,
        @NotBlank @Size(max=200) String username,
        @Size(max=300) String password,
        @Size(max=200) String usernameSelector,
        @Size(max=200) String passwordSelector,
        @Size(max=200) String submitSelector) {}

    public record AuthRoleMasked(
        String roleName, String loginUrl, String usernameHint, boolean hasPassword) {}

    public record CreateProjectRequest(
        @NotBlank @Size(max=160) String name,
        @Size(max=2000) String description,
        @NotBlank @Size(max=2048) String baseUrl,
        @Size(max=1024) String githubRepoUrl,
        @Size(max=120) String githubBranch,
        @Size(max=400) String githubToken,
        @Size(max=200000) String docsContext,
        List<@Valid AuthRoleInput> authRoles,
        @AssertTrue(message="Cần xác nhận quyền kiểm thử website đích") boolean authorizedTarget,
        @Pattern(regexp="UI|API") String projectType,
        @Pattern(regexp="STAGING|PRODUCTION") String environmentType) {
        public CreateProjectRequest(String name, String description, String baseUrl, String githubRepoUrl,
            String githubBranch, String githubToken, String docsContext, List<AuthRoleInput> authRoles, boolean authorizedTarget) {
            this(name, description, baseUrl, githubRepoUrl, githubBranch, githubToken, docsContext, authRoles, authorizedTarget, "UI", "STAGING");
        }
    }

    public record ConversationalProjectRequest(
        @Size(max=4000) String prompt,
        @Size(max=160) String name,
        @Size(max=2048) String baseUrl,
        @Pattern(regexp="UI|API") String projectType,
        @Pattern(regexp="STAGING|PRODUCTION") String environmentType,
        @Size(max=1024) String githubRepoUrl,
        @Size(max=120) String githubBranch,
        @Size(max=400) String githubToken,
        @Size(max=200000) String docsContext,
        List<@Valid AuthRoleInput> authRoles,
        boolean authorizedTarget) {}

    public record UpdateProjectRequest(
        @Size(max=160) String name,
        @Size(max=2000) String description,
        @Size(max=2048) String baseUrl,
        @Size(max=1024) String githubRepoUrl,
        @Size(max=120) String githubBranch,
        @Size(max=400) String githubToken,
        @Size(max=200000) String docsContext,
        List<@Valid AuthRoleInput> authRoles,
        @Pattern(regexp="UI|API") String projectType,
        @Pattern(regexp="STAGING|PRODUCTION") String environmentType) {}

    public record ApplyPlanRequest(
        List<String> selectedCaseIds,
        boolean runImmediately,
        boolean enableLoadProbe,
        @Pattern(regexp="QUICK|STANDARD|DEEP") String loadProbeLevel) {
        public String resolvedLoadProbeLevel() {
            return (loadProbeLevel == null || loadProbeLevel.isBlank()) ? "STANDARD" : loadProbeLevel;
        }
    }

    public record ApplyPlanResponseDto(
        TestProjectDetail project,
        TestSuiteView startedRun) {}

    public record ProjectSessionDto(
        String sessionId,
        String title,
        int messageCount,
        Instant lastMessageAt) {}

    public record ClarifyProjectRequest(
        List<Map<String, Object>> answers,
        List<@Valid AuthRoleInput> authRoles,
        @Size(max=4000) String promptScope) {}

    public record RefinePlanRequest(
        @NotBlank @Size(max=3000) String feedback) {}

    public record UpdateProjectPlanRequest(
        List<Map<String, Object>> useCases) {}

    public record StartProjectRunRequest(
        @Size(max=4000) String promptScope,
        List<String> caseIds,
        boolean enableLoadProbe,
        @Pattern(regexp="QUICK|STANDARD|DEEP") String loadProbeLevel,
        boolean gateRun) {
        public StartProjectRunRequest(String promptScope, List<String> caseIds, boolean enableLoadProbe, String loadProbeLevel) {
            this(promptScope, caseIds, enableLoadProbe, loadProbeLevel, false);
        }
        public String resolvedLoadProbeLevel() {
            return (loadProbeLevel == null || loadProbeLevel.isBlank()) ? "STANDARD" : loadProbeLevel;
        }
    }

    public record ProjectAgentAttachmentsDto(
        @Size(max=2048) String targetUrl,
        @Size(max=1024) String githubRepoUrl,
        @Size(max=120) String githubBranch,
        @Size(max=400) String githubToken,
        @Size(max=200000) String docsContext,
        List<@Valid AuthRoleInput> authRoles) {}

    public record ProjectAgentChatRequestDto(
        @Size(max=4000) String message,
        Map<String, Object> cardAction,
        @Valid ProjectAgentAttachmentsDto attachments) {}

    public record ProjectAgentMessageView(
        UUID id, UUID projectId, String sessionId, String role, String content,
        String actionType, String cardType, Map<String, Object> cardPayload,
        Instant createdAt) {
        public ProjectAgentMessageView(UUID id, UUID projectId, String role, String content,
            String actionType, String cardType, Map<String, Object> cardPayload, Instant createdAt) {
            this(id, projectId, "session-1", role, content, actionType, cardType, cardPayload, createdAt);
        }
    }

    public record ProjectCaseStatsDto(int passed, int blocked, int failed, int totalExecuted) {}

    public record ProjectEnvironmentDto(
        UUID id, UUID projectId, String name, String baseUrl, String environmentType,
        List<AuthRoleMasked> authAccounts, int lastBlockedSigninCount, boolean isDefault,
        Instant createdAt, Instant updatedAt) {}

    public record UpsertEnvironmentRequest(
        @Size(max=80) String name,
        @Size(max=2048) String baseUrl,
        @Pattern(regexp="STAGING|PRODUCTION") String environmentType,
        List<@Valid AuthRoleInput> authAccounts,
        Boolean isDefault) {}

    public record ContextSourceDto(
        UUID id, UUID projectId, UUID environmentId, String sourceType, String title,
        String repoUrl, String repoBranch, boolean hasSecretToken,
        int contentLength, String contentPreview, Map<String, Object> metadata,
        Instant createdAt, Instant updatedAt) {}

    public record CreateContextSourceRequest(
        UUID environmentId,
        @Pattern(regexp="GITHUB_REPO|PRD_DOC|OPENAPI_SPEC|NOTE") String sourceType,
        @NotBlank @Size(max=200) String title,
        @Size(max=1024) String repoUrl,
        @Size(max=120) String repoBranch,
        @Size(max=400) String secretToken,
        @Size(max=50000) String contentText) {}

    public record ProjectExplorationDto(
        UUID id, UUID projectId, String sessionId, UUID environmentId, String targetUrl,
        String landingImageUrl, List<Map<String, Object>> walkthroughSteps,
        String aiDocMarkdown, Map<String, Object> structuredNotes, Instant createdAt) {}

    public record TestProjectSummary(
        UUID id, String name, String description, String baseUrl,
        String githubRepoUrl, boolean hasGithubToken, boolean hasDocs,
        int roleCount, String onboardingStatus, int totalRuns,
        Integer latestPassRate, Integer latestQualityScore,
        Instant createdAt, Instant updatedAt,
        String projectType, String environmentType, int committedCaseCount, int pendingProposalCount,
        ProjectCaseStatsDto caseStats) {
        public TestProjectSummary(UUID id, String name, String description, String baseUrl,
            String githubRepoUrl, boolean hasGithubToken, boolean hasDocs,
            int roleCount, String onboardingStatus, int totalRuns,
            Integer latestPassRate, Integer latestQualityScore,
            Instant createdAt, Instant updatedAt,
            String projectType, String environmentType, int committedCaseCount, int pendingProposalCount) {
            this(id, name, description, baseUrl, githubRepoUrl, hasGithubToken, hasDocs,
                roleCount, onboardingStatus, totalRuns, latestPassRate, latestQualityScore,
                createdAt, updatedAt, projectType, environmentType, committedCaseCount, pendingProposalCount,
                new ProjectCaseStatsDto(0, 0, 0, 0));
        }
        public TestProjectSummary(UUID id, String name, String description, String baseUrl,
            String githubRepoUrl, boolean hasGithubToken, boolean hasDocs,
            int roleCount, String onboardingStatus, int totalRuns,
            Integer latestPassRate, Integer latestQualityScore,
            Instant createdAt, Instant updatedAt) {
            this(id, name, description, baseUrl, githubRepoUrl, hasGithubToken, hasDocs,
                roleCount, onboardingStatus, totalRuns, latestPassRate, latestQualityScore,
                createdAt, updatedAt, "UI", "STAGING", 0, 0, new ProjectCaseStatsDto(0, 0, 0, 0));
        }
    }

    public record TestProjectDetail(
        UUID id, String name, String description, String baseUrl,
        String githubRepoUrl, String githubBranch, boolean hasGithubToken,
        String docsContext, List<AuthRoleMasked> authRoles,
        Map<String, Object> codeSummary, Map<String, Object> explorationNotes,
        Map<String, Object> normalizedSpec, List<Map<String, Object>> clarificationQa,
        List<Map<String, Object>> proposedPlan, String onboardingStatus,
        List<TestSuiteSummary> runs, List<ProjectAgentMessageView> messages,
        Instant createdAt, Instant updatedAt,
        String projectType, String environmentType, List<Map<String, Object>> committedCases,
        String activeSessionId, List<ProjectSessionDto> sessions,
        ProjectCaseStatsDto caseStats) {
        public TestProjectDetail(UUID id, String name, String description, String baseUrl,
            String githubRepoUrl, String githubBranch, boolean hasGithubToken,
            String docsContext, List<AuthRoleMasked> authRoles,
            Map<String, Object> codeSummary, Map<String, Object> explorationNotes,
            Map<String, Object> normalizedSpec, List<Map<String, Object>> clarificationQa,
            List<Map<String, Object>> proposedPlan, String onboardingStatus,
            List<TestSuiteSummary> runs, List<ProjectAgentMessageView> messages,
            Instant createdAt, Instant updatedAt,
            String projectType, String environmentType, List<Map<String, Object>> committedCases,
            String activeSessionId, List<ProjectSessionDto> sessions) {
            this(id, name, description, baseUrl, githubRepoUrl, githubBranch, hasGithubToken,
                docsContext, authRoles, codeSummary, explorationNotes, normalizedSpec, clarificationQa,
                proposedPlan, onboardingStatus, runs, messages, createdAt, updatedAt,
                projectType, environmentType, committedCases, activeSessionId, sessions,
                new ProjectCaseStatsDto(0, 0, 0, 0));
        }
        public TestProjectDetail(UUID id, String name, String description, String baseUrl,
            String githubRepoUrl, String githubBranch, boolean hasGithubToken,
            String docsContext, List<AuthRoleMasked> authRoles,
            Map<String, Object> codeSummary, Map<String, Object> explorationNotes,
            Map<String, Object> normalizedSpec, List<Map<String, Object>> clarificationQa,
            List<Map<String, Object>> proposedPlan, String onboardingStatus,
            List<TestSuiteSummary> runs, List<ProjectAgentMessageView> messages,
            Instant createdAt, Instant updatedAt) {
            this(id, name, description, baseUrl, githubRepoUrl, githubBranch, hasGithubToken,
                docsContext, authRoles, codeSummary, explorationNotes, normalizedSpec, clarificationQa,
                proposedPlan, onboardingStatus, runs, messages, createdAt, updatedAt,
                "UI", "STAGING", List.of(), "session-1", List.of(), new ProjectCaseStatsDto(0, 0, 0, 0));
        }
    }

    public record ProjectAgentChatResponseDto(
        ProjectAgentMessageView userMessage,
        ProjectAgentMessageView assistantMessage,
        TestProjectDetail project,
        TestSuiteView startedRun) {}

    // ---- Milestone 2: Knowledge Memory, Heal Proposals, API Keys, Digest & Evidence DTOs ----
    public record KnowledgeItemDto(
        UUID id, UUID projectId, String kind, String scopePath, String title,
        Map<String, Object> content, String status, double trustScore,
        int verifiedCount, int contradictionCount, UUID sourceRunId,
        Instant lastVerifiedAt, Instant createdAt, Instant updatedAt) {}

    public record CreateKnowledgeItemRequest(
        @Pattern(regexp="PRODUCT_FACT|PROCEDURE|AUTH_PATTERN|OVERLAY_RULE|BUSINESS_RULE") String kind,
        @Size(max=512) String scopePath,
        @NotBlank @Size(max=200) String title,
        Map<String, Object> content,
        @Pattern(regexp="CANDIDATE|ACTIVE|STALE|RETIRED") String status) {}

    public record UpdateKnowledgeItemRequest(
        @Size(max=200) String title,
        @Size(max=512) String scopePath,
        Map<String, Object> content,
        @Pattern(regexp="CANDIDATE|ACTIVE|STALE|RETIRED") String status,
        Double trustScore) {}

    public record HealProposalDto(
        UUID id, UUID projectId, UUID suiteId, String caseId, int stepNumber,
        Map<String, Object> oldStep, Map<String, Object> proposedStep,
        String reason, double confidence, String status,
        Instant createdAt, Instant resolvedAt) {}

    public record CreateApiKeyRequest(
        @NotBlank @Size(max=120) String name,
        @Size(max=256) String scopes,
        @Min(1) @Max(365) Integer expiresInDays) {}

    public record ApiKeySummaryDto(
        UUID id, String name, String keyPrefix, String scopes,
        boolean revoked, Instant lastUsedAt, Instant expiresAt, Instant createdAt) {}

    public record ApiKeyCreatedDto(
        UUID id, String name, String keyPrefix, String apiKey,
        String scopes, Instant expiresAt, Instant createdAt) {}

    public record RunDigestDto(
        UUID suiteId, UUID projectId, String name, String targetUrl, String runStatus,
        boolean isGateRun, int totalCases, int passedCases, int failedCases,
        double passRate, Integer qualityScore, String releaseReadiness,
        int criticalFindings, int highFindings, long pendingHealProposals,
        Map<String, Object> regressionDiff, Map<String, Object> telemetry,
        List<Map<String, Object>> failedCaseSummaries, List<Map<String, Object>> issueClusters,
        int blockedCases) {
        public RunDigestDto(
            UUID suiteId, UUID projectId, String name, String targetUrl, String runStatus,
            boolean isGateRun, int totalCases, int passedCases, int failedCases,
            double passRate, Integer qualityScore, String releaseReadiness,
            int criticalFindings, int highFindings, long pendingHealProposals,
            Map<String, Object> regressionDiff, Map<String, Object> telemetry,
            List<Map<String, Object>> failedCaseSummaries, List<Map<String, Object>> issueClusters) {
            this(suiteId, projectId, name, targetUrl, runStatus, isGateRun, totalCases, passedCases, failedCases,
                passRate, qualityScore, releaseReadiness, criticalFindings, highFindings, pendingHealProposals,
                regressionDiff, telemetry, failedCaseSummaries, issueClusters, 0);
        }
    }

    public record CaseEvidenceDto(
        UUID suiteId, String caseId, String name, String status, String targetUrl,
        String httpMethod, Long latencyMs, String failureSummary,
        List<SuiteStepLog> runLog, List<FindingDto> findings,
        SuitePreview preview, SuiteDiagnosis diagnosis, String playwrightCode) {}

    public record InvestigateCaseRequest(
        @Pattern(regexp="CAUSE|FIX|TICKET_DRAFT|ALL") String mode) {}

    public record CaseInvestigationDto(
        String caseId, String mode, String status, String causeCategory, double confidence,
        String rootCause, List<String> evidencePoints, String proposedFix, String fixPrompt,
        Map<String, Object> ticketDraft, boolean aiGenerated) {}

    public record BugTicketDto(
        UUID id, UUID projectId, String ticketCode, UUID suiteId, String caseId, String caseName,
        String title, String severity, String status, String environmentName, String targetUrl,
        String rootCause, String proposedFix, String fixPrompt, List<String> stepsToReproduce,
        String expectedResult, String actualResult, List<String> evidenceFrames,
        String fingerprint, Instant createdAt, Instant updatedAt) {}

    public record CreateBugTicketRequest(
        UUID suiteId,
        @NotBlank @Size(max=80) String caseId,
        @Size(max=200) String caseName,
        @NotBlank @Size(max=240) String title,
        @Pattern(regexp="CRITICAL|HIGH|MEDIUM|LOW") String severity,
        @Size(max=80) String environmentName,
        @Size(max=2048) String targetUrl,
        String rootCause,
        String proposedFix,
        String fixPrompt,
        List<String> stepsToReproduce,
        String expectedResult,
        String actualResult,
        List<String> evidenceFrames,
        @Size(max=64) String fingerprint) {}

    public record UpdateBugTicketRequest(
        @Pattern(regexp="OPEN|IN_PROGRESS|RESOLVED|IGNORED") String status,
        @Pattern(regexp="CRITICAL|HIGH|MEDIUM|LOW") String severity,
        @Size(max=240) String title,
        String rootCause,
        String proposedFix,
        String fixPrompt) {}

    public record ProjectRequirementDto(
        UUID id, UUID projectId, String reqCode, String title, String description,
        String sourceCitation, String originType, List<String> roles,
        List<String> businessRules, List<String> acceptanceCriteria, List<String> endpoints,
        String priority, String confirmationStatus, List<String> openQuestions,
        int version, Instant createdAt, Instant updatedAt) {}

    public record UpsertRequirementRequest(
        @Size(max=200) String title,
        String description,
        @Size(max=160) String sourceCitation,
        @Pattern(regexp="SPECIFIED|OBSERVED|INFERRED") String originType,
        List<String> roles,
        List<String> businessRules,
        List<String> acceptanceCriteria,
        List<String> endpoints,
        @Pattern(regexp="CRITICAL|HIGH|MEDIUM|LOW") String priority,
        @Pattern(regexp="DRAFT|NEEDS_CLARIFICATION|CONFIRMED|OUT_OF_SCOPE") String confirmationStatus,
        List<String> openQuestions) {}

    public record ProjectStateGraphDto(
        UUID id, UUID projectId, String explorationMode, String baseUrl,
        List<String> rolesExplored, List<String> failedRoles,
        List<Map<String, Object>> states, List<Map<String, Object>> transitions,
        List<Map<String, Object>> unreachableAreas, List<Map<String, Object>> discoveredFeatures,
        Instant createdAt) {}

    public record TestPlanVersionDto(
        UUID id, UUID projectId, int versionNumber, String appVersionTag, String planSource,
        Map<String, Object> testPlan, List<Map<String, Object>> requirementsSnapshot,
        List<Map<String, Object>> casesSnapshot, Instant createdAt) {}

    public record ErrorResponse(String code, String message, Map<String,String> fields) {}
}
