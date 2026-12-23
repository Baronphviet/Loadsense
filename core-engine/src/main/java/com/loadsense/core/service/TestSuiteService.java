package com.loadsense.core.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.client.TargetHttpClient;
import com.loadsense.core.dto.ApiDtos.*;
import com.loadsense.core.entity.ActionLocatorCacheEntry;
import com.loadsense.core.entity.HealProposal;
import com.loadsense.core.entity.ProjectAgentMessage;
import com.loadsense.core.entity.ProjectEnvironment;
import com.loadsense.core.entity.ProjectKnowledgeItem;
import com.loadsense.core.entity.TestSuite;
import com.loadsense.core.repository.ActionLocatorCacheRepository;
import com.loadsense.core.repository.HealProposalRepository;
import com.loadsense.core.repository.ProjectAgentMessageRepository;
import com.loadsense.core.repository.ProjectEnvironmentRepository;
import com.loadsense.core.repository.ProjectKnowledgeItemRepository;
import com.loadsense.core.repository.TestSuiteRepository;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.yaml.snakeyaml.DumperOptions;
import org.yaml.snakeyaml.Yaml;

import java.net.URI;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Dịch vụ Auto Test Suite theo mô hình TestSprite:
 * - Deep Multi-Level BFS Crawler (3 tầng: Home -> Chuyên mục -> Trang con/Bài viết), sinh tới 100 Test Cases.
 * - Lưu cây phân nhánh (visitedPages, parentPath, depth, actionLabel) + HTML snapshot đã làm sạch (<base href>).
 * - Đồng bộ 2 chiều Form ↔ YAML, thực thi song song 8 worker và sinh chẩn đoán Error -> Cause -> Fix.
 */
@Service
public class TestSuiteService {
    private static final int CRAWL_TIMEOUT_MS = 4000;
    private static final int RUN_TIMEOUT_MS = 6000;
    private static final long SLA_LATENCY_MS = 3000L;
    private static final int DEFAULT_MAX_CASES = 100;
    private static final int HARD_MAX_CASES = 200;
    private static final int MAX_LEVEL1_CRAWL = 20;
    private static final int MAX_LEVEL2_CRAWL = 40;
    private static final int MAX_REDIRECT_HOPS = 4;
    private static final int MAX_SNAPSHOT_CHARS = 24000;

    private static final Pattern TITLE_TAG = Pattern.compile("<title[^>]*>(.*?)</title>", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private static final Pattern HEADING_TAG = Pattern.compile("<h[12][^>]*>(.*?)</h[12]>", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private static final Pattern ANCHOR_TAG = Pattern.compile("<a\\b[^>]*href\\s*=\\s*[\"']([^\"']+)[\"'][^>]*>(.*?)</a>", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private static final Pattern FORM_TAG = Pattern.compile("<form\\b([^>]*)>", Pattern.CASE_INSENSITIVE);
    private static final Pattern ACTION_ATTR = Pattern.compile("action\\s*=\\s*[\"']([^\"']+)[\"']", Pattern.CASE_INSENSITIVE);
    private static final Pattern METHOD_ATTR = Pattern.compile("method\\s*=\\s*[\"']([a-zA-Z]+)[\"']", Pattern.CASE_INSENSITIVE);
    private static final Pattern SCRIPT_TAG = Pattern.compile("<script\\b[^>]*>[\\s\\S]*?</script>", Pattern.CASE_INSENSITIVE);
    private static final Pattern EMBED_BLOCK_TAG = Pattern.compile("<(iframe|object|embed|video|audio|noscript)\\b[^>]*>[\\s\\S]*?</\\1>", Pattern.CASE_INSENSITIVE);
    private static final Pattern EMBED_SELF_TAG = Pattern.compile("<(iframe|object|embed|video|audio|source)\\b[^>]*>", Pattern.CASE_INSENSITIVE);
    private static final Pattern STYLE_TAG = Pattern.compile("<style\\b[^>]*>[\\s\\S]*?</style>", Pattern.CASE_INSENSITIVE);
    private static final Pattern META_REFRESH = Pattern.compile("<meta\\b[^>]*http-equiv\\s*=\\s*[\"']?refresh[\"']?[^>]*>", Pattern.CASE_INSENSITIVE);
    private static final Pattern INLINE_EVENT = Pattern.compile("\\s+on[a-z]+\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s>]+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern HEAD_OPEN_TAG = Pattern.compile("<head\\b[^>]*>", Pattern.CASE_INSENSITIVE);
    private static final Pattern HTML_STRIP = Pattern.compile("<[^>]+>");
    private static final Set<String> SKIP_EXTENSIONS = Set.of(
        ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico", ".css", ".js",
        ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".zip", ".rar", ".mp4", ".mp3", ".woff", ".woff2"
    );

    private static final Map<String, String> USE_CASE_TITLES = Map.ofEntries(
        Map.entry("HOM", "Home & Spotlight"),
        Map.entry("NAV", "Global Navigation & Language"),
        Map.entry("NWS", "News, Notices & Admissions"),
        Map.entry("COO", "Cooperation & External Activities"),
        Map.entry("TRN", "Training & Academic Programs"),
        Map.entry("STU", "Student Life & Key Milestones"),
        Map.entry("RSH", "Research & Science Projects"),
        Map.entry("ABT", "About the Department"),
        Map.entry("API", "API, Forms & Interactive Endpoints"),
        Map.entry("PRF", "Performance, Search & Deep Checks")
    );

    private static final Logger log = LoggerFactory.getLogger(TestSuiteService.class);

    private final TestSuiteRepository suites;
    private final TargetPolicy policy;
    private final TargetHttpClient http;
    private final AiClient ai;
    private final ObjectMapper json;
    private final BottleneckProbeService bottleneckProbe;
    private final SimpMessagingTemplate realtime;
    private final ProjectAgentMessageRepository agentMessages;
    private final ProjectKnowledgeItemRepository knowledgeRepo;
    private final ActionLocatorCacheRepository cacheRepo;
    private final HealProposalRepository healRepo;
    private ProjectMediaStorageService mediaStorage;
    private ProjectEnvironmentRepository envRepo;

    @Autowired(required = false)
    public void setMediaStorage(ProjectMediaStorageService mediaStorage) {
        this.mediaStorage = mediaStorage;
    }

    @Autowired(required = false)
    public void setEnvironmentRepository(ProjectEnvironmentRepository envRepo) {
        this.envRepo = envRepo;
    }
    private final ExecutorService autonomousExecutor = new ThreadPoolExecutor(
        2, 4, 60L, TimeUnit.SECONDS, new LinkedBlockingQueue<>(16));
    private final Map<UUID, CompletableFuture<Void>> activeAutonomousRuns = new ConcurrentHashMap<>();

    public TestSuiteService(TestSuiteRepository suites, TargetPolicy policy, TargetHttpClient http,
                            AiClient ai, ObjectMapper json, BottleneckProbeService bottleneckProbe,
                            SimpMessagingTemplate realtime) {
        this(suites, policy, http, ai, json, bottleneckProbe, realtime, null, null, null, null);
    }

    public TestSuiteService(TestSuiteRepository suites, TargetPolicy policy, TargetHttpClient http,
                            AiClient ai, ObjectMapper json, BottleneckProbeService bottleneckProbe,
                            SimpMessagingTemplate realtime, ProjectAgentMessageRepository agentMessages) {
        this(suites, policy, http, ai, json, bottleneckProbe, realtime, agentMessages, null, null, null);
    }

    @Autowired
    public TestSuiteService(TestSuiteRepository suites, TargetPolicy policy, TargetHttpClient http,
                            AiClient ai, ObjectMapper json, BottleneckProbeService bottleneckProbe,
                            SimpMessagingTemplate realtime, ProjectAgentMessageRepository agentMessages,
                            ProjectKnowledgeItemRepository knowledgeRepo,
                            ActionLocatorCacheRepository cacheRepo,
                            HealProposalRepository healRepo) {
        this.suites = suites;
        this.policy = policy;
        this.http = http;
        this.ai = ai;
        this.json = json;
        this.bottleneckProbe = bottleneckProbe;
        this.realtime = realtime;
        this.agentMessages = agentMessages;
        this.knowledgeRepo = knowledgeRepo;
        this.cacheRepo = cacheRepo;
        this.healRepo = healRepo;
    }

    @PreDestroy
    public void shutdownAutonomousExecutor() {
        activeAutonomousRuns.values().forEach(signal -> signal.complete(null));
        autonomousExecutor.shutdownNow();
    }

    public List<TestSuiteSummary> list(UUID owner) {
        return suites.findByUserIdOrderByUpdatedAtDesc(owner).stream().map(this::summary).toList();
    }

    public TestSuiteView get(UUID owner, UUID suiteId) {
        return view(owned(owner, suiteId));
    }

    /** Khởi chạy phiên Tự kiểm thử Trình duyệt Thật (Playwright Chromium Pool) + Đo thông lượng & Điểm nghẽn (tùy chọn). */
    public TestSuiteView startAutonomousSuite(UUID owner, StartAutonomousSuiteRequest req) {
        return startBrowserSuite(owner, req, false);
    }

    public TestSuiteView startFunctionalSuite(UUID owner, StartAutonomousSuiteRequest req) {
        return startBrowserSuite(owner, req, true);
    }

    private TestSuiteView startBrowserSuite(UUID owner, StartAutonomousSuiteRequest req, boolean functional) {
        URI startUri = policy.validateEndpointForProbe(req.targetUrl(), "GET", Map.of(), null, owner, true);
        String host = startUri.getHost().toLowerCase(Locale.ROOT);
        int plannedCount = 0;
        if (req.plannedCases() != null) {
            for (Map<String, Object> grp : req.plannedCases()) {
                Object tcs = grp.get("testCases");
                if (tcs instanceof List<?> list) plannedCount += list.size();
            }
        }
        int defaultMax = plannedCount > 0 ? plannedCount : 24;
        int maxCases = req.maxCases() == null ? Math.min(60, defaultMax) : Math.max(1, Math.min(60, req.maxCases()));
        String promptScope = req.promptScope() == null ? "" : req.promptScope().trim();
        String probeLevel = req.resolvedLoadProbeLevel();

        TestSuite entity = new TestSuite();
        entity.userId = owner;
        entity.projectId = req.projectId();
        entity.name = (req.name() != null && !req.name().isBlank()) ? req.name().trim() : host;
        entity.targetUrl = startUri.toString();
        entity.promptScope = promptScope;
        entity.runStatus = "RUNNING_BROWSER";
        entity.loadProbeEnabled = req.enableLoadProbe();
        entity.loadProbeLevel = probeLevel;
        entity.isGateRun = req.gateRun();
        entity.planVersionId = req.planVersionId();
        entity.requirementsSnapshotJson = req.requirementsSnapshotJson();
        entity.planYaml = "# Đang khởi tạo kế hoạch từ Browser Agent...\nuseCases: []\n";
        entity.casesJson = "[]";
        entity.findingsJson = "[]";
        entity.updatedAt = Instant.now();
        TestSuite saved = suites.save(entity);

        Runnable launch = () -> {
            var cancelled = new CompletableFuture<Void>();
            synchronized (activeAutonomousRuns) {
                activeAutonomousRuns.put(saved.id, cancelled);
            }
            autonomousExecutor.submit(() -> executeBrowserLifecycle(
                owner, saved.id, req.projectId(), startUri.toString(), promptScope, maxCases,
                req.enableLoadProbe(), probeLevel, req.gateRun(), req.plannedCases(),
                req.authProfiles(), req.normalizedSpec(), req.resolvedEnvironmentType(), req.allowMutations(),
                cancelled, functional
            ));
        };
        if (functional && TransactionSynchronizationManager.isActualTransactionActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    try {
                        launch.run();
                    } catch (RejectedExecutionException ex) {
                        activeAutonomousRuns.remove(saved.id);
                        suites.markFunctionalStartFailed(saved.id, Instant.now());
                        log.warn("Could not enqueue committed functional suite {}", saved.id, ex);
                    }
                }
            });
        } else {
            launch.run();
        }
        return view(saved);
    }

    public TestSuiteView stopAutonomousSuite(UUID owner, UUID suiteId) {
        CompletableFuture<Void> cancelled;
        synchronized (activeAutonomousRuns) {
            cancelled = activeAutonomousRuns.get(suiteId);
            if (cancelled == null) return markStopped(owned(owner, suiteId));
        }
        synchronized (cancelled) {
            TestSuite entity = owned(owner, suiteId);
            cancelled.complete(null);
            return markStopped(entity);
        }
    }

    private TestSuiteView markStopped(TestSuite entity) {
        if (entity.runStatus != null && (entity.runStatus.startsWith("RUNNING") || "GENERATING_REPORT".equals(entity.runStatus))) {
            entity.runStatus = "STOPPED";
            entity.updatedAt = Instant.now();
            entity = suites.save(entity);
            publishSuiteEvent(entity.userId, entity.id, new SuiteLiveEventDto(
                entity.id, "RUN_STOPPED", "STOPPED", null, "Phiên kiểm thử đã dừng.",
                entity.targetUrl, null, null, null, null, null, view(entity)
            ));
        }
        return view(entity);
    }

    private void executeBrowserLifecycle(
        UUID owner, UUID suiteId, UUID projectId, String targetUrl, String promptScope,
        int maxCases, boolean enableLoadProbe, String probeLevel, boolean isGateRun,
        List<Map<String, Object>> plannedCases, List<AuthRoleInput> authProfiles,
        Map<String, Object> normalizedSpec, String environmentType, boolean allowMutations,
        CompletableFuture<Void> cancelled, boolean functional
    ) {
        List<SuiteUseCaseGroup> currentGroups = new ArrayList<>();
        List<FindingDto> findings = new ArrayList<>();
        List<BottleneckProbeService.ProbeEndpoint> capturedEndpoints = new ArrayList<>();
        AtomicBoolean receivedRunSummary = new AtomicBoolean(false);
        try {
            if (cancelled.isDone() || !"RUNNING_BROWSER".equals(owned(owner, suiteId).runStatus)) return;
            List<String> allowedHosts = functional
                ? List.of(URI.create(targetUrl).getHost())
                : new ArrayList<>(policy.allowedHosts(owner));
            Map<String, Object> agentBody = new LinkedHashMap<>();
            agentBody.put("targetUrl", targetUrl);
            agentBody.put("promptScope", promptScope);
            agentBody.put("maxCases", maxCases);
            agentBody.put("allowedHosts", allowedHosts);
            agentBody.put("concurrency", 3);
            agentBody.put("gateRun", isGateRun);
            agentBody.put("environmentType", (environmentType == null || environmentType.isBlank()) ? "STAGING" : environmentType);
            agentBody.put("allowMutations", allowMutations);
            if (plannedCases != null && !plannedCases.isEmpty()) {
                agentBody.put("plannedCases", plannedCases);
            }
            if (!functional && authProfiles != null && !authProfiles.isEmpty()) {
                agentBody.put("authProfiles", authProfiles);
            }
            if (!functional && normalizedSpec != null && !normalizedSpec.isEmpty()) {
                agentBody.put("normalizedSpec", normalizedSpec);
            }
            if (projectId != null) {
                if (cacheRepo != null) {
                    List<Map<String, Object>> cachedList = cacheRepo.findByProjectId(projectId).stream()
                        .map(e -> Map.<String, Object>of(
                            "routeKey", e.routeKey,
                            "roleName", e.roleName,
                            "intentHash", e.intentHash,
                            "intentText", e.intentText == null ? "" : e.intentText,
                            "descriptor", decodeMapSafe(e.descriptorJson),
                            "hitCount", e.hitCount,
                            "missCount", e.missCount
                        )).toList();
                    if (!cachedList.isEmpty()) agentBody.put("cachedLocators", cachedList);
                }
                if (knowledgeRepo != null) {
                    List<Map<String, Object>> activeMem = knowledgeRepo.findByProjectIdAndStatusOrderByTrustScoreDesc(projectId, "ACTIVE").stream()
                        .map(this::knowledgeToAgentMap).toList();
                    if (!activeMem.isEmpty()) agentBody.put("knowledgeItems", activeMem);
                }
                List<TestSuite> prevRuns = suites.findByProjectIdAndUserIdOrderByUpdatedAtDesc(projectId, owner);
                prevRuns.stream()
                    .filter(r -> !Objects.equals(r.id, suiteId) && !r.isGateRun && "COMPLETED".equals(r.runStatus))
                    .findFirst()
                    .ifPresent(prev -> agentBody.put("previousRunUseCases", decodeGroups(prev.casesJson)));
            }

            String streamPath = functional ? "/browser-agent/run-functional-stream" : "/browser-agent/run-stream";
            Consumer<JsonNode> onEvent = event -> {
                String type = event.path("type").asText("");
                switch (type) {
                    case "PLAN_CREATED" -> {
                        List<SuiteUseCaseGroup> planned = json.convertValue(
                            event.path("useCases"), new TypeReference<List<SuiteUseCaseGroup>>() {});
                        SuiteScopeSummaryDto ss = json.convertValue(
                            event.path("scopeSummary"), SuiteScopeSummaryDto.class);
                        currentGroups.clear();
                        currentGroups.addAll(planned);
                        TestSuite s = owned(owner, suiteId);
                        s.casesJson = encodeGroups(currentGroups);
                        s.planYaml = toPlanYaml(currentGroups);
                        s.scopeSummaryJson = writeJsonSafe(ss);
                        recount(s, currentGroups);
                        s.updatedAt = Instant.now();
                        suites.save(s);
                        String rootShot = event.path("rootScreenshot").asText(null);
                        publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                            suiteId, "PLAN_CREATED", "RUNNING_BROWSER", null,
                            "Browser Agent đã lập kế hoạch kiểm thử", targetUrl, rootShot,
                            null, null, null, null, view(s)
                        ));
                    }
                    case "CASE_STARTED" -> {
                        String cid = event.path("caseId").asText("");
                        updateCaseStatusInList(currentGroups, cid, "RUNNING");
                        publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                            suiteId, "CASE_STARTED", "RUNNING_BROWSER", cid,
                            event.path("name").asText(""), null, null,
                            null, null, null, null, null
                        ));
                    }
                    case "STEP_EXECUTED" -> {
                        String cid = event.path("caseId").asText("");
                        Map<String, Object> stepMap = json.convertValue(event.path("step"), new TypeReference<>() {});
                        String rawShot = event.path("screenshot").asText(null);
                        if (projectId != null && mediaStorage != null && rawShot != null && rawShot.startsWith("data:image/")) {
                            int sNum = stepMap.get("stepNumber") instanceof Number n ? n.intValue() : 1;
                            String safeCid = cid.replaceAll("[^A-Za-z0-9_-]", "_");
                            String mediaUrl = mediaStorage.persistDataUrlIfPresent(
                                projectId, "runs/" + suiteId + "/" + safeCid + "/step-" + sNum + ".jpg", rawShot
                            );
                            if (mediaUrl != null && !mediaUrl.isBlank()) {
                                rawShot = mediaUrl;
                                stepMap.put("screenshot", mediaUrl);
                            }
                        }
                        Map<String, Object> boxMap = event.hasNonNull("highlightBox")
                            ? json.convertValue(event.path("highlightBox"), new TypeReference<>() {})
                            : null;
                        publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                            suiteId, "STEP_EXECUTED", "RUNNING_BROWSER", cid,
                            String.valueOf(stepMap.getOrDefault("action", "")),
                            event.path("currentUrl").asText(null),
                            rawShot,
                            boxMap, stepMap, null, null, null
                        ));
                    }
                    case "FINDING_DETECTED" -> {
                        FindingDto finding = json.convertValue(event.path("finding"), FindingDto.class);
                        findings.add(finding);
                        publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                            suiteId, "FINDING_DETECTED", "RUNNING_BROWSER", finding.caseId(),
                            finding.title(), null, null, null, null, finding, null, null
                        ));
                    }
                    case "CASE_FINISHED" -> {
                        SuiteTestCase done = persistCaseFrames(projectId, suiteId,
                            json.convertValue(event.path("testCase"), SuiteTestCase.class));
                        replaceCaseInList(currentGroups, done);
                        TestSuite s = owned(owner, suiteId);
                        s.casesJson = encodeGroups(currentGroups);
                        s.planYaml = toPlanYaml(currentGroups);
                        s.findingsJson = writeJsonSafe(findings);
                        recount(s, currentGroups);
                        recountFindings(s, findings);
                        s.lastRunAt = Instant.now();
                        s.updatedAt = s.lastRunAt;
                        suites.save(s);
                        publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                            suiteId, "CASE_FINISHED", "RUNNING_BROWSER", done.id(),
                            done.name(), done.targetUrl(), null, null, null, null, null, view(s)
                        ));
                    }
                    case "RUN_SUMMARY" -> {
                        List<SuiteUseCaseGroup> finalGroups = json.convertValue(
                            event.path("useCases"), new TypeReference<List<SuiteUseCaseGroup>>() {});
                        finalGroups = finalGroups.stream()
                            .map(g -> new SuiteUseCaseGroup(g.useCase(), g.slug(),
                                g.testCases().stream().map(tc -> persistCaseFrames(projectId, suiteId, tc)).toList()))
                            .toList();
                        List<FindingDto> finalFindings = json.convertValue(
                            event.path("findings"), new TypeReference<List<FindingDto>>() {});
                        SuiteScopeSummaryDto finalScope = json.convertValue(
                            event.path("scopeSummary"), SuiteScopeSummaryDto.class);
                        currentGroups.clear();
                        currentGroups.addAll(finalGroups);
                        findings.clear();
                        findings.addAll(finalFindings);
                        for (JsonNode ep : event.path("capturedEndpoints")) {
                            capturedEndpoints.add(new BottleneckProbeService.ProbeEndpoint(
                                ep.path("method").asText("GET"),
                                ep.path("url").asText(targetUrl),
                                ep.path("baselineLatencyMs").asDouble(40.0)
                            ));
                        }
                        TestSuite s = owned(owner, suiteId);
                        s.casesJson = encodeGroups(currentGroups);
                        s.planYaml = toPlanYaml(currentGroups);
                        s.findingsJson = writeJsonSafe(findings);
                        s.scopeSummaryJson = writeJsonSafe(finalScope);
                        if (event.hasNonNull("telemetry")) {
                            s.telemetryJson = writeJsonSafe(event.path("telemetry"));
                        }
                        if (event.hasNonNull("regressionDiff")) {
                            s.regressionDiffJson = writeJsonSafe(event.path("regressionDiff"));
                        }
                        s.runStatus = "GENERATING_REPORT";
                        recount(s, currentGroups);
                        recountFindings(s, findings);
                        s.lastRunAt = Instant.now();
                        s.updatedAt = s.lastRunAt;
                        suites.save(s);
                        receivedRunSummary.set(true);
                        if (!isGateRun && projectId != null) {
                            persistRunArtifacts(projectId, suiteId, event);
                            if (envRepo != null) {
                                int blockedCnt = s.blockedCases;
                                envRepo.findFirstByProjectIdAndIsDefaultTrue(projectId).ifPresent(env -> {
                                    env.lastBlockedSigninCount = blockedCnt;
                                    env.updatedAt = Instant.now();
                                    envRepo.save(env);
                                });
                            }
                        }
                        publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                            suiteId, "RUN_SUMMARY", "GENERATING_REPORT", null,
                            "Trình duyệt đã chạy xong — Đang tổng hợp báo cáo AI...", targetUrl,
                            null, null, null, null, null, view(s)
                        ));
                    }
                    case "AI_REPORT_READY" -> {
                        Map<String, Object> aiReport = json.convertValue(
                            event.path("aiReport"), new TypeReference<Map<String, Object>>() {});
                        TestSuite s = owned(owner, suiteId);
                        s.aiReportJson = writeJsonSafe(aiReport);
                        s.updatedAt = Instant.now();
                        suites.save(s);
                        publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                            suiteId, "AI_REPORT_READY", "GENERATING_REPORT", null,
                            "AI đã tổng hợp xong báo cáo nguyên nhân gốc", targetUrl,
                            null, null, null, null, null, view(s)
                        ));
                    }
                    case "RUN_ERROR" -> {
                        throw ApiException.invalid(event.path("error").asText("Browser Agent gặp lỗi khi truy cập URL"));
                    }
                    default -> {
                        // ignore unknown event
                    }
                }
            };
            ai.streamNdjson(streamPath, agentBody, event -> {
                synchronized (cancelled) {
                    if (!cancelled.isDone()) onEvent.accept(event);
                }
            }, cancelled);

            if (cancelled.isDone()) return;
            if (!receivedRunSummary.get()) {
                throw new IllegalStateException("Luồng Browser Agent kết thúc trước khi nhận RUN_SUMMARY.");
            }
            if (enableLoadProbe && (!functional || !capturedEndpoints.isEmpty())) {
                if (capturedEndpoints.isEmpty()) {
                    capturedEndpoints.add(new BottleneckProbeService.ProbeEndpoint("GET", targetUrl, 40.0));
                }
                synchronized (cancelled) {
                    if (cancelled.isDone()) return;
                    TestSuite sProbe = owned(owner, suiteId);
                    sProbe.runStatus = "RUNNING_LOAD_PROBE";
                    sProbe.updatedAt = Instant.now();
                    suites.save(sProbe);
                    publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                        suiteId, "BOTTLENECK_STARTED", "RUNNING_LOAD_PROBE", null,
                        "Đang chạy đo thông lượng & định vị điểm nghẽn trên " + capturedEndpoints.size() + " endpoint...",
                        targetUrl, null, null, null, null, null, view(sProbe)
                    ));
                }

                BottleneckReportDto report = bottleneckProbe.runProbe(
                    owner, capturedEndpoints, probeLevel, cancelled::isDone,
                    sample -> publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                        suiteId, "BOTTLENECK_STAGE", "RUNNING_LOAD_PROBE", null,
                        "Bậc " + sample.stageIndex() + " · " + sample.targetRps() + " req/s",
                        targetUrl, null, null, null, null, sample, null
                    ))
                );

                if (cancelled.isDone()) return;
                String updatedReportJson = null;
                if (ai.configured()) {
                    try {
                        Map<String, Object> sumReq = new LinkedHashMap<>();
                        sumReq.put("targetUrl", targetUrl);
                        sumReq.put("useCases", currentGroups);
                        sumReq.put("findings", findings);
                        sumReq.put("bottleneckReport", report);
                        if (normalizedSpec != null && !normalizedSpec.isEmpty()) {
                            sumReq.put("normalizedSpec", normalizedSpec);
                        }
                        JsonNode updatedReport = ai.call("/agent/runs/summarize-report", sumReq);
                        updatedReportJson = writeJsonSafe(updatedReport);
                    } catch (Exception ex) {
                        log.warn("Could not refresh AI report with bottleneck data: {}", ex.getMessage());
                    }
                }
                synchronized (cancelled) {
                    if (cancelled.isDone()) return;
                    TestSuite sDone = owned(owner, suiteId);
                    sDone.bottleneckJson = writeJsonSafe(report);
                    if (updatedReportJson != null) sDone.aiReportJson = updatedReportJson;
                    sDone.updatedAt = Instant.now();
                    suites.save(sDone);
                }
            }

            synchronized (cancelled) {
                if (cancelled.isDone()) return;
                TestSuite finalEntity = owned(owner, suiteId);
                finalEntity.runStatus = "COMPLETED";
                finalEntity.lastRunAt = Instant.now();
                finalEntity.updatedAt = finalEntity.lastRunAt;
                finalEntity = suites.save(finalEntity);
                appendProjectRunTriageMessage(finalEntity, currentGroups);
                publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                    suiteId, "RUN_COMPLETED", "COMPLETED", null,
                    "Hoàn tất phiên kiểm thử tự hành", targetUrl,
                    null, null, null, null, null, view(finalEntity)
                ));
            }
        } catch (Exception ex) {
            synchronized (cancelled) {
                if (cancelled.isDone()) return;
                try {
                    TestSuite failed = owned(owner, suiteId);
                    failed.runStatus = "FAILED";
                    failed.updatedAt = Instant.now();
                    failed = suites.save(failed);
                    publishSuiteEvent(owner, suiteId, new SuiteLiveEventDto(
                        suiteId, "RUN_FAILED", "FAILED", null,
                        ex.getMessage() == null ? "Phiên kiểm thử gặp lỗi" : ex.getMessage(),
                        targetUrl, null, null, null, null, null, view(failed)
                    ));
                } catch (Exception ignored) {
                    // ignore if deleted
                }
            }
        } finally {
            try {
                if (cancelled.isDone()) {
                    synchronized (cancelled) {
                        suites.findByIdAndUserId(suiteId, owner).ifPresent(this::markStopped);
                    }
                }
            } catch (RuntimeException ex) {
                log.warn("Could not persist stop for browser suite {}", suiteId, ex);
            } finally {
                activeAutonomousRuns.remove(suiteId, cancelled);
            }
        }
    }

    private void publishSuiteEvent(UUID owner, UUID suiteId, SuiteLiveEventDto event) {
        try {
            realtime.convertAndSendToUser(owner.toString(), "/queue/suites/" + suiteId, event);
        } catch (Exception ignored) {
            // ignore WebSocket dispatch failure when no subscriber
        }
    }

    private void updateCaseStatusInList(List<SuiteUseCaseGroup> groups, String caseId, String newStatus) {
        for (int gi = 0; gi < groups.size(); gi++) {
            SuiteUseCaseGroup g = groups.get(gi);
            List<SuiteTestCase> next = new ArrayList<>();
            boolean changed = false;
            for (SuiteTestCase tc : g.testCases()) {
                if (Objects.equals(tc.id(), caseId)) {
                    changed = true;
                    next.add(new SuiteTestCase(
                        tc.id(), tc.priority(), tc.name(), tc.description(), tc.targetUrl(), tc.httpMethod(), tc.steps(),
                        newStatus, tc.lastRunAt(), tc.latencyMs(), tc.failureSummary(), tc.runLog(), tc.preview(),
                        tc.playwrightCode(), tc.diagnosis(), tc.visitedPages(), tc.parentPath(), tc.depth(), tc.actionLabel()
                    ));
                } else {
                    next.add(tc);
                }
            }
            if (changed) {
                groups.set(gi, new SuiteUseCaseGroup(g.useCase(), g.slug(), next));
                return;
            }
        }
    }

    private void replaceCaseInList(List<SuiteUseCaseGroup> groups, SuiteTestCase done) {
        for (int gi = 0; gi < groups.size(); gi++) {
            SuiteUseCaseGroup g = groups.get(gi);
            List<SuiteTestCase> next = new ArrayList<>();
            boolean changed = false;
            for (SuiteTestCase tc : g.testCases()) {
                if (Objects.equals(tc.id(), done.id())) {
                    changed = true;
                    next.add(done);
                } else {
                    next.add(tc);
                }
            }
            if (changed) {
                groups.set(gi, new SuiteUseCaseGroup(g.useCase(), g.slug(), next));
                return;
            }
        }
    }

    private void recountFindings(TestSuite entity, List<FindingDto> findings) {
        int crit = 0, high = 0;
        for (FindingDto f : findings) {
            if ("CRITICAL".equalsIgnoreCase(f.severity())) crit++;
            else if ("HIGH".equalsIgnoreCase(f.severity())) high++;
        }
        entity.criticalFindings = crit;
        entity.highFindings = high;
    }

    @Transactional
    public void delete(UUID owner, UUID suiteId) {
        suites.delete(owned(owner, suiteId));
    }

    /** Deep BFS Crawl 3 tầng (tối đa 100 Test Cases) và sinh YAML + Mini-Web Preview snapshots. */
    @Transactional
    public TestSuiteView createAndGenerate(UUID owner, CreateSuiteRequest req) {
        int maxCases = req.maxCases() == null
            ? DEFAULT_MAX_CASES
            : Math.max(10, Math.min(HARD_MAX_CASES, req.maxCases()));

        URI startUri = policy.validateEndpointForProbe(req.targetUrl(), "GET", Map.of(), null, owner, true);
        FetchResult rootFetch = fetchFollowSameDomain(owner, startUri.toString(), "GET", CRAWL_TIMEOUT_MS, true);
        URI effectiveUri = URI.create(rootFetch.finalUrl());
        String host = effectiveUri.getHost().toLowerCase(Locale.ROOT);
        String origin = buildOrigin(effectiveUri);
        String rootPath = normalizedPath(effectiveUri);

        Map<String, RouteCandidate> discovered = new LinkedHashMap<>();
        Map<String, CrawlSnapshot> snapshotsByPath = new ConcurrentHashMap<>();

        String rootTitle = cleanText(extractTitle(rootFetch.body()));
        if (rootTitle.isBlank()) rootTitle = "Trang chủ " + host;
        List<String> rootTouched = extractTouchedElements(rootFetch.body());
        if (rootFetch.reachable() && isHtml(rootFetch.contentType()) && rootFetch.body() != null) {
            snapshotsByPath.put(rootPath, toCrawlSnapshot(rootFetch, effectiveUri, rootTitle, rootTouched));
        }

        discovered.put("GET:" + normalizeUrlKey(rootFetch.finalUrl()), new RouteCandidate(
            rootFetch.finalUrl(), "GET", "Trang chủ · " + rootTitle, "HOM", "High",
            List.of(rootPath), null, 0, "Direct navigate to " + rootPath
        ));

        // Kiểm tra OpenAPI/Swagger nếu có
        for (String specPath : List.of("/openapi.json", "/v3/api-docs", "/swagger.json")) {
            try {
                FetchResult spec = fetchFollowSameDomain(owner, origin + specPath, "GET", 1500, false);
                if (spec.reachable() && spec.status() >= 200 && spec.status() < 300 && spec.body() != null) {
                    if (collectOpenApiRoutes(spec.body(), origin, rootPath, discovered, maxCases)) break;
                }
            } catch (Exception ignored) {
                // Bỏ qua nếu không có spec
            }
        }

        // Wave 0 -> tìm các nhánh Level 1 từ trang chủ
        List<RouteCandidate> level1Queue = new ArrayList<>();
        if (rootFetch.body() != null && isHtml(rootFetch.contentType())) {
            level1Queue.addAll(collectHtmlRoutes(
                rootFetch.body(), effectiveUri, host, rootPath, List.of(rootPath), 1, discovered, maxCases
            ));
        }

        // Wave 1 (song song) -> crawl sâu các trang Level 1 để lấy HTML snapshot & tìm nhánh Level 2
        List<RouteCandidate> level2Queue = new ArrayList<>();
        if (!level1Queue.isEmpty() && discovered.size() < maxCases) {
            List<RouteCandidate> wave1Targets = pickDiverseCandidates(level1Queue, MAX_LEVEL1_CRAWL);
            List<CrawledPage> wave1Pages = crawlInParallel(owner, wave1Targets, 6);
            for (CrawledPage page : wave1Pages) {
                if (page.snapshot() != null) snapshotsByPath.putIfAbsent(page.path(), page.snapshot());
                if (page.fetch().reachable() && isHtml(page.fetch().contentType()) && page.fetch().body() != null && discovered.size() < maxCases) {
                    List<RouteCandidate> children = collectHtmlRoutes(
                        page.fetch().body(), page.uri(), host, page.path(), page.candidate().visitedPages(),
                        2, discovered, maxCases
                    );
                    level2Queue.addAll(limitPerParent(children, 6));
                }
            }
        }

        // Wave 2 (song song) -> crawl các trang Level 2 để lấy snapshot & tìm nhánh Level 3
        if (!level2Queue.isEmpty() && discovered.size() < maxCases) {
            List<RouteCandidate> wave2Targets = pickBalancedAcrossParents(level2Queue, MAX_LEVEL2_CRAWL);
            List<CrawledPage> wave2Pages = crawlInParallel(owner, wave2Targets, 8);
            for (CrawledPage page : wave2Pages) {
                if (page.snapshot() != null) snapshotsByPath.putIfAbsent(page.path(), page.snapshot());
                if (page.fetch().reachable() && isHtml(page.fetch().contentType()) && page.fetch().body() != null && discovered.size() < maxCases) {
                    collectHtmlRoutes(
                        page.fetch().body(), page.uri(), host, page.path(), page.candidate().visitedPages(),
                        3, discovered, maxCases
                    );
                }
            }
        }

        // Bổ sung các kịch bản kiểm thử sâu (Multi-step Journey, Query/Filter, SLA) khi chọn quy mô lớn (50/100/200)
        if (discovered.size() < maxCases && req.maxCases() != null && req.maxCases() >= 50) {
            expandDeepScenarios(discovered, maxCases);
        }

        List<SuiteUseCaseGroup> groups = synthesizeUseCases(host, effectiveUri.toString(), rootPath, discovered.values(), snapshotsByPath);
        String yamlText = toPlanYaml(groups);

        TestSuite entity = new TestSuite();
        entity.userId = owner;
        entity.name = (req.name() != null && !req.name().isBlank()) ? req.name().trim() : host;
        entity.targetUrl = rootFetch.finalUrl();
        entity.planYaml = yamlText;
        entity.casesJson = encodeGroups(groups);
        recount(entity, groups);
        entity.updatedAt = Instant.now();
        return view(suites.save(entity));
    }

    /** Cập nhật kế hoạch kiểm thử từ Form View hoặc YAML View (đồng bộ 2 chiều). */
    @Transactional
    public TestSuiteView updatePlan(UUID owner, UUID suiteId, UpdateSuitePlanRequest req) {
        TestSuite entity = owned(owner, suiteId);
        List<SuiteUseCaseGroup> existing = decodeGroups(entity.casesJson);
        Map<String, SuiteTestCase> prevById = indexById(existing);

        List<SuiteUseCaseGroup> updated;
        if (req.planYaml() != null && !req.planYaml().isBlank()) {
            updated = fromPlanYaml(req.planYaml(), entity.targetUrl, prevById);
        } else if (req.useCases() != null) {
            updated = normalizeFormGroups(req.useCases(), entity.targetUrl, prevById);
        } else {
            throw ApiException.invalid("Cần cung cấp nội dung planYaml hoặc danh sách useCases");
        }

        for (SuiteUseCaseGroup g : updated) {
            for (SuiteTestCase tc : g.testCases()) {
                policy.validateEndpointForProbe(tc.targetUrl(), tc.httpMethod(), Map.of(), null, owner, true);
            }
        }

        entity.casesJson = encodeGroups(updated);
        entity.planYaml = toPlanYaml(updated);
        recount(entity, updated);
        entity.updatedAt = Instant.now();
        return view(suites.save(entity));
    }

    /** Chạy song song toàn bộ Suite hoặc các Test Case được chọn (8 workers). */
    @Transactional
    public TestSuiteView runSuite(UUID owner, UUID suiteId, SuiteRunRequest req) {
        TestSuite entity = owned(owner, suiteId);
        List<SuiteUseCaseGroup> groups = decodeGroups(entity.casesJson);
        Set<String> selected = (req != null && req.caseIds() != null && !req.caseIds().isEmpty())
            ? new HashSet<>(req.caseIds())
            : null;

        List<SuiteTestCase> targets = new ArrayList<>();
        Set<String> capturedSnapshotPaths = ConcurrentHashMap.newKeySet();
        for (SuiteUseCaseGroup g : groups) {
            for (SuiteTestCase tc : g.testCases()) {
                if (selected == null || selected.contains(tc.id())) {
                    targets.add(tc);
                } else if (tc.preview() != null && tc.preview().htmlSnapshot() != null && !tc.preview().htmlSnapshot().isBlank()) {
                    try {
                        URI u = URI.create(tc.preview().finalUrl() != null && !tc.preview().finalUrl().isBlank() ? tc.preview().finalUrl() : tc.targetUrl());
                        capturedSnapshotPaths.add(baseSnapshotKey(u));
                    } catch (Exception ignored) {
                        // Bỏ qua URL không hợp lệ
                    }
                }
            }
        }
        if (targets.isEmpty()) throw ApiException.invalid("Không có Test Case nào được chọn để chạy");

        ExecutorService pool = Executors.newFixedThreadPool(Math.min(8, targets.size()));
        Map<String, Future<SuiteTestCase>> futures = new LinkedHashMap<>();
        int timeoutSeconds = Math.max(15, Math.min(65, targets.size()));
        try {
            for (SuiteTestCase tc : targets) {
                futures.put(tc.id(), pool.submit(() -> executeCase(owner, tc, capturedSnapshotPaths)));
            }
            Map<String, SuiteTestCase> completed = new LinkedHashMap<>();
            int aiExplainedFailures = 0;
            for (var entry : futures.entrySet()) {
                SuiteTestCase done = entry.getValue().get(timeoutSeconds, TimeUnit.SECONDS);
                if ("FAILED".equals(done.status()) && ai.configured() && aiExplainedFailures < 3) {
                    done = enrichCaseWithAi(done);
                    aiExplainedFailures++;
                }
                completed.put(entry.getKey(), done);
            }
            List<SuiteUseCaseGroup> updated = groups.stream()
                .map(g -> new SuiteUseCaseGroup(
                    g.useCase(),
                    g.slug(),
                    g.testCases().stream().map(tc -> completed.getOrDefault(tc.id(), tc)).toList()
                ))
                .toList();
            entity.casesJson = encodeGroups(updated);
            entity.planYaml = toPlanYaml(updated);
            entity.lastRunAt = Instant.now();
            entity.updatedAt = entity.lastRunAt;
            recount(entity, updated);
            return view(suites.save(entity));
        } catch (Exception e) {
            throw ApiException.invalid("Lỗi thực thi Test Suite: " + e.getMessage());
        } finally {
            pool.shutdownNow();
        }
    }

    /** Tóm tắt & giải thích chuyên sâu bằng AI cho Preview, Error, Cause, Fix của 1 Test Case. */
    @Transactional
    public TestSuiteView explainCase(UUID owner, UUID suiteId, String caseId) {
        TestSuite entity = owned(owner, suiteId);
        List<SuiteUseCaseGroup> groups = decodeGroups(entity.casesJson);
        List<FindingDto> suiteFindings = decodeFindings(entity.findingsJson);
        boolean found = false;
        List<SuiteUseCaseGroup> updated = new ArrayList<>();
        for (SuiteUseCaseGroup g : groups) {
            List<SuiteTestCase> cases = new ArrayList<>();
            for (SuiteTestCase tc : g.testCases()) {
                if (Objects.equals(tc.id(), caseId)) {
                    found = true;
                    List<FindingDto> caseFindings = suiteFindings.stream()
                        .filter(f -> Objects.equals(f.caseId(), caseId))
                        .toList();
                    cases.add(enrichCaseWithAi(tc, caseFindings));
                } else {
                    cases.add(tc);
                }
            }
            updated.add(new SuiteUseCaseGroup(g.useCase(), g.slug(), cases));
        }
        if (!found) throw ApiException.missing();
        entity.casesJson = encodeGroups(updated);
        entity.updatedAt = Instant.now();
        return view(suites.save(entity));
    }

    private SuiteTestCase enrichCaseWithAi(SuiteTestCase tc) {
        return enrichCaseWithAi(tc, List.of());
    }

    private SuiteTestCase enrichCaseWithAi(SuiteTestCase tc, List<FindingDto> caseFindings) {
        SuitePreview p = tc.preview();
        int httpStatus = p != null ? p.httpStatus() : ("PASSED".equals(tc.status()) ? 200 : 0);
        long latencyMs = tc.latencyMs() != null ? tc.latencyMs() : (p != null ? p.latencyMs() : 0L);
        SuiteDiagnosis baseDiag = tc.diagnosis() != null
            ? tc.diagnosis()
            : buildDiagnosis(tc, httpStatus, latencyMs, tc.failureSummary() != null ? tc.failureSummary() : "Kiểm thử hoàn tất", p, "PASSED".equals(tc.status()));

        SuiteDiagnosis finalDiag = new SuiteDiagnosis(
            baseDiag.previewSummary(),
            baseDiag.error(),
            baseDiag.cause(),
            baseDiag.fix(),
            baseDiag.fixPrompt(),
            true
        );

        if (ai.configured()) {
            try {
                Map<String, Object> payload = new LinkedHashMap<>();
                payload.put("caseId", tc.id());
                payload.put("name", tc.name());
                payload.put("targetUrl", tc.targetUrl());
                payload.put("httpMethod", tc.httpMethod());
                payload.put("status", tc.status() != null ? tc.status() : "PLANNED");
                payload.put("httpStatus", httpStatus);
                payload.put("latencyMs", latencyMs);
                payload.put("pageTitle", p != null && p.pageTitle() != null ? p.pageTitle() : "");
                payload.put("headings", p != null && p.headings() != null ? p.headings() : List.of());
                payload.put("excerpt", p != null && p.excerpt() != null ? p.excerpt() : "");
                payload.put("failureSummary", tc.failureSummary() != null ? tc.failureSummary() : "");
                payload.put("visitedPages", tc.visitedPages() != null ? tc.visitedPages() : List.of());
                payload.put("findings", caseFindings == null ? List.of() : caseFindings);
                payload.put("stepLogs", tc.runLog() == null ? List.of() : tc.runLog());

                JsonNode aiNode = ai.call("/explain-suite-case", payload);
                String previewSummary = aiNode.path("previewSummary").asText(baseDiag.previewSummary());
                String errorExp = aiNode.path("errorExplanation").asText(baseDiag.error());
                String causeAna = aiNode.path("causeAnalysis").asText(baseDiag.cause());
                String fixSug = aiNode.path("fixSuggestions").asText(baseDiag.fix());
                String fixPrm = aiNode.path("fixPrompt").asText(baseDiag.fixPrompt());
                finalDiag = new SuiteDiagnosis(previewSummary, errorExp, causeAna, fixSug, fixPrm, true);
            } catch (Exception ex) {
                log.warn("explain-suite-case failed for {}: {}", tc.id(), ex.getMessage());
            }
        }

        return new SuiteTestCase(
            tc.id(), tc.priority(), tc.name(), tc.description(), tc.targetUrl(), tc.httpMethod(), tc.steps(),
            tc.status(), tc.lastRunAt(), tc.latencyMs(), tc.failureSummary(),
            tc.runLog(), tc.preview(), tc.playwrightCode(), finalDiag,
            tc.visitedPages(), tc.parentPath(), tc.depth(), tc.actionLabel()
        );
    }

    /** Điều tra chuyên sâu 1 Test Case (Find the Cause, Find a Fix, Ticket Bug Draft) — KHÔNG tự tạo Bug Ticket. */
    @Transactional
    public CaseInvestigationDto investigateCase(UUID owner, UUID suiteId, String caseId, InvestigateCaseRequest input) {
        TestSuite entity = owned(owner, suiteId);
        List<SuiteUseCaseGroup> groups = decodeGroups(entity.casesJson);
        List<FindingDto> suiteFindings = decodeFindings(entity.findingsJson);
        String mode = (input != null && input.mode() != null && !input.mode().isBlank())
            ? input.mode().toUpperCase(Locale.ROOT)
            : "ALL";

        SuiteTestCase target = null;
        for (SuiteUseCaseGroup g : groups) {
            for (SuiteTestCase tc : g.testCases()) {
                if (Objects.equals(tc.id(), caseId)) {
                    target = tc;
                    break;
                }
            }
            if (target != null) break;
        }
        if (target == null) throw ApiException.missing();

        List<FindingDto> caseFindings = suiteFindings.stream()
            .filter(f -> Objects.equals(f.caseId(), caseId))
            .toList();

        SuitePreview p = target.preview();
        int httpStatus = p != null ? p.httpStatus() : ("PASSED".equals(target.status()) ? 200 : 0);
        long latencyMs = target.latencyMs() != null ? target.latencyMs() : (p != null ? p.latencyMs() : 0L);
        String status = target.status() != null ? target.status() : "PLANNED";
        String failSummary = target.failureSummary() != null ? target.failureSummary() : "";
        String expectedOutcome = target.description() != null && !target.description().isBlank()
            ? target.description()
            : "Hoàn thành các bước kiểm thử và vượt qua toàn bộ assertion.";

        List<String> evidenceFrames = new ArrayList<>();
        if (target.runLog() != null) {
            for (SuiteStepLog sl : target.runLog()) {
                if (sl.screenshot() != null && !sl.screenshot().isBlank() && ("FAILED".equalsIgnoreCase(sl.status()) || "BLOCKED".equalsIgnoreCase(sl.status()))) {
                    if (!evidenceFrames.contains(sl.screenshot())) evidenceFrames.add(sl.screenshot());
                }
            }
            for (SuiteStepLog sl : target.runLog()) {
                if (sl.screenshot() != null && !sl.screenshot().isBlank() && !evidenceFrames.contains(sl.screenshot())) {
                    evidenceFrames.add(sl.screenshot());
                }
                if (evidenceFrames.size() >= 6) break;
            }
        }
        if (evidenceFrames.isEmpty() && p != null && p.screenshotDataUrl() != null && !p.screenshotDataUrl().isBlank()) {
            evidenceFrames.add(p.screenshotDataUrl());
        }

        List<String> stepsToReproduce = new ArrayList<>();
        if (target.runLog() != null) {
            for (SuiteStepLog sl : target.runLog()) {
                String line = "Bước " + sl.stepNumber() + ": " + sl.action();
                if ("FAILED".equalsIgnoreCase(sl.status()) || "BLOCKED".equalsIgnoreCase(sl.status())) {
                    line += " -> [" + sl.status() + "]" + (sl.detail() != null && !sl.detail().isBlank() ? " " + sl.detail() : "");
                }
                stepsToReproduce.add(line);
                if (stepsToReproduce.size() >= 20) break;
            }
        }
        if (stepsToReproduce.isEmpty() && target.steps() != null) {
            stepsToReproduce.addAll(target.steps());
        }

        // Deterministic baseline (used when AI Service is unavailable or fails)
        String causeCategory = "PASSED".equalsIgnoreCase(status) ? "PASSED_HEALTHY"
            : httpStatus >= 500 ? "HTTP_5XX"
            : "BLOCKED".equalsIgnoreCase(status) ? "SIGN_IN_BLOCKED"
            : "APP_BUG";
        double confidence = "HTTP_5XX".equals(causeCategory) ? 0.92 : "BLOCKED".equalsIgnoreCase(status) ? 0.85 : 0.72;
        String severity = "HTTP_5XX".equals(causeCategory) ? "CRITICAL"
            : "BLOCKED".equalsIgnoreCase(status) ? "MEDIUM"
            : "PASSED".equalsIgnoreCase(status) ? "LOW"
            : "HIGH";
        SuiteDiagnosis baseDiag = target.diagnosis() != null
            ? target.diagnosis()
            : buildDiagnosis(target, httpStatus, latencyMs, failSummary.isBlank() ? status : failSummary, p, "PASSED".equalsIgnoreCase(status));
        String rootCause = baseDiag.cause() != null && !baseDiag.cause().isBlank()
            ? baseDiag.cause()
            : ("Trạng thái " + status + (failSummary.isBlank() ? "" : ": " + failSummary));
        String proposedFix = baseDiag.fix() != null && !baseDiag.fix().isBlank()
            ? baseDiag.fix()
            : "1) Kiểm tra ảnh frame bước lỗi và log phản hồi.\n2) Tái hiện theo danh sách bước và khắc phục nguyên nhân gốc.\n3) Chạy lại Test Case để xác nhận.";
        String fixPrompt = baseDiag.fixPrompt() != null && !baseDiag.fixPrompt().isBlank()
            ? baseDiag.fixPrompt()
            : ("Điều tra và sửa lỗi cho test case " + target.id() + " (" + target.name() + ") tại " + target.httpMethod() + " " + target.targetUrl() + ". Lỗi ghi nhận: " + failSummary);
        List<String> evidencePoints = new ArrayList<>();
        if (!failSummary.isBlank()) evidencePoints.add("Kết quả thực thi (" + status + "): " + failSummary);
        if (httpStatus > 0) evidencePoints.add("HTTP status: " + httpStatus + " (" + latencyMs + " ms)");
        for (FindingDto f : caseFindings) {
            evidencePoints.add("Finding [" + f.severity() + "] " + f.title());
        }
        String fingerprint = Integer.toHexString((target.id() + "|" + target.targetUrl() + "|" + causeCategory + "|" + failSummary).hashCode());
        Map<String, Object> ticketDraft = new LinkedHashMap<>();
        ticketDraft.put("title", ("[" + target.id() + "] " + ("BLOCKED".equalsIgnoreCase(status) ? "Bị chặn: " : "Lỗi: ") + target.name()).substring(0, Math.min(240, ("[" + target.id() + "] " + ("BLOCKED".equalsIgnoreCase(status) ? "Bị chặn: " : "Lỗi: ") + target.name()).length())));
        ticketDraft.put("severity", severity);
        ticketDraft.put("caseId", target.id());
        ticketDraft.put("caseName", target.name());
        ticketDraft.put("targetUrl", target.targetUrl());
        ticketDraft.put("rootCause", rootCause);
        ticketDraft.put("proposedFix", proposedFix);
        ticketDraft.put("fixPrompt", fixPrompt);
        ticketDraft.put("stepsToReproduce", stepsToReproduce);
        ticketDraft.put("expectedResult", expectedOutcome);
        ticketDraft.put("actualResult", failSummary.isBlank() ? ("Kết thúc với trạng thái " + status) : failSummary);
        ticketDraft.put("evidenceFrames", evidenceFrames);
        ticketDraft.put("fingerprint", fingerprint);
        boolean aiGenerated = false;

        if (ai.configured()) {
            try {
                Map<String, Object> payload = new LinkedHashMap<>();
                payload.put("caseId", target.id());
                payload.put("caseName", target.name() != null ? target.name() : "");
                payload.put("description", target.description() != null ? target.description() : "");
                payload.put("targetUrl", target.targetUrl() != null ? target.targetUrl() : "");
                payload.put("httpMethod", target.httpMethod() != null ? target.httpMethod() : "GET");
                payload.put("status", status);
                payload.put("httpStatus", httpStatus);
                payload.put("latencyMs", latencyMs);
                payload.put("failureSummary", failSummary);
                payload.put("expectedOutcome", expectedOutcome);
                payload.put("pageTitle", p != null && p.pageTitle() != null ? p.pageTitle() : "");
                payload.put("excerpt", p != null && p.excerpt() != null ? p.excerpt() : "");
                payload.put("visitedPages", target.visitedPages() != null ? target.visitedPages() : List.of());
                payload.put("findings", caseFindings);
                payload.put("stepLogs", target.runLog() != null ? target.runLog() : List.of());
                payload.put("mode", mode);

                JsonNode aiNode = ai.call("/agent/cases/investigate", payload);
                causeCategory = aiNode.path("causeCategory").asText(causeCategory);
                confidence = aiNode.path("confidence").asDouble(confidence);
                rootCause = aiNode.path("rootCause").asText(rootCause);
                proposedFix = aiNode.path("proposedFix").asText(proposedFix);
                fixPrompt = aiNode.path("fixPrompt").asText(fixPrompt);
                aiGenerated = aiNode.path("aiGenerated").asBoolean(false);
                if (aiNode.path("evidencePoints").isArray()) {
                    evidencePoints.clear();
                    for (JsonNode ev : aiNode.path("evidencePoints")) evidencePoints.add(ev.asText());
                }
                if (aiNode.path("ticketDraft").isObject()) {
                    ticketDraft = json.convertValue(aiNode.path("ticketDraft"), new TypeReference<>() {});
                }
            } catch (Exception ex) {
                log.warn("agent/cases/investigate failed for {}, using fallback: {}", caseId, ex.getMessage());
            }
        }

        // Persist merged diagnosis onto the SuiteTestCase (never auto-creates a Bug Ticket)
        String mergedCause = "FIX".equals(mode) && target.diagnosis() != null && target.diagnosis().cause() != null && !target.diagnosis().cause().isBlank()
            ? target.diagnosis().cause() : rootCause;
        String mergedFix = "CAUSE".equals(mode) && target.diagnosis() != null && target.diagnosis().fix() != null && !target.diagnosis().fix().isBlank()
            ? target.diagnosis().fix() : proposedFix;
        String mergedPrompt = "CAUSE".equals(mode) && target.diagnosis() != null && target.diagnosis().fixPrompt() != null && !target.diagnosis().fixPrompt().isBlank()
            ? target.diagnosis().fixPrompt() : fixPrompt;
        SuiteDiagnosis updatedDiag = new SuiteDiagnosis(
            baseDiag.previewSummary(), baseDiag.error(), mergedCause, mergedFix, mergedPrompt, aiGenerated
        );
        List<SuiteUseCaseGroup> updatedGroups = new ArrayList<>();
        for (SuiteUseCaseGroup g : groups) {
            List<SuiteTestCase> nextCases = new ArrayList<>();
            for (SuiteTestCase tc : g.testCases()) {
                if (Objects.equals(tc.id(), caseId)) {
                    nextCases.add(new SuiteTestCase(
                        tc.id(), tc.priority(), tc.name(), tc.description(), tc.targetUrl(), tc.httpMethod(), tc.steps(),
                        tc.status(), tc.lastRunAt(), tc.latencyMs(), tc.failureSummary(),
                        tc.runLog(), tc.preview(), tc.playwrightCode(), updatedDiag,
                        tc.visitedPages(), tc.parentPath(), tc.depth(), tc.actionLabel()
                    ));
                } else {
                    nextCases.add(tc);
                }
            }
            updatedGroups.add(new SuiteUseCaseGroup(g.useCase(), g.slug(), nextCases));
        }
        entity.casesJson = encodeGroups(updatedGroups);
        entity.updatedAt = Instant.now();
        suites.save(entity);

        return new CaseInvestigationDto(
            caseId, mode, status, causeCategory, confidence,
            rootCause, evidencePoints, proposedFix, fixPrompt, ticketDraft, aiGenerated
        );
    }

    private SuiteTestCase executeCase(UUID owner, SuiteTestCase tc, Set<String> capturedSnapshotPaths) {
        Instant now = Instant.now();
        List<SuiteStepLog> logs = new ArrayList<>();
        long step1Start = System.nanoTime();
        FetchResult res;
        try {
            URI valid = policy.validateEndpointForProbe(tc.targetUrl(), tc.httpMethod(), Map.of(), null, owner, true);
            res = fetchFollowSameDomain(owner, valid.toString(), tc.httpMethod(), RUN_TIMEOUT_MS, true);
        } catch (Exception e) {
            long ms = Math.max(1L, (System.nanoTime() - step1Start) / 1_000_000L);
            logs.add(new SuiteStepLog(1, "Navigate to " + tc.targetUrl(), "FAILED", ms, e.getMessage()));
            SuiteDiagnosis diag = buildDiagnosis(tc, 0, ms, e.getMessage(), null, false);
            return new SuiteTestCase(
                tc.id(), tc.priority(), tc.name(), tc.description(), tc.targetUrl(), tc.httpMethod(), tc.steps(),
                "FAILED", now, ms, "Không thể kết nối tới " + tc.targetUrl() + ": " + e.getMessage(),
                logs, new SuitePreview(tc.targetUrl(), 0, ms, "", 0, "", List.of(), "", "", List.of()),
                generatePlaywrightCode(tc), diag,
                tc.visitedPages(), tc.parentPath(), tc.depth(), tc.actionLabel()
            );
        }

        if (!res.reachable()) {
            logs.add(new SuiteStepLog(1, "Navigate to " + tc.targetUrl(), "FAILED", res.latencyMs(), res.error()));
            SuiteDiagnosis diag = buildDiagnosis(tc, 0, res.latencyMs(), res.error(), null, false);
            return new SuiteTestCase(
                tc.id(), tc.priority(), tc.name(), tc.description(), tc.targetUrl(), tc.httpMethod(), tc.steps(),
                "FAILED", now, res.latencyMs(), "Lỗi kết nối/timeout: " + res.error(),
                logs, new SuitePreview(res.finalUrl(), 0, res.latencyMs(), "", 0, "", List.of(), "", "", List.of()),
                generatePlaywrightCode(tc), diag,
                tc.visitedPages(), tc.parentPath(), tc.depth(), tc.actionLabel()
            );
        }

        logs.add(new SuiteStepLog(1, "Navigate to " + tc.targetUrl(), "PASSED", res.latencyMs(),
            "HTTP " + res.status() + " (" + res.finalUrl() + ")"));

        boolean httpOk = res.status() >= 200 && res.status() < 400;
        logs.add(new SuiteStepLog(2, "assert: HTTP status is 2xx/3xx", httpOk ? "PASSED" : "FAILED", 1L,
            "Nhận được HTTP " + res.status()));

        boolean slaOk = res.latencyMs() <= SLA_LATENCY_MS;
        logs.add(new SuiteStepLog(3, "assert: Response time <= " + SLA_LATENCY_MS + " ms", slaOk ? "PASSED" : "FAILED", 1L,
            "Đo thực tế: " + res.latencyMs() + " ms"));

        String body = res.body() == null ? "" : res.body();
        String title = cleanText(extractTitle(body));
        List<String> headings = extractHeadings(body);
        boolean contentOk = evaluateContentAssertion(res.status(), res.contentType(), body, title);
        logs.add(new SuiteStepLog(4, "assert: Verify page/API content is rendered without error marker",
            contentOk ? "PASSED" : "FAILED", 1L,
            title.isBlank() ? (body.length() + " bytes") : ("Title: " + title)));

        boolean passed = httpOk && slaOk && contentOk;
        String excerpt = extractExcerpt(body, 450);

        URI finalUri = URI.create(res.finalUrl());
        String snapKey = baseSnapshotKey(finalUri);
        String htmlSnapshot = "";
        if (isHtml(res.contentType()) && !body.isBlank() && capturedSnapshotPaths.add(snapKey)) {
            htmlSnapshot = sanitizeSnapshotHtml(body, finalUri);
        } else if (tc.preview() != null && tc.preview().htmlSnapshot() != null && !tc.preview().htmlSnapshot().isBlank() && capturedSnapshotPaths.add(snapKey)) {
            htmlSnapshot = tc.preview().htmlSnapshot();
        }
        List<String> touched = extractTouchedElements(body);
        if (touched.isEmpty() && tc.preview() != null && tc.preview().touchedElements() != null) {
            touched = tc.preview().touchedElements();
        }

        SuitePreview preview = new SuitePreview(
            res.finalUrl(), res.status(), res.latencyMs(), res.contentType(),
            body.length(), title, headings, excerpt, htmlSnapshot, touched
        );

        String failureSummary = null;
        if (!passed) {
            if (!httpOk) failureSummary = "Trang/API trả về mã lỗi HTTP " + res.status() + " thay vì 200 OK.";
            else if (!slaOk) failureSummary = "Thời gian phản hồi " + res.latencyMs() + " ms vượt ngưỡng SLA " + SLA_LATENCY_MS + " ms.";
            else failureSummary = "Nội dung phản hồi rỗng hoặc có dấu hiệu lỗi hiển thị trên trang đích.";
        }
        SuiteDiagnosis diag = buildDiagnosis(tc, res.status(), res.latencyMs(), failureSummary, preview, passed);

        return new SuiteTestCase(
            tc.id(), tc.priority(), tc.name(), tc.description(), tc.targetUrl(), tc.httpMethod(), tc.steps(),
            passed ? "PASSED" : "FAILED", now, res.latencyMs(), failureSummary,
            logs, preview, generatePlaywrightCode(tc), diag,
            tc.visitedPages(), tc.parentPath(), tc.depth(), tc.actionLabel()
        );
    }

    private boolean evaluateContentAssertion(int status, String contentType, String body, String title) {
        if (status >= 400) return false;
        if (isHtml(contentType)) {
            if (body.isBlank() || body.length() < 80) return false;
            String lowerTitle = title.toLowerCase(Locale.ROOT);
            if (lowerTitle.contains("404") || lowerTitle.contains("not found") || lowerTitle.contains("internal server error")) return false;
            String lowerHead = body.substring(0, Math.min(2000, body.length())).toLowerCase(Locale.ROOT);
            return !(lowerHead.contains("http error 500") || lowerHead.contains("whitelabel error page"));
        }
        return status < 400;
    }

    private SuiteDiagnosis buildDiagnosis(SuiteTestCase tc, int status, long latencyMs, String detail, SuitePreview preview, boolean passed) {
        String pathChain = (tc.visitedPages() != null && !tc.visitedPages().isEmpty())
            ? String.join(" → ", tc.visitedPages())
            : tc.targetUrl();
        String titleInfo = (preview != null && preview.pageTitle() != null && !preview.pageTitle().isBlank())
            ? "Tiêu đề trang: \"" + preview.pageTitle() + "\"."
            : "";
        String headingInfo = (preview != null && preview.headings() != null && !preview.headings().isEmpty())
            ? " Các mục chính trên giao diện: " + String.join(", ", preview.headings().subList(0, Math.min(3, preview.headings().size()))) + "."
            : "";

        if (passed) {
            String previewSummary = "Trang/Endpoint phản hồi ổn định (HTTP " + status + " · " + latencyMs + " ms) theo nhánh duyệt `" + pathChain + "`. "
                + titleInfo + headingInfo;
            String okError = "Không phát hiện lỗi (HTTP " + status + " OK · " + latencyMs + " ms <= SLA " + SLA_LATENCY_MS + " ms).";
            String okCause = "Endpoint hoạt động đúng kỳ vọng, phản hồi đầy đủ nội dung và không có dấu hiệu lỗi máy chủ.";
            String okFix = "Có thể chuyển kịch bản này sang kiểm thử tải RAMP_UP hoặc STEP_STRESS nếu muốn đánh giá giới hạn chịu tải đồng thời.";
            String okPrompt = "Kịch bản " + tc.id() + " (" + tc.name() + ") tại " + tc.httpMethod() + " " + tc.targetUrl()
                + " đã PASSED (HTTP " + status + ", " + latencyMs + " ms). Hãy viết thêm kiểm thử chuyên sâu cho luồng này.";
            return new SuiteDiagnosis(previewSummary.trim(), okError, okCause, okFix, okPrompt, false);
        }

        String previewSummary = "Kiểm thử thất bại trên nhánh `" + pathChain + "` ("
            + (status > 0 ? "HTTP " + status : "Lỗi kết nối/Timeout") + " · " + latencyMs + " ms). "
            + (detail != null ? detail + " " : "") + titleInfo;

        String error = status == 0
            ? "Connection/Timeout Error on " + tc.httpMethod() + " " + tc.targetUrl() + " (" + detail + ")"
            : status >= 400
                ? "AssertionError: Expected HTTP 2xx, got HTTP " + status + " on " + tc.targetUrl()
                : latencyMs > SLA_LATENCY_MS
                    ? "LatencySlaError: Response took " + latencyMs + "ms (limit " + SLA_LATENCY_MS + "ms) on " + tc.targetUrl()
                    : "ContentAssertionError: " + detail;

        String cause;
        String fix;
        if (status == 404) {
            cause = "Đường dẫn `" + tc.targetUrl() + "` không tồn tại hoặc bị thay đổi trên máy chủ (HTTP 404 Not Found).";
            fix = "Kiểm tra lại route/controller trên backend hoặc cập nhật liên kết điều hướng trong menu HTML.";
        } else if (status >= 500) {
            cause = "Máy chủ đích gặp ngoại lệ xử lý nội bộ (HTTP " + status + ") khi phục vụ request này.";
            fix = "Kiểm tra application logs tại thời điểm lỗi, xác minh kết nối cơ sở dữ liệu và xử lý null/exception cho endpoint này.";
        } else if (status == 401 || status == 403) {
            cause = "Endpoint yêu cầu xác thực hoặc quyền truy cập nhưng bước kiểm thử chưa đính kèm phiên đăng nhập hợp lệ.";
            fix = "Cấu hình Scenario Chaining lấy `{{token}}` ở bước đăng nhập hoặc gắn header Authorization cho route này.";
        } else if (status == 0) {
            cause = "Không thể thiết lập kết nối TCP/TLS hoặc phản hồi vượt quá thời gian chờ " + RUN_TIMEOUT_MS + " ms.";
            fix = "Kiểm tra trạng thái dịch vụ đích, cấu hình DNS/Firewall và tối ưu tốc độ phản hồi server.";
        } else if (latencyMs > SLA_LATENCY_MS) {
            cause = "Thời gian phản hồi đạt " + latencyMs + " ms, vượt ngưỡng SLA " + SLA_LATENCY_MS + " ms, có nguy cơ gây nghẽn khi nhiều người truy cập đồng thời.";
            fix = "Bổ sung cache, tối ưu truy vấn DB hoặc kích hoạt bài test tải STEP_STRESS trong LoadSense để tìm nguyên nhân chậm.";
        } else {
            cause = "Trang trả về HTTP " + status + " nhưng thiếu nội dung chuẩn hoặc chứa mẫu thông báo lỗi (`" + (preview != null ? preview.pageTitle() : "") + "`).";
            fix = "Kiểm tra template giao diện hoặc dữ liệu trả về của endpoint để đảm bảo render đầy đủ nội dung chính.";
        }

        String fixPrompt = "Hãy sửa lỗi cho test case " + tc.id() + " (" + tc.name() + "):\n"
            + "- Target: " + tc.httpMethod() + " " + tc.targetUrl() + "\n"
            + "- Tóm tắt trang & luồng duyệt: " + previewSummary.trim() + "\n"
            + "- Lỗi ghi nhận: " + error + "\n"
            + "- Nguyên nhân dự kiến: " + cause + "\n"
            + "- Yêu cầu: " + fix;
        return new SuiteDiagnosis(previewSummary.trim(), error, cause, fix, fixPrompt, false);
    }

    private String generatePlaywrightCode(SuiteTestCase tc) {
        return """
            import { test, expect } from '@playwright/test';

            test('%s: %s', async ({ page }) => {
              const started = Date.now();
              const response = await page.goto('%s', { waitUntil: 'domcontentloaded', timeout: %d });
              expect(response).not.toBeNull();
              expect(response!.status()).toBeLessThan(400);
              const elapsedMs = Date.now() - started;
              expect(elapsedMs).toBeLessThanOrEqual(%d);
              const bodyText = await page.locator('body').innerText();
              expect(bodyText.trim().length).toBeGreaterThan(0);
            });
            """.formatted(tc.id(), tc.name().replace("'", "\\'"), tc.targetUrl(), RUN_TIMEOUT_MS, SLA_LATENCY_MS);
    }

    private record FetchResult(boolean reachable, int status, long latencyMs, String finalUrl, String contentType, String body, String error) {}

    private FetchResult fetchFollowSameDomain(UUID owner, String startUrl, String method, int timeoutMs, boolean autoApprove) {
        String currentUrl = startUrl;
        URI originUri = URI.create(startUrl);
        String baseDomain = rootDomain(originUri.getHost());
        long totalLatency = 0;

        for (int hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
            TargetHttpClient.ProbeResult res;
            try {
                res = http.probeWithHeaders(method, currentUrl, Map.of("User-Agent", "LoadSense-SuiteRunner/1.0"), null, timeoutMs);
            } catch (Exception e) {
                return new FetchResult(false, 0, totalLatency, currentUrl, "", null, e.getMessage());
            }
            totalLatency += res.latencyMs();
            String ct = res.headers().getOrDefault("content-type", "");
            int code = res.status();
            if (Set.of(301, 302, 303, 307, 308).contains(code)) {
                String loc = res.headers().get("location");
                if (loc != null && !loc.isBlank()) {
                    try {
                        URI next = URI.create(currentUrl).resolve(loc.trim());
                        if (next.getHost() != null && rootDomain(next.getHost()).equals(baseDomain)) {
                            policy.validateEndpointForProbe(next.toString(), method, Map.of(), null, owner, autoApprove);
                            currentUrl = next.toString();
                            continue;
                        }
                    } catch (Exception ignored) {
                        return new FetchResult(true, code, totalLatency, currentUrl, ct, res.body(), null);
                    }
                }
            }
            return new FetchResult(true, code, totalLatency, currentUrl, ct, res.body(), null);
        }
        return new FetchResult(false, 0, totalLatency, currentUrl, "", null, "Quá số lần chuyển hướng (redirect loop)");
    }

    private record RouteCandidate(
        String url, String method, String title, String groupSlug, String priority,
        List<String> visitedPages, String parentPath, int depth, String actionLabel) {}

    private record CrawlSnapshot(
        String finalUrl, int httpStatus, long latencyMs, String contentType,
        int contentBytes, String pageTitle, List<String> headings, String excerpt,
        String htmlSnapshot, List<String> touchedElements) {}

    private record CrawledPage(RouteCandidate candidate, URI uri, String path, FetchResult fetch, CrawlSnapshot snapshot) {}

    private List<CrawledPage> crawlInParallel(UUID owner, List<RouteCandidate> targets, int concurrency) {
        if (targets.isEmpty()) return List.of();
        ExecutorService pool = Executors.newFixedThreadPool(Math.min(concurrency, targets.size()));
        List<Future<CrawledPage>> futures = new ArrayList<>();
        for (RouteCandidate rc : targets) {
            futures.add(pool.submit(() -> {
                try {
                    URI valid = policy.validateEndpointForProbe(rc.url(), "GET", Map.of(), null, owner, true);
                    FetchResult res = fetchFollowSameDomain(owner, valid.toString(), "GET", CRAWL_TIMEOUT_MS, true);
                    URI finalUri = URI.create(res.finalUrl());
                    String path = normalizedPath(finalUri);
                    String title = cleanText(extractTitle(res.body()));
                    if (title.isBlank()) title = rc.title();
                    List<String> touched = extractTouchedElements(res.body());
                    CrawlSnapshot snap = res.reachable() ? toCrawlSnapshot(res, finalUri, title, touched) : null;
                    return new CrawledPage(rc, finalUri, path, res, snap);
                } catch (Exception ignored) {
                    return null;
                }
            }));
        }
        List<CrawledPage> pages = new ArrayList<>();
        try {
            for (Future<CrawledPage> f : futures) {
                try {
                    CrawledPage p = f.get(CRAWL_TIMEOUT_MS + 1500L, TimeUnit.MILLISECONDS);
                    if (p != null) pages.add(p);
                } catch (Exception ignored) {
                    // Bỏ qua nhánh chậm/timeout khi crawl sâu
                }
            }
        } finally {
            pool.shutdownNow();
        }
        return pages;
    }

    private CrawlSnapshot toCrawlSnapshot(FetchResult res, URI pageUri, String title, List<String> touched) {
        String body = res.body() == null ? "" : res.body();
        String excerpt = extractExcerpt(body, 350);
        String htmlSnap = isHtml(res.contentType()) ? sanitizeSnapshotHtml(body, pageUri) : "";
        return new CrawlSnapshot(
            res.finalUrl(), res.status(), res.latencyMs(), res.contentType(),
            body.length(), title, extractHeadings(body), excerpt, htmlSnap, touched
        );
    }

    private String extractExcerpt(String body, int maxLen) {
        if (body == null || body.isBlank()) return "";
        String stripped = SCRIPT_TAG.matcher(body).replaceAll(" ");
        stripped = STYLE_TAG.matcher(stripped).replaceAll(" ");
        String excerpt = cleanText(HTML_STRIP.matcher(stripped).replaceAll(" "));
        return excerpt.length() > maxLen ? excerpt.substring(0, maxLen) + "…" : excerpt;
    }

    private boolean collectOpenApiRoutes(String rawBody, String origin, String rootPath,
                                         Map<String, RouteCandidate> out, int maxCases) {
        try {
            JsonNode root = json.readTree(rawBody);
            JsonNode paths = root.path("paths");
            if (!paths.isObject() || paths.isEmpty()) return false;
            var pathIt = paths.fields();
            while (pathIt.hasNext() && out.size() < maxCases) {
                var entry = pathIt.next();
                String path = entry.getKey().startsWith("/") ? entry.getKey() : "/" + entry.getKey();
                String url = origin + path.replaceAll("\\{[^}]+}", "1");
                var methods = entry.getValue();
                if (!methods.isObject()) continue;
                for (String m : List.of("get", "post", "put", "delete")) {
                    if (!methods.has(m) || out.size() >= maxCases) continue;
                    String summary = methods.path(m).path("summary").asText("").trim();
                    String title = summary.isEmpty() ? (m.toUpperCase(Locale.ROOT) + " " + path) : summary;
                    out.putIfAbsent(m.toUpperCase(Locale.ROOT) + ":" + normalizeUrlKey(url),
                        new RouteCandidate(url, m.toUpperCase(Locale.ROOT), title, "API", "High",
                            List.of(rootPath, path), rootPath, 1, m.toUpperCase(Locale.ROOT) + " " + path));
                }
            }
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private List<RouteCandidate> collectHtmlRoutes(String html, URI baseUri, String baseHost,
                                                   String parentPath, List<String> parentChain,
                                                   int depth, Map<String, RouteCandidate> out, int maxCases) {
        List<RouteCandidate> added = new ArrayList<>();
        String rootDom = rootDomain(baseHost);
        Matcher anchor = ANCHOR_TAG.matcher(html);
        while (anchor.find() && out.size() < maxCases) {
            String href = anchor.group(1).trim();
            String label = cleanText(HTML_STRIP.matcher(anchor.group(2)).replaceAll(" "));
            if (href.isBlank() || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) continue;
            try {
                URI resolved = baseUri.resolve(href);
                if (!Set.of("http", "https").contains(resolved.getScheme()) || resolved.getHost() == null) continue;
                if (!rootDomain(resolved.getHost()).equals(rootDom)) continue;
                String cleanUrl = stripFragment(resolved.toString());
                String lowerPath = resolved.getPath() == null ? "" : resolved.getPath().toLowerCase(Locale.ROOT);
                if (SKIP_EXTENSIONS.stream().anyMatch(lowerPath::endsWith)) continue;
                String key = "GET:" + normalizeUrlKey(cleanUrl);
                if (out.containsKey(key)) continue;

                String childPath = normalizedPath(resolved);
                if (Objects.equals(childPath, parentPath)) continue;

                if (label.isBlank() || label.length() < 2) label = childPath;
                if (label.length() > 80) label = label.substring(0, 80);

                String slug = classifySlug(lowerPath + " " + label.toLowerCase(Locale.ROOT));
                String prio = depth <= 1 || Set.of("HOM", "NAV", "API").contains(slug) ? "High"
                    : depth == 2 ? "Medium" : "Low";
                List<String> chain = appendChain(parentChain, childPath);
                String action = "Click \"" + label + "\" link";
                RouteCandidate rc = new RouteCandidate(cleanUrl, "GET", label, slug, prio, chain, parentPath, depth, action);
                out.put(key, rc);
                added.add(rc);
            } catch (Exception ignored) {
                // Bỏ qua href không hợp lệ
            }
        }

        Matcher form = FORM_TAG.matcher(html);
        while (form.find() && out.size() < maxCases) {
            String attrs = form.group(1);
            Matcher action = ACTION_ATTR.matcher(attrs);
            if (!action.find()) continue;
            Matcher method = METHOD_ATTR.matcher(attrs);
            String m = method.find() ? method.group(1).toUpperCase(Locale.ROOT) : "GET";
            if (!Set.of("GET", "POST").contains(m)) m = "GET";
            try {
                URI resolved = baseUri.resolve(action.group(1).trim());
                if (resolved.getHost() != null && rootDomain(resolved.getHost()).equals(rootDom)) {
                    String cleanUrl = stripFragment(resolved.toString());
                    String childPath = normalizedPath(resolved);
                    String key = m + ":" + normalizeUrlKey(cleanUrl);
                    if (!out.containsKey(key)) {
                        List<String> chain = appendChain(parentChain, childPath);
                        RouteCandidate rc = new RouteCandidate(
                            cleanUrl, m, "Form Submit · " + childPath, "API", "High",
                            chain, parentPath, depth, "Submit " + m + " form -> " + childPath
                        );
                        out.put(key, rc);
                        added.add(rc);
                    }
                }
            } catch (Exception ignored) {
                // Bỏ qua form action lỗi
            }
        }
        return added;
    }

    private List<RouteCandidate> pickDiverseCandidates(List<RouteCandidate> items, int limit) {
        Map<String, List<RouteCandidate>> bySlug = new LinkedHashMap<>();
        for (RouteCandidate r : items) {
            bySlug.computeIfAbsent(r.groupSlug(), k -> new ArrayList<>()).add(r);
        }
        List<RouteCandidate> picked = new ArrayList<>();
        int round = 0;
        while (picked.size() < limit) {
            boolean progressed = false;
            for (List<RouteCandidate> bucket : bySlug.values()) {
                if (round < bucket.size() && picked.size() < limit) {
                    picked.add(bucket.get(round));
                    progressed = true;
                }
            }
            if (!progressed) break;
            round++;
        }
        return picked;
    }

    private List<RouteCandidate> pickBalancedAcrossParents(List<RouteCandidate> items, int limit) {
        Map<String, List<RouteCandidate>> byParent = new LinkedHashMap<>();
        for (RouteCandidate r : items) {
            byParent.computeIfAbsent(r.parentPath() == null ? "/" : r.parentPath(), k -> new ArrayList<>()).add(r);
        }
        List<RouteCandidate> picked = new ArrayList<>();
        int round = 0;
        while (picked.size() < limit) {
            boolean progressed = false;
            for (List<RouteCandidate> bucket : byParent.values()) {
                if (round < bucket.size() && picked.size() < limit) {
                    picked.add(bucket.get(round));
                    progressed = true;
                }
            }
            if (!progressed) break;
            round++;
        }
        return picked;
    }

    private List<RouteCandidate> limitPerParent(List<RouteCandidate> items, int maxPerParent) {
        return items.size() <= maxPerParent ? items : items.subList(0, maxPerParent);
    }

    private List<String> appendChain(List<String> base, String nextPath) {
        List<String> list = new ArrayList<>(base);
        if (list.isEmpty() || !Objects.equals(list.get(list.size() - 1), nextPath)) {
            list.add(nextPath);
        }
        return list;
    }

    private String classifySlug(String text) {
        if (text.contains("tin-tuc") || text.contains("thong-bao") || text.contains("tuyen-sinh") || text.contains("su-kien") || text.contains("news") || text.contains("admission")) return "NWS";
        if (text.contains("hop-tac") || text.contains("doi-tac") || text.contains("cuu-sinh-vien") || text.contains("cooper") || text.contains("international")) return "COO";
        if (text.contains("sinh-vien") || text.contains("olympic") || text.contains("thuc-tap") || text.contains("do-an") || text.contains("datn") || text.contains("hoc-bong")) return "STU";
        if (text.contains("nghien-cuu") || text.contains("de-tai") || text.contains("science") || text.contains("research") || text.contains("bai-bao")) return "RSH";
        if (text.contains("dao-tao") || text.contains("chuong-trinh") || text.contains("program") || text.contains("train") || text.contains("postgraduate")) return "TRN";
        if (text.contains("gioi-thieu") || text.contains("about") || text.contains("lien-he") || text.contains("contact") || text.contains("bo-mon") || text.contains("co-cau") || text.contains("lecturer") || text.contains("giang-vien")) return "ABT";
        if (text.contains("/api/") || text.contains("/v1/") || text.contains("/demo/") || text.contains("search")) return "API";
        if (text.contains("lang=") || text.contains("/en") || text.contains("/vi") || text.contains("menu")) return "NAV";
        return "NAV";
    }

    private void expandDeepScenarios(Map<String, RouteCandidate> discovered, int maxCases) {
        if (discovered.size() < 12 && maxCases < 150) {
            return;
        }
        List<RouteCandidate> baseRoutes = new ArrayList<>(discovered.values());
        List<String[]> variants = List.of(
            new String[] { "lang=vi", "Chuyển ngôn ngữ Tiếng Việt · ", "NAV", "Switch language ?lang=vi" },
            new String[] { "page=1", "Phân trang & Danh mục · ", "PRF", "Check pagination ?page=1" },
            new String[] { "view=detail", "Kiểm tra hiển thị chi tiết · ", "PRF", "Deep content check ?view=detail" },
            new String[] { "sla=strict", "Kiểm định SLA & hiệu năng · ", "PRF", "SLA & latency check ?sla=strict" }
        );
        int targetTotal = Math.min(maxCases, Math.max(18, baseRoutes.size() * 4));
        for (String[] v : variants) {
            for (RouteCandidate base : baseRoutes) {
                if (discovered.size() >= targetTotal) return;
                if (!"GET".equalsIgnoreCase(base.method())) continue;
                String baseUrl = base.url();
                String sep = baseUrl.contains("?") ? "&" : "?";
                String nextUrl = baseUrl + sep + v[0];
                String key = "GET:" + normalizeUrlKey(nextUrl);
                if (discovered.containsKey(key)) continue;
                URI nextUri = URI.create(nextUrl);
                String childPath = normalizedPath(nextUri);
                String parentPath = normalizedPath(URI.create(baseUrl));
                List<String> chain = appendChain(base.visitedPages(), childPath);
                int nextDepth = Math.min(3, base.depth() + 1);
                discovered.put(key, new RouteCandidate(
                    nextUrl, "GET", v[1] + base.title(), v[2],
                    nextDepth <= 2 ? "Medium" : "Low",
                    chain, parentPath, nextDepth, v[3] + " on " + parentPath
                ));
            }
        }
    }

    private List<SuiteUseCaseGroup> synthesizeUseCases(String host, String rootUrl, String rootPath,
                                                       Collection<RouteCandidate> routes,
                                                       Map<String, CrawlSnapshot> snapshotsByPath) {
        Map<String, List<RouteCandidate>> buckets = new LinkedHashMap<>();
        for (RouteCandidate r : routes) {
            buckets.computeIfAbsent(r.groupSlug(), k -> new ArrayList<>()).add(r);
        }
        Set<String> attachedSnapshotPaths = new HashSet<>();
        List<SuiteUseCaseGroup> groups = new ArrayList<>();
        for (var entry : buckets.entrySet()) {
            String slug = entry.getKey();
            String groupName = USE_CASE_TITLES.getOrDefault(slug, "Functional Module (" + slug + ")");
            List<SuiteTestCase> cases = new ArrayList<>();
            int idx = 1;
            for (RouteCandidate r : entry.getValue()) {
                String id = String.format("%s-%03d", slug, idx++);
                List<String> steps = buildJourneySteps(r, rootUrl);
                URI targetUri = URI.create(r.url());
                String path = normalizedPath(targetUri);
                CrawlSnapshot snap = snapshotsByPath.get(path);
                if (snap == null && targetUri.getPath() != null && !targetUri.getPath().isBlank()) {
                    snap = snapshotsByPath.get(normalizedPath(URI.create(targetUri.getPath())));
                }
                SuitePreview preview = null;
                if (snap != null) {
                    String html = attachedSnapshotPaths.add(baseSnapshotKey(targetUri)) ? snap.htmlSnapshot() : "";
                    preview = new SuitePreview(
                        snap.finalUrl(), snap.httpStatus(), snap.latencyMs(), snap.contentType(),
                        snap.contentBytes(), snap.pageTitle(), snap.headings(), snap.excerpt(),
                        html, snap.touchedElements()
                    );
                }
                SuiteTestCase baseCase = new SuiteTestCase(
                    id, r.priority(), r.title(),
                    "Verify " + r.method() + " " + r.url() + " on " + host + " responds reliably and passes content assertions.",
                    r.url(), r.method(), steps,
                    "PLANNED", null, null, null, List.of(), preview, null, null,
                    r.visitedPages(), r.parentPath(), r.depth(), r.actionLabel()
                );
                cases.add(new SuiteTestCase(
                    baseCase.id(), baseCase.priority(), baseCase.name(), baseCase.description(),
                    baseCase.targetUrl(), baseCase.httpMethod(), baseCase.steps(),
                    "PLANNED", null, null, null, List.of(), preview,
                    generatePlaywrightCode(baseCase), null,
                    r.visitedPages(), r.parentPath(), r.depth(), r.actionLabel()
                ));
            }
            groups.add(new SuiteUseCaseGroup(groupName, slug, cases));
        }
        if (groups.isEmpty()) {
            String id = "HOM-001";
            List<String> steps = List.of("Navigate to " + rootUrl, "assert: Verify HTTP 200 and response <= " + SLA_LATENCY_MS + " ms");
            groups.add(new SuiteUseCaseGroup("Home & Spotlight", "HOM", List.of(
                new SuiteTestCase(id, "High", "Verify homepage responds", "Verify primary URL loads properly.", rootUrl, "GET", steps,
                    "PLANNED", null, null, null, List.of(), null, null, null,
                    List.of(rootPath), null, 0, "Direct navigate to " + rootPath)
            )));
        }
        return groups;
    }

    private List<String> buildJourneySteps(RouteCandidate r, String rootUrl) {
        List<String> steps = new ArrayList<>();
        if (r.depth() > 0 && r.parentPath() != null) {
            steps.add("Start from " + rootUrl + " (path: " + String.join(" -> ", r.visitedPages()) + ")");
            steps.add(r.actionLabel() != null ? r.actionLabel() : ("Navigate to " + r.url()));
        } else {
            steps.add("Navigate to " + r.url());
        }
        steps.add("Verify " + r.method() + " response status is HTTP 200–399");
        steps.add("assert: Verify response time is within SLA (<= " + SLA_LATENCY_MS + " ms)");
        steps.add("assert: Verify page/endpoint content renders without server error");
        return steps;
    }

    private String baseSnapshotKey(URI uri) {
        if (uri == null || uri.getPath() == null || uri.getPath().isBlank()) return "/";
        String p = uri.getPath();
        if (p.length() > 1 && p.endsWith("/")) p = p.substring(0, p.length() - 1);
        return p;
    }

    private String sanitizeSnapshotHtml(String html, URI pageUri) {
        if (html == null || html.isBlank()) return "";
        String cleaned = SCRIPT_TAG.matcher(html).replaceAll("");
        cleaned = EMBED_BLOCK_TAG.matcher(cleaned).replaceAll("");
        cleaned = EMBED_SELF_TAG.matcher(cleaned).replaceAll("");
        cleaned = META_REFRESH.matcher(cleaned).replaceAll("");
        cleaned = INLINE_EVENT.matcher(cleaned).replaceAll(" ");
        String baseTag = "<base href=\"" + buildOrigin(pageUri) + "/\" target=\"_blank\">";
        Matcher head = HEAD_OPEN_TAG.matcher(cleaned);
        if (head.find()) {
            cleaned = cleaned.substring(0, head.end()) + baseTag + cleaned.substring(head.end());
        } else {
            cleaned = "<head>" + baseTag + "</head>" + cleaned;
        }
        if (cleaned.length() > MAX_SNAPSHOT_CHARS) {
            cleaned = cleaned.substring(0, MAX_SNAPSHOT_CHARS);
        }
        return cleaned;
    }

    private List<String> extractTouchedElements(String html) {
        if (html == null || html.isBlank()) return List.of();
        List<String> items = new ArrayList<>();
        Matcher anchor = ANCHOR_TAG.matcher(html);
        while (anchor.find() && items.size() < 8) {
            String label = cleanText(HTML_STRIP.matcher(anchor.group(2)).replaceAll(" "));
            if (label.length() >= 3 && label.length() <= 60) {
                String item = "“" + label + "” link";
                if (!items.contains(item)) items.add(item);
            }
        }
        return items;
    }

    private String toPlanYaml(List<SuiteUseCaseGroup> groups) {
        List<Map<String, Object>> ucList = new ArrayList<>();
        for (SuiteUseCaseGroup g : groups) {
            List<Map<String, Object>> tcList = new ArrayList<>();
            for (SuiteTestCase tc : g.testCases()) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("id", tc.id());
                m.put("priority", tc.priority());
                m.put("name", tc.name());
                m.put("method", tc.httpMethod());
                m.put("url", tc.targetUrl());
                m.put("description", tc.description());
                m.put("steps", tc.steps());
                tcList.add(m);
            }
            Map<String, Object> ug = new LinkedHashMap<>();
            ug.put("useCase", g.useCase());
            ug.put("slug", g.slug());
            ug.put("testCases", tcList);
            ucList.add(ug);
        }
        Map<String, Object> doc = Map.of("useCases", ucList);
        DumperOptions opts = new DumperOptions();
        opts.setDefaultFlowStyle(DumperOptions.FlowStyle.BLOCK);
        opts.setPrettyFlow(true);
        opts.setIndent(2);
        return "# LoadSense Auto Test Plan (Form <-> YAML)\n" + new Yaml(opts).dump(doc);
    }

    @SuppressWarnings("unchecked")
    private List<SuiteUseCaseGroup> fromPlanYaml(String yamlText, String defaultUrl, Map<String, SuiteTestCase> prevById) {
        Object parsed;
        try {
            parsed = new Yaml().load(yamlText);
        } catch (Exception e) {
            throw ApiException.invalid("Cú pháp YAML không hợp lệ: " + e.getMessage());
        }
        if (!(parsed instanceof Map<?, ?> root) || !(root.get("useCases") instanceof List<?> ucRaw)) {
            throw ApiException.invalid("YAML cần chứa khóa gốc `useCases` dạng danh sách");
        }
        List<SuiteUseCaseGroup> result = new ArrayList<>();
        int autoIdx = 1;
        for (Object item : ucRaw) {
            if (!(item instanceof Map<?, ?> gm)) continue;
            String useCaseName = strVal(gm.get("useCase"), "Use Case");
            String slug = strVal(gm.get("slug"), "TST").toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "");
            if (slug.isBlank()) slug = "TST";
            List<SuiteTestCase> tcs = new ArrayList<>();
            Object rawCases = gm.get("testCases");
            if (rawCases instanceof List<?> caseList) {
                for (Object ci : caseList) {
                    if (!(ci instanceof Map<?, ?> cm)) continue;
                    String id = strVal(cm.get("id"), String.format("%s-%03d", slug, autoIdx++));
                    SuiteTestCase prev = prevById.get(id);
                    String url = strVal(cm.get("url"), prev != null ? prev.targetUrl() : defaultUrl);
                    String method = strVal(cm.get("method"), prev != null ? prev.httpMethod() : "GET").toUpperCase(Locale.ROOT);
                    String prio = strVal(cm.get("priority"), "Medium");
                    String name = strVal(cm.get("name"), id);
                    String desc = strVal(cm.get("description"), "");
                    List<String> steps = new ArrayList<>();
                    if (cm.get("steps") instanceof List<?> sl) {
                        for (Object s : sl) if (s != null) steps.add(String.valueOf(s));
                    }
                    if (steps.isEmpty()) steps = List.of("Navigate to " + url, "assert: Verify HTTP 200");
                    tcs.add(preservePreviousRun(prev, defaultUrl, id, prio, name, desc, url, method, steps));
                }
            }
            if (!tcs.isEmpty()) result.add(new SuiteUseCaseGroup(useCaseName, slug, tcs));
        }
        if (result.isEmpty()) throw ApiException.invalid("Kế hoạch kiểm thử phải có ít nhất 1 Test Case");
        return result;
    }

    private List<SuiteUseCaseGroup> normalizeFormGroups(List<SuiteUseCaseGroup> rawGroups, String defaultUrl, Map<String, SuiteTestCase> prevById) {
        List<SuiteUseCaseGroup> result = new ArrayList<>();
        int autoIdx = 1;
        for (SuiteUseCaseGroup g : rawGroups) {
            if (g.testCases() == null || g.testCases().isEmpty()) continue;
            String slug = (g.slug() == null || g.slug().isBlank()) ? "TST" : g.slug().toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "");
            List<SuiteTestCase> tcs = new ArrayList<>();
            for (SuiteTestCase tc : g.testCases()) {
                String id = (tc.id() == null || tc.id().isBlank()) ? String.format("%s-%03d", slug, autoIdx++) : tc.id().trim();
                SuiteTestCase prev = prevById.get(id);
                String url = (tc.targetUrl() == null || tc.targetUrl().isBlank()) ? defaultUrl : tc.targetUrl().trim();
                String method = (tc.httpMethod() == null || tc.httpMethod().isBlank()) ? "GET" : tc.httpMethod().toUpperCase(Locale.ROOT);
                String prio = (tc.priority() == null || tc.priority().isBlank()) ? "Medium" : tc.priority();
                List<String> steps = (tc.steps() == null || tc.steps().isEmpty())
                    ? List.of("Navigate to " + url, "assert: Verify HTTP 200")
                    : tc.steps();
                tcs.add(preservePreviousRun(prev, defaultUrl, id, prio, tc.name() == null ? id : tc.name(), tc.description() == null ? "" : tc.description(), url, method, steps));
            }
            result.add(new SuiteUseCaseGroup(g.useCase() == null ? slug : g.useCase(), slug, tcs));
        }
        if (result.isEmpty()) throw ApiException.invalid("Kế hoạch kiểm thử phải có ít nhất 1 Test Case");
        return result;
    }

    private SuiteTestCase preservePreviousRun(SuiteTestCase prev, String defaultUrl, String id, String prio, String name, String desc,
                                                String url, String method, List<String> steps) {
        boolean unchangedUrl = prev != null && Objects.equals(prev.targetUrl(), url) && Objects.equals(prev.httpMethod(), method);
        String rootPath = safePath(defaultUrl);
        String targetPath = safePath(url);
        List<String> visited = (unchangedUrl && prev.visitedPages() != null && !prev.visitedPages().isEmpty())
            ? prev.visitedPages()
            : (Objects.equals(rootPath, targetPath) ? List.of(rootPath) : List.of(rootPath, targetPath));
        String parent = (unchangedUrl && prev != null) ? prev.parentPath() : (Objects.equals(rootPath, targetPath) ? null : rootPath);
        int depth = (unchangedUrl && prev != null) ? prev.depth() : (Objects.equals(rootPath, targetPath) ? 0 : 1);
        String action = (unchangedUrl && prev != null && prev.actionLabel() != null) ? prev.actionLabel() : ("Navigate to " + targetPath);

        return new SuiteTestCase(
            id, prio, name, desc, url, method, steps,
            unchangedUrl ? prev.status() : "PLANNED",
            unchangedUrl ? prev.lastRunAt() : null,
            unchangedUrl ? prev.latencyMs() : null,
            unchangedUrl ? prev.failureSummary() : null,
            unchangedUrl && prev.runLog() != null ? prev.runLog() : List.of(),
            unchangedUrl ? prev.preview() : null,
            prev != null && prev.playwrightCode() != null ? prev.playwrightCode() : null,
            unchangedUrl ? prev.diagnosis() : null,
            visited, parent, depth, action
        );
    }

    private Map<String, SuiteTestCase> indexById(List<SuiteUseCaseGroup> groups) {
        Map<String, SuiteTestCase> map = new HashMap<>();
        for (SuiteUseCaseGroup g : groups) {
            for (SuiteTestCase tc : g.testCases()) map.put(tc.id(), tc);
        }
        return map;
    }

    private void recount(TestSuite entity, List<SuiteUseCaseGroup> groups) {
        int total = 0, passed = 0, blocked = 0, failed = 0, running = 0;
        for (SuiteUseCaseGroup g : groups) {
            for (SuiteTestCase tc : g.testCases()) {
                total++;
                if ("PASSED".equalsIgnoreCase(tc.status())) passed++;
                else if ("BLOCKED".equalsIgnoreCase(tc.status())) blocked++;
                else if ("FAILED".equalsIgnoreCase(tc.status())) failed++;
                else if ("RUNNING".equalsIgnoreCase(tc.status())) running++;
            }
        }
        entity.totalCases = total;
        entity.passedCases = passed;
        entity.blockedCases = blocked;
        entity.failedCases = failed;
        entity.runningCases = running;
    }

    private SuiteTestCase persistCaseFrames(UUID projectId, UUID suiteId, SuiteTestCase tc) {
        if (projectId == null || mediaStorage == null || tc == null) return tc;
        String safeCid = (tc.id() == null ? "case" : tc.id()).replaceAll("[^A-Za-z0-9_-]", "_");
        List<SuiteStepLog> updatedSteps = tc.runLog();
        if (tc.runLog() != null && !tc.runLog().isEmpty()) {
            updatedSteps = new ArrayList<>(tc.runLog().size());
            for (SuiteStepLog sl : tc.runLog()) {
                String shot = sl.screenshot();
                if (shot != null && shot.startsWith("data:image/")) {
                    shot = mediaStorage.persistDataUrlIfPresent(
                        projectId, "runs/" + suiteId + "/" + safeCid + "/step-" + sl.stepNumber() + ".jpg", shot
                    );
                }
                updatedSteps.add(new SuiteStepLog(
                    sl.stepNumber(), sl.action(), sl.status(), sl.durationMs(), sl.detail(),
                    shot, sl.highlightBox(), sl.currentUrl()
                ));
            }
        }
        SuitePreview preview = tc.preview();
        if (preview != null && preview.screenshotDataUrl() != null && preview.screenshotDataUrl().startsWith("data:image/")) {
            String url = mediaStorage.persistDataUrlIfPresent(
                projectId, "runs/" + suiteId + "/" + safeCid + "/preview.jpg", preview.screenshotDataUrl()
            );
            preview = new SuitePreview(
                preview.finalUrl(), preview.httpStatus(), preview.latencyMs(), preview.contentType(),
                preview.contentBytes(), preview.pageTitle(), preview.headings(), preview.excerpt(),
                preview.htmlSnapshot(), preview.touchedElements(), url
            );
        }
        return new SuiteTestCase(
            tc.id(), tc.priority(), tc.name(), tc.description(), tc.targetUrl(), tc.httpMethod(), tc.steps(),
            tc.status(), tc.lastRunAt(), tc.latencyMs(), tc.failureSummary(), updatedSteps, preview,
            tc.playwrightCode(), tc.diagnosis(), tc.visitedPages(), tc.parentPath(), tc.depth(), tc.actionLabel()
        );
    }

    private TestSuite owned(UUID owner, UUID id) {
        return suites.findByIdAndUserId(id, owner).orElseThrow(ApiException::missing);
    }

    public TestSuiteSummary toSummary(TestSuite s) {
        return summary(s);
    }

    public TestSuiteView toView(TestSuite s) {
        return view(s);
    }

    private void appendProjectRunTriageMessage(TestSuite entity, List<SuiteUseCaseGroup> groups) {
        if (entity.projectId == null || agentMessages == null) return;
        try {
            Map<String, Object> aiRep = decodeMap(entity.aiReportJson);
            ProjectAgentMessage msg = new ProjectAgentMessage();
            msg.projectId = entity.projectId;
            List<ProjectAgentMessage> prevMsgs = agentMessages.findByProjectIdOrderByCreatedAtAsc(entity.projectId);
            msg.sessionId = prevMsgs.isEmpty() ? "session-1" : prevMsgs.get(prevMsgs.size() - 1).sessionId;
            msg.role = "assistant";
            msg.actionType = "TRIAGE_FAILURES_AND_FIX_PROMPT";
            msg.cardType = "RUN_TRIAGE";
            String summaryText = aiRep != null && aiRep.get("executiveSummary") != null
                ? String.valueOf(aiRep.get("executiveSummary"))
                : String.format("Phiên chạy %s hoàn tất: %d/%d đạt (%d lỗi).", entity.name, entity.passedCases, entity.totalCases, entity.failedCases);
            msg.content = summaryText;

            List<String> failedIds = new ArrayList<>();
            for (SuiteUseCaseGroup g : groups) {
                for (SuiteTestCase tc : g.testCases()) {
                    if ("FAILED".equals(tc.status())) failedIds.add(tc.id());
                }
            }
            Map<String, Object> cardPayload = new LinkedHashMap<>();
            cardPayload.put("suiteId", entity.id.toString());
            cardPayload.put("qualityScore", aiRep != null ? aiRep.get("qualityScore") : null);
            cardPayload.put("releaseReadiness", aiRep != null ? aiRep.get("releaseReadiness") : null);
            cardPayload.put("clusters", aiRep != null && aiRep.get("issueClusters") instanceof List<?> cl ? cl.stream().limit(5).toList() : List.of());
            cardPayload.put("failedCaseIds", failedIds);
            cardPayload.put("masterFixPrompt", aiRep != null ? aiRep.getOrDefault("masterFixPrompt", "") : "");
            msg.cardPayloadJson = writeJsonSafe(cardPayload);
            agentMessages.save(msg);
        } catch (Exception ex) {
            log.warn("Could not save RUN_TRIAGE message to project {}: {}", entity.projectId, ex.getMessage());
        }
    }

    public String buildJUnitXml(UUID owner, UUID suiteId) {
        TestSuite s = owned(owner, suiteId);
        List<SuiteUseCaseGroup> groups = decodeGroups(s.casesJson);
        int tests = 0, failures = 0;
        double totalSeconds = 0.0;
        StringBuilder casesXml = new StringBuilder();
        for (SuiteUseCaseGroup g : groups) {
            for (SuiteTestCase tc : g.testCases()) {
                tests++;
                double sec = tc.latencyMs() != null ? (tc.latencyMs() / 1000.0) : 0.0;
                totalSeconds += sec;
                String cls = xmlEsc(g.slug() == null ? g.useCase() : g.slug());
                String name = xmlEsc(tc.id() + ": " + tc.name());
                casesXml.append(String.format(Locale.ROOT, "    <testcase classname=\"%s\" name=\"%s\" time=\"%.3f\">", cls, name, sec));
                if ("FAILED".equalsIgnoreCase(tc.status())) {
                    failures++;
                    String msg = xmlEsc(tc.failureSummary() == null ? "Test failed" : tc.failureSummary());
                    String body = xmlEsc(tc.diagnosis() != null && tc.diagnosis().error() != null ? tc.diagnosis().error() : msg);
                    casesXml.append("<failure message=\"").append(msg).append("\">").append(body).append("</failure>");
                } else if ("BLOCKED".equalsIgnoreCase(tc.status())) {
                    String msg = xmlEsc(tc.failureSummary() == null ? "Blocked" : tc.failureSummary());
                    casesXml.append("<skipped message=\"").append(msg).append("\"/>");
                }
                casesXml.append("</testcase>\n");
            }
        }
        return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
            + String.format(Locale.ROOT, "<testsuites name=\"LoadSense\" tests=\"%d\" failures=\"%d\" time=\"%.3f\">\n", tests, failures, totalSeconds)
            + String.format(Locale.ROOT, "  <testsuite name=\"%s\" tests=\"%d\" failures=\"%d\" time=\"%.3f\">\n", xmlEsc(s.name), tests, failures, totalSeconds)
            + casesXml
            + "  </testsuite>\n</testsuites>\n";
    }

    public RunDigestDto getRunDigest(UUID owner, UUID suiteId) {
        TestSuite s = owned(owner, suiteId);
        List<SuiteUseCaseGroup> groups = decodeGroups(s.casesJson);
        Map<String, Object> aiRep = decodeMap(s.aiReportJson);
        Integer qScore = (aiRep != null && aiRep.get("qualityScore") instanceof Number n) ? n.intValue() : null;
        String readiness = (aiRep != null && aiRep.get("releaseReadiness") != null) ? String.valueOf(aiRep.get("releaseReadiness")) : null;
        double passRate = s.totalCases > 0 ? Math.round((s.passedCases * 1000.0) / s.totalCases) / 10.0 : 0.0;
        long pendingHeals = healRepo != null ? healRepo.countBySuiteIdAndStatus(s.id, "PENDING") : 0L;
        List<Map<String, Object>> failedList = new ArrayList<>();
        for (SuiteUseCaseGroup g : groups) {
            for (SuiteTestCase tc : g.testCases()) {
                if ("FAILED".equalsIgnoreCase(tc.status())) {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("id", tc.id());
                    item.put("name", tc.name());
                    item.put("targetUrl", tc.targetUrl());
                    item.put("failureSummary", tc.failureSummary() == null ? "" : tc.failureSummary());
                    failedList.add(item);
                }
            }
        }
        List<Map<String, Object>> clusters = List.of();
        if (aiRep != null && aiRep.get("issueClusters") instanceof List<?> rawList) {
            clusters = json.convertValue(rawList, new TypeReference<>() {});
        }
        return new RunDigestDto(
            s.id, s.projectId, s.name, s.targetUrl, s.runStatus, s.isGateRun,
            s.totalCases, s.passedCases, s.failedCases, passRate, qScore, readiness,
            s.criticalFindings, s.highFindings, pendingHeals,
            decodeMap(s.regressionDiffJson), decodeMap(s.telemetryJson),
            failedList, clusters, s.blockedCases
        );
    }

    public CaseEvidenceDto getCaseEvidence(UUID owner, UUID suiteId, String caseId) {
        TestSuite s = owned(owner, suiteId);
        List<FindingDto> allFindings = decodeFindings(s.findingsJson);
        for (SuiteUseCaseGroup g : decodeGroups(s.casesJson)) {
            for (SuiteTestCase tc : g.testCases()) {
                if (Objects.equals(tc.id(), caseId)) {
                    List<FindingDto> caseFindings = allFindings.stream()
                        .filter(f -> Objects.equals(f.caseId(), caseId))
                        .toList();
                    return new CaseEvidenceDto(
                        s.id, tc.id(), tc.name(), tc.status(), tc.targetUrl(),
                        tc.httpMethod(), tc.latencyMs(), tc.failureSummary(),
                        tc.runLog() == null ? List.of() : tc.runLog(),
                        caseFindings, tc.preview(), tc.diagnosis(), tc.playwrightCode()
                    );
                }
            }
        }
        throw ApiException.missing();
    }

    private void persistRunArtifacts(UUID projectId, UUID suiteId, JsonNode event) {
        try {
            if (healRepo != null && event.path("healProposals").isArray()) {
                for (JsonNode hp : event.path("healProposals")) {
                    HealProposal entity = new HealProposal();
                    entity.projectId = projectId;
                    entity.suiteId = suiteId;
                    entity.caseId = hp.path("caseId").asText("UNKNOWN");
                    entity.stepNumber = hp.path("stepNumber").asInt(1);
                    entity.oldStepJson = writeJsonSafe(hp.path("oldStep"));
                    entity.proposedStepJson = writeJsonSafe(hp.path("proposedStep"));
                    entity.reason = hp.path("reason").asText("");
                    entity.confidence = hp.path("confidence").asDouble(0.0);
                    entity.status = "PENDING";
                    healRepo.save(entity);
                }
            }
            if (cacheRepo != null && event.path("cacheUpdates").isArray()) {
                for (JsonNode cu : event.path("cacheUpdates")) {
                    String routeKey = cu.path("routeKey").asText("");
                    String roleName = cu.path("roleName").asText("guest");
                    String intentHash = cu.path("intentHash").asText("");
                    if (routeKey.isBlank() || intentHash.isBlank()) continue;
                    ActionLocatorCacheEntry entry = cacheRepo
                        .findByProjectIdAndRouteKeyAndRoleNameAndIntentHash(projectId, routeKey, roleName, intentHash)
                        .orElseGet(() -> {
                            ActionLocatorCacheEntry n = new ActionLocatorCacheEntry();
                            n.projectId = projectId;
                            n.routeKey = routeKey;
                            n.roleName = roleName;
                            n.intentHash = intentHash;
                            return n;
                        });
                    entry.intentText = cu.path("intentText").asText("");
                    entry.descriptorJson = writeJsonSafe(cu.path("descriptor"));
                    entry.hitCount = cu.path("hitCount").asInt(entry.hitCount);
                    entry.missCount = cu.path("missCount").asInt(entry.missCount);
                    entry.lastVerifiedAt = Instant.now();
                    cacheRepo.save(entry);
                }
            }
            if (knowledgeRepo != null && event.path("memoryCurations").isObject()) {
                JsonNode mc = event.path("memoryCurations");
                for (JsonNode ni : mc.path("newItems")) {
                    ProjectKnowledgeItem item = new ProjectKnowledgeItem();
                    item.projectId = projectId;
                    item.kind = ni.path("kind").asText("PRODUCT_FACT");
                    item.scopePath = ni.path("scopePath").asText("/");
                    item.title = ni.path("title").asText("Fact");
                    item.contentJson = writeJsonSafe(ni.path("content"));
                    item.status = ni.path("status").asText("CANDIDATE");
                    item.trustScore = ni.path("trustScore").asDouble(0.65);
                    item.verifiedCount = ni.path("verifiedCount").asInt(1);
                    item.contradictionCount = ni.path("contradictionCount").asInt(0);
                    item.sourceRunId = suiteId;
                    item.lastVerifiedAt = Instant.now();
                    knowledgeRepo.save(item);
                }
                for (JsonNode up : mc.path("updates")) {
                    String rawId = up.path("id").asText("");
                    if (rawId.isBlank()) continue;
                    try {
                        UUID itemId = UUID.fromString(rawId);
                        knowledgeRepo.findByIdAndProjectId(itemId, projectId).ifPresent(item -> {
                            item.verifiedCount = up.path("verifiedCount").asInt(item.verifiedCount);
                            item.contradictionCount = up.path("contradictionCount").asInt(item.contradictionCount);
                            item.trustScore = up.path("trustScore").asDouble(item.trustScore);
                            String nextSt = up.path("status").asText(item.status);
                            if (Set.of("CANDIDATE", "ACTIVE", "STALE", "RETIRED").contains(nextSt)) {
                                item.status = nextSt;
                            }
                            item.sourceRunId = suiteId;
                            item.lastVerifiedAt = Instant.now();
                            item.updatedAt = Instant.now();
                            knowledgeRepo.save(item);
                        });
                    } catch (IllegalArgumentException ignored) {}
                }
            }
        } catch (Exception ex) {
            log.warn("Could not persist run artifacts for suite {}: {}", suiteId, ex.getMessage());
        }
    }

    private Map<String, Object> knowledgeToAgentMap(ProjectKnowledgeItem k) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", k.id.toString());
        m.put("kind", k.kind);
        m.put("scopePath", k.scopePath);
        m.put("title", k.title);
        m.put("content", decodeMapSafe(k.contentJson));
        m.put("status", k.status);
        m.put("trustScore", k.trustScore);
        m.put("verifiedCount", k.verifiedCount);
        m.put("contradictionCount", k.contradictionCount);
        return m;
    }

    private Map<String, Object> decodeMapSafe(String raw) {
        Map<String, Object> m = decodeMap(raw);
        return m == null ? Map.of() : m;
    }

    private String xmlEsc(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\"", "&quot;").replace("'", "&apos;");
    }

    private TestSuiteSummary summary(TestSuite s) {
        List<FindingDto> fList = decodeFindings(s.findingsJson);
        Map<String, Object> aiRep = decodeMap(s.aiReportJson);
        Integer qScore = (aiRep != null && aiRep.get("qualityScore") instanceof Number n) ? n.intValue() : null;
        String readiness = (aiRep != null && aiRep.get("releaseReadiness") != null) ? String.valueOf(aiRep.get("releaseReadiness")) : null;
        return new TestSuiteSummary(
            s.id, s.name, s.targetUrl, s.totalCases, s.passedCases, s.failedCases, s.runningCases,
            s.lastRunAt, s.updatedAt, s.runStatus, s.loadProbeEnabled, s.loadProbeLevel,
            s.promptScope, s.criticalFindings, s.highFindings, fList.size(),
            s.projectId, qScore, readiness, s.isGateRun, s.blockedCases
        );
    }

    private TestSuiteView view(TestSuite s) {
        return new TestSuiteView(
            s.id, s.name, s.targetUrl, s.planYaml, decodeGroups(s.casesJson),
            s.totalCases, s.passedCases, s.failedCases, s.runningCases, s.lastRunAt, s.createdAt, s.updatedAt,
            s.promptScope, s.runStatus, s.loadProbeEnabled, s.loadProbeLevel,
            decodeFindings(s.findingsJson), decodeBottleneck(s.bottleneckJson), decodeScopeSummary(s.scopeSummaryJson),
            s.projectId, decodeMap(s.aiReportJson), s.isGateRun, decodeMap(s.telemetryJson), decodeMap(s.regressionDiffJson),
            s.blockedCases
        );
    }

    private Map<String, Object> decodeMap(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try { return json.readValue(raw, new TypeReference<Map<String, Object>>() {}); }
        catch (Exception e) { return null; }
    }

    private String writeJsonSafe(Object obj) {
        if (obj == null) return null;
        try { return json.writeValueAsString(obj); }
        catch (Exception e) { return null; }
    }

    private List<FindingDto> decodeFindings(String raw) {
        if (raw == null || raw.isBlank()) return List.of();
        try { return json.readValue(raw, new TypeReference<List<FindingDto>>() {}); }
        catch (Exception e) { return List.of(); }
    }

    private BottleneckReportDto decodeBottleneck(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try { return json.readValue(raw, BottleneckReportDto.class); }
        catch (Exception e) { return null; }
    }

    private SuiteScopeSummaryDto decodeScopeSummary(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try { return json.readValue(raw, SuiteScopeSummaryDto.class); }
        catch (Exception e) { return null; }
    }

    private String encodeGroups(List<SuiteUseCaseGroup> groups) {
        try { return json.writeValueAsString(groups); }
        catch (Exception e) { throw new IllegalStateException(e); }
    }

    private List<SuiteUseCaseGroup> decodeGroups(String raw) {
        try { return json.readValue(raw, new TypeReference<List<SuiteUseCaseGroup>>() {}); }
        catch (Exception e) { return List.of(); }
    }

    private String strVal(Object obj, String fallback) {
        if (obj == null) return fallback;
        String s = String.valueOf(obj).trim();
        return s.isEmpty() ? fallback : s;
    }

    private String extractTitle(String html) {
        if (html == null) return "";
        Matcher m = TITLE_TAG.matcher(html);
        return m.find() ? HTML_STRIP.matcher(m.group(1)).replaceAll("") : "";
    }

    private List<String> extractHeadings(String html) {
        if (html == null) return List.of();
        List<String> list = new ArrayList<>();
        Matcher m = HEADING_TAG.matcher(html);
        while (m.find() && list.size() < 6) {
            String h = cleanText(HTML_STRIP.matcher(m.group(1)).replaceAll(""));
            if (!h.isBlank() && !list.contains(h)) list.add(h);
        }
        return list;
    }

    private String cleanText(String s) {
        if (s == null) return "";
        return s.replaceAll("&nbsp;", " ").replaceAll("&amp;", "&").replaceAll("\\s+", " ").trim();
    }

    private String stripFragment(String url) {
        int idx = url.indexOf('#');
        return idx >= 0 ? url.substring(0, idx) : url;
    }

    private String normalizeUrlKey(String url) {
        String s = stripFragment(url);
        return s.endsWith("/") && s.length() > 10 ? s.substring(0, s.length() - 1) : s;
    }

    private String normalizedPath(URI uri) {
        String p = uri.getPath();
        String q = uri.getRawQuery();
        String base = (p == null || p.isBlank()) ? "/" : p;
        if (base.length() > 1 && base.endsWith("/")) base = base.substring(0, base.length() - 1);
        return (q != null && !q.isBlank()) ? base + "?" + q : base;
    }

    private String safePath(String url) {
        try { return normalizedPath(URI.create(url)); }
        catch (Exception e) { return "/"; }
    }

    private String buildOrigin(URI uri) {
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        int port = uri.getPort();
        return port > 0 ? scheme + "://" + host + ":" + port : scheme + "://" + host;
    }

    private String rootDomain(String host) {
        if (host == null) return "";
        String lower = host.toLowerCase(Locale.ROOT);
        if (lower.startsWith("www.")) return lower.substring(4);
        return lower;
    }

    private boolean isHtml(String ct) {
        return ct != null && ct.toLowerCase(Locale.ROOT).contains("text/html");
    }
}
