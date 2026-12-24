package com.loadsense.core.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.dto.ApiDtos.*;
import com.loadsense.core.entity.ActionLocatorCacheEntry;
import com.loadsense.core.entity.HealProposal;
import com.loadsense.core.entity.ProjectAgentMessage;
import com.loadsense.core.entity.ProjectBugTicket;
import com.loadsense.core.entity.ProjectContextSource;
import com.loadsense.core.entity.ProjectEnvironment;
import com.loadsense.core.entity.ProjectExploration;
import com.loadsense.core.entity.ProjectKnowledgeItem;
import com.loadsense.core.entity.ProjectRequirement;
import com.loadsense.core.entity.ProjectStateGraph;
import com.loadsense.core.entity.TestPlanVersion;
import com.loadsense.core.entity.TestProject;
import com.loadsense.core.entity.TestSuite;
import com.loadsense.core.repository.ActionLocatorCacheRepository;
import com.loadsense.core.repository.HealProposalRepository;
import com.loadsense.core.repository.ProjectAgentMessageRepository;
import com.loadsense.core.repository.ProjectBugTicketRepository;
import com.loadsense.core.repository.ProjectContextSourceRepository;
import com.loadsense.core.repository.ProjectEnvironmentRepository;
import com.loadsense.core.repository.ProjectExplorationRepository;
import com.loadsense.core.repository.ProjectKnowledgeItemRepository;
import com.loadsense.core.repository.ProjectRequirementRepository;
import com.loadsense.core.repository.ProjectStateGraphRepository;
import com.loadsense.core.repository.TestPlanVersionRepository;
import com.loadsense.core.repository.TestProjectRepository;
import com.loadsense.core.repository.TestSuiteRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.net.URI;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.locks.ReentrantLock;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@Service
public class TestProjectService {
    private static final Pattern URL_EXTRACT = Pattern.compile("https?://[^\\s\\)\\]>\"']+", Pattern.CASE_INSENSITIVE);
    private final TestProjectRepository projects;
    private final ProjectAgentMessageRepository messages;
    private final TestSuiteRepository suites;
    private final TestSuiteService suiteService;
    private final SecretVaultService vault;
    private final TargetPolicy policy;
    private final AiClient ai;
    private final ObjectMapper json;
    private final ProjectKnowledgeItemRepository knowledgeRepo;
    private final HealProposalRepository healRepo;
    private final ActionLocatorCacheRepository cacheRepo;
    private final ConcurrentHashMap<UUID, ReentrantLock> projectChatLocks = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<UUID, Thread> activeChatThreads = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<UUID, AtomicBoolean> chatCancelledFlags = new ConcurrentHashMap<>();
    private ProjectEnvironmentRepository envRepo;
    private ProjectContextSourceRepository sourceRepo;
    private ProjectExplorationRepository explorationRepo;
    private ProjectBugTicketRepository bugRepo;
    private ProjectMediaStorageService mediaStorage;
    private GitHubIntegrationService githubIntegration;

    @Autowired(required = false)
    public void setGitHubIntegration(GitHubIntegrationService githubIntegration) { this.githubIntegration = githubIntegration; }
    private ProjectRequirementRepository requirementRepo;
    private ProjectStateGraphRepository stateGraphRepo;
    private TestPlanVersionRepository planVersionRepo;

    @Autowired(required = false)
    public void setRequirementRepository(ProjectRequirementRepository requirementRepo) { this.requirementRepo = requirementRepo; }

    @Autowired(required = false)
    public void setStateGraphRepository(ProjectStateGraphRepository stateGraphRepo) { this.stateGraphRepo = stateGraphRepo; }

    @Autowired(required = false)
    public void setPlanVersionRepository(TestPlanVersionRepository planVersionRepo) { this.planVersionRepo = planVersionRepo; }

    @Autowired(required = false)
    public void setEnvironmentRepository(ProjectEnvironmentRepository envRepo) { this.envRepo = envRepo; }

    @Autowired(required = false)
    public void setContextSourceRepository(ProjectContextSourceRepository sourceRepo) { this.sourceRepo = sourceRepo; }

    @Autowired(required = false)
    public void setExplorationRepository(ProjectExplorationRepository explorationRepo) { this.explorationRepo = explorationRepo; }

    @Autowired(required = false)
    public void setBugTicketRepository(ProjectBugTicketRepository bugRepo) { this.bugRepo = bugRepo; }

    @Autowired(required = false)
    public void setMediaStorage(ProjectMediaStorageService mediaStorage) { this.mediaStorage = mediaStorage; }

    public TestProjectService(
        TestProjectRepository projects,
        ProjectAgentMessageRepository messages,
        TestSuiteRepository suites,
        TestSuiteService suiteService,
        SecretVaultService vault,
        TargetPolicy policy,
        AiClient ai,
        ObjectMapper json
    ) {
        this(projects, messages, suites, suiteService, vault, policy, ai, json, null, null, null);
    }

    @Autowired
    public TestProjectService(
        TestProjectRepository projects,
        ProjectAgentMessageRepository messages,
        TestSuiteRepository suites,
        TestSuiteService suiteService,
        SecretVaultService vault,
        TargetPolicy policy,
        AiClient ai,
        ObjectMapper json,
        ProjectKnowledgeItemRepository knowledgeRepo,
        HealProposalRepository healRepo,
        ActionLocatorCacheRepository cacheRepo
    ) {
        this.projects = projects;
        this.messages = messages;
        this.suites = suites;
        this.suiteService = suiteService;
        this.vault = vault;
        this.policy = policy;
        this.ai = ai;
        this.json = json;
        this.knowledgeRepo = knowledgeRepo;
        this.healRepo = healRepo;
        this.cacheRepo = cacheRepo;
    }

    public List<TestProjectSummary> list(UUID owner) {
        return projects.findByUserIdOrderByUpdatedAtDesc(owner).stream()
            .map(p -> summary(p, owner))
            .toList();
    }

    public TestProjectDetail get(UUID owner, UUID projectId) {
        return detail(owned(owner, projectId), owner);
    }

    public List<ProjectAgentMessageView> getMessages(UUID owner, UUID projectId) {
        TestProject p = owned(owner, projectId);
        String activeSess = (p.activeSessionId == null || p.activeSessionId.isBlank()) ? "session-1" : p.activeSessionId;
        List<ProjectAgentMessage> sessMsgs = messages.findByProjectIdAndSessionIdOrderByCreatedAtAsc(projectId, activeSess);
        if (sessMsgs.isEmpty() && "session-1".equals(activeSess)) {
            sessMsgs = messages.findByProjectIdOrderByCreatedAtAsc(projectId);
        }
        return sessMsgs.stream().map(this::toMessageView).toList();
    }

    @Transactional
    public TestProjectDetail create(UUID owner, CreateProjectRequest req) {
        URI uri = policy.validateEndpointForProbe(req.baseUrl(), "GET", Map.of(), null, owner, true);
        TestProject p = new TestProject();
        p.userId = owner;
        p.name = req.name().trim();
        p.description = req.description() == null ? null : req.description().trim();
        p.baseUrl = uri.toString();
        p.githubRepoUrl = trimOrNull(req.githubRepoUrl());
        p.githubBranch = trimOrNull(req.githubBranch());
        if (req.githubToken() != null && !req.githubToken().isBlank()) {
            p.githubTokenEnc = vault.encryptString(req.githubToken().trim());
        }
        p.docsContext = trimOrNull(req.docsContext());
        if (req.authRoles() != null && !req.authRoles().isEmpty()) {
            p.authProfilesEnc = vault.encryptAuthRoles(req.authRoles());
        }
        p.projectType = (req.projectType() != null && !req.projectType().isBlank()) ? req.projectType().trim().toUpperCase(Locale.ROOT) : "UI";
        p.environmentType = (req.environmentType() != null && !req.environmentType().isBlank()) ? req.environmentType().trim().toUpperCase(Locale.ROOT) : "STAGING";
        p.activeSessionId = "session-1";
        p.onboardingStatus = "DRAFT";
        p.updatedAt = Instant.now();
        TestProject saved = projects.save(p);
        syncDefaultEnvironment(saved);

        ProjectAgentMessage welcome = new ProjectAgentMessage();
        welcome.projectId = saved.id;
        welcome.sessionId = saved.activeSessionId;
        welcome.role = "assistant";
        welcome.actionType = "PROPOSE_SETUP";
        welcome.cardType = "SETUP_PROPOSAL";
        welcome.content = String.format(
            "Đã đề xuất Project **%s** (`%s`, môi trường `%s`). Bạn có thể rà soát ở tab **Thiết lập & Nguồn** bên phải, đính kèm thêm GitHub/PRD/RBAC hoặc bấm **Xác nhận & Khám phá ngay** để Agent kiểm tra ứng dụng và lập Kế hoạch Test Case.",
            saved.name, saved.baseUrl, saved.environmentType
        );
        welcome.cardPayloadJson = writeJsonSafe(Map.of(
            "baseUrl", saved.baseUrl,
            "projectType", saved.projectType,
            "environmentType", saved.environmentType,
            "githubRepoUrl", saved.githubRepoUrl == null ? "" : saved.githubRepoUrl,
            "hasDocs", saved.docsContext != null && !saved.docsContext.isBlank(),
            "roles", vault.decryptAuthRoles(saved.authProfilesEnc).stream().map(AuthRoleInput::roleName).toList(),
            "readyToExplore", true
        ));
        messages.save(welcome);
        return detail(saved, owner);
    }

    @Transactional
    public TestProjectDetail createConversational(UUID owner, ConversationalProjectRequest req) {
        String extractedUrl = trimOrNull(req.baseUrl());
        String promptText = req.prompt() == null ? "" : req.prompt().trim();
        if (extractedUrl == null && !promptText.isBlank()) {
            Matcher m = URL_EXTRACT.matcher(promptText);
            while (m.find()) {
                String candidate = m.group().replaceAll("[.,;!?]+$", "");
                if (!candidate.toLowerCase(Locale.ROOT).contains("github.com/")) {
                    extractedUrl = candidate;
                    break;
                }
            }
        }
        if (extractedUrl == null) {
            return createUrlLessDraft(owner, req, promptText);
        }
        URI uri = policy.validateEndpointForProbe(extractedUrl, "GET", Map.of(), null, owner, true);
        String derivedName = trimOrNull(req.name());
        if (derivedName == null) {
            String host = uri.getHost() == null ? "Project" : uri.getHost();
            derivedName = uri.getPort() > 0 ? (host + ":" + uri.getPort()) : host;
        }
        TestProjectDetail created = create(owner, new CreateProjectRequest(
            derivedName,
            promptText.isBlank() ? null : promptText.substring(0, Math.min(300, promptText.length())),
            uri.toString(),
            req.githubRepoUrl(),
            req.githubBranch(),
            req.githubToken(),
            req.docsContext(),
            req.authRoles(),
            req.authorizedTarget(),
            req.projectType(),
            req.environmentType()
        ));
        if (!promptText.isBlank()) {
            ProjectAgentMessage userOpening = new ProjectAgentMessage();
            userOpening.projectId = created.id();
            userOpening.sessionId = created.activeSessionId();
            userOpening.role = "user";
            userOpening.content = promptText;
            userOpening.createdAt = created.createdAt().minusMillis(10);
            messages.save(userOpening);
        }
        return get(owner, created.id());
    }

    @Transactional
    public TestProjectDetail update(UUID owner, UUID projectId, UpdateProjectRequest req) {
        TestProject p = owned(owner, projectId);
        if (req.name() != null && !req.name().isBlank()) p.name = req.name().trim();
        if (req.description() != null) p.description = trimOrNull(req.description());
        if (req.baseUrl() != null && !req.baseUrl().isBlank()) {
            URI uri = policy.validateEndpointForProbe(req.baseUrl(), "GET", Map.of(), null, owner, true);
            p.baseUrl = uri.toString();
        }
        if (req.projectType() != null && !req.projectType().isBlank()) {
            p.projectType = req.projectType().trim().toUpperCase(Locale.ROOT);
        }
        if (req.environmentType() != null && !req.environmentType().isBlank()) {
            p.environmentType = req.environmentType().trim().toUpperCase(Locale.ROOT);
        }
        if (req.githubRepoUrl() != null) p.githubRepoUrl = trimOrNull(req.githubRepoUrl());
        if (req.githubBranch() != null) p.githubBranch = trimOrNull(req.githubBranch());
        if (req.githubToken() != null && !req.githubToken().isBlank()) {
            p.githubTokenEnc = vault.encryptString(req.githubToken().trim());
        }
        if (req.docsContext() != null) p.docsContext = trimOrNull(req.docsContext());
        if (req.authRoles() != null) {
            p.authProfilesEnc = vault.encryptAuthRoles(mergeAuthRoles(vault.decryptAuthRoles(p.authProfilesEnc), req.authRoles()));
        }
        p.updatedAt = Instant.now();
        TestProject saved = projects.save(p);
        syncDefaultEnvironment(saved);
        return detail(saved, owner);
    }

    @Transactional
    public void delete(UUID owner, UUID projectId) {
        TestProject proj = owned(owner, projectId);
        projects.delete(proj);
        if (mediaStorage != null) {
            mediaStorage.deleteProjectMedia(projectId);
        }
    }

    @Transactional
    public TestProjectDetail analyze(UUID owner, UUID projectId) {
        TestProject p = owned(owner, projectId);
        if (p.baseUrl == null || p.baseUrl.isBlank()) {
            throw ApiException.invalid("Dự án chưa có URL đích. Hãy dán URL vào khung chat hoặc nhập ở tab Thiết lập trước khi khám phá.");
        }
        policy.validateEndpointForProbe(p.baseUrl, "GET", Map.of(), null, owner, true);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("baseUrl", p.baseUrl);
        body.put("githubRepoUrl", p.githubRepoUrl);
        body.put("githubBranch", p.githubBranch);
        String pat = vault.decryptString(p.githubTokenEnc);
        if (pat != null) body.put("githubToken", pat);
        body.put("docsContext", p.docsContext == null ? "" : p.docsContext);
        body.put("allowedHosts", new ArrayList<>(policy.allowedHosts(owner)));

        JsonNode res = ai.call("/agent/projects/crawl-and-analyze", body);
        p.codeSummaryJson = writeJsonSafe(res.path("codeSummary"));
        p.explorationNotesJson = writeJsonSafe(res.path("explorationNotes"));
        List<Map<String, Object>> qs = json.convertValue(res.path("clarificationQuestions"), new TypeReference<>() {});
        List<Map<String, Object>> existingQa = decodeList(p.clarificationQaJson);
        // Store questions snapshot as initial QA state if empty
        if (existingQa.isEmpty() && qs != null) {
            p.clarificationQaJson = writeJsonSafe(qs);
        }
        p.onboardingStatus = "ANALYZED";
        p.updatedAt = Instant.now();
        projects.save(p);

        ProjectAgentMessage msg = new ProjectAgentMessage();
        msg.projectId = p.id;
        msg.role = "assistant";
        msg.actionType = "SETUP_AND_RECON";
        msg.cardType = "CLARIFICATION";
        msg.content = "Đã hoàn tất khám phá website & ngữ cảnh. Bạn hãy làm rõ các câu hỏi bên dưới (hoặc cấu hình tài khoản phân quyền RBAC qua Secret Card) trước khi mình lập Kế hoạch Test Case.";
        msg.cardPayloadJson = writeJsonSafe(Map.of(
            "appOverview", res.path("explorationNotes").path("appOverview").asText(""),
            "detectedRoles", res.path("explorationNotes").path("detectedRoles"),
            "questions", res.path("clarificationQuestions"),
            "codeSummary", res.path("codeSummary")
        ));
        messages.save(msg);
        return detail(p, owner);
    }

    @Transactional
    public TestProjectDetail clarifyAndPlan(UUID owner, UUID projectId, ClarifyProjectRequest req) {
        TestProject p = owned(owner, projectId);
        if (req.authRoles() != null) {
            p.authProfilesEnc = vault.encryptAuthRoles(mergeAuthRoles(vault.decryptAuthRoles(p.authProfilesEnc), req.authRoles()));
        }
        if (req.answers() != null) {
            p.clarificationQaJson = writeJsonSafe(req.answers());
        }
        List<AuthRoleInput> decryptedRoles = vault.decryptAuthRoles(p.authProfilesEnc);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("baseUrl", p.baseUrl);
        body.put("explorationNotes", decodeMap(p.explorationNotesJson));
        body.put("codeSummary", decodeMap(p.codeSummaryJson));
        body.put("docsContext", p.docsContext == null ? "" : p.docsContext);
        body.put("clarificationQa", req.answers() != null ? req.answers() : decodeList(p.clarificationQaJson));
        body.put("authRoles", decryptedRoles);
        body.put("promptScope", req.promptScope() == null ? "" : req.promptScope());
        body.put("previousPlan", decodeList(p.proposedPlanJson));
        if (knowledgeRepo != null) {
            body.put("knowledgeItems", knowledgeRepo.findByProjectIdAndStatusOrderByTrustScoreDesc(p.id, "ACTIVE").stream()
                .map(this::knowledgeToMap).toList());
        }
        body.put("caseRegistry", computeCaseRegistryAndStats(p.id, owner).registry());

        JsonNode res = ai.call("/agent/projects/generate-plan", body);
        p.normalizedSpecJson = writeJsonSafe(res.path("normalizedSpec"));
        p.proposedPlanJson = writeJsonSafe(res.path("useCases"));
        p.onboardingStatus = "PLAN_PROPOSED";
        p.updatedAt = Instant.now();
        projects.save(p);

        ProjectAgentMessage msg = new ProjectAgentMessage();
        msg.projectId = p.id;
        msg.role = "assistant";
        msg.actionType = "EXPLORE_AND_GENERATE_PLAN";
        msg.cardType = "PLAN_DIFF";
        msg.content = "Đã tổng hợp Normalized Spec và đề xuất bộ Test Plan động (" + res.path("diff").path("summaryText").asText("") + "). Bạn có thể tinh chỉnh thêm hoặc bấm Áp dụng & Chạy.";
        Map<String, Object> clarifyPayload = new LinkedHashMap<>();
        clarifyPayload.put("diff", res.path("diff"));
        if (res.hasNonNull("gateReport")) {
            clarifyPayload.put("gateReport", res.path("gateReport"));
        } else if (res.path("diff").hasNonNull("gateReport")) {
            clarifyPayload.put("gateReport", res.path("diff").path("gateReport"));
        }
        clarifyPayload.put("useCases", res.path("useCases"));
        clarifyPayload.put("normalizedSpec", res.path("normalizedSpec"));
        clarifyPayload.put("enableLoadProbe", false);
        clarifyPayload.put("loadProbeLevel", "STANDARD");
        msg.cardPayloadJson = writeJsonSafe(clarifyPayload);
        messages.save(msg);
        return detail(p, owner);
    }

    @Transactional
    public TestProjectDetail refinePlan(UUID owner, UUID projectId, RefinePlanRequest req) {
        TestProject p = owned(owner, projectId);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("baseUrl", p.baseUrl);
        body.put("currentPlan", decodeList(p.proposedPlanJson));
        body.put("normalizedSpec", decodeMap(p.normalizedSpecJson));
        body.put("explorationNotes", decodeMap(p.explorationNotesJson));
        body.put("userFeedback", req.feedback());
        body.put("authRoles", vault.decryptAuthRoles(p.authProfilesEnc));

        JsonNode res = ai.call("/agent/projects/refine-plan", body);
        p.proposedPlanJson = writeJsonSafe(res.path("useCases"));
        p.onboardingStatus = "PLAN_PROPOSED";
        p.updatedAt = Instant.now();
        projects.save(p);

        ProjectAgentMessage msg = new ProjectAgentMessage();
        msg.projectId = p.id;
        msg.role = "assistant";
        msg.actionType = "MODIFY_PLAN_BY_CHAT";
        msg.cardType = "PLAN_DIFF";
        msg.content = res.path("assistantMessage").asText("Đã cập nhật kế hoạch kiểm thử.");
        Map<String, Object> refinePayload = new LinkedHashMap<>();
        refinePayload.put("diff", res.path("diff"));
        if (res.hasNonNull("gateReport")) {
            refinePayload.put("gateReport", res.path("gateReport"));
        } else if (res.path("diff").hasNonNull("gateReport")) {
            refinePayload.put("gateReport", res.path("diff").path("gateReport"));
        }
        refinePayload.put("useCases", res.path("useCases"));
        refinePayload.put("normalizedSpec", decodeMap(p.normalizedSpecJson));
        refinePayload.put("enableLoadProbe", false);
        refinePayload.put("loadProbeLevel", "STANDARD");
        msg.cardPayloadJson = writeJsonSafe(refinePayload);
        messages.save(msg);
        return detail(p, owner);
    }

    @Transactional
    public TestProjectDetail updatePlanDirect(UUID owner, UUID projectId, UpdateProjectPlanRequest req) {
        TestProject p = owned(owner, projectId);
        p.proposedPlanJson = writeJsonSafe(req.useCases() == null ? List.of() : req.useCases());
        if ("DRAFT".equals(p.onboardingStatus) || "ANALYZED".equals(p.onboardingStatus)) {
            p.onboardingStatus = "PLAN_PROPOSED";
        }
        p.updatedAt = Instant.now();
        return detail(projects.save(p), owner);
    }

    @Transactional
    public TestProjectDetail updateCommittedCasesDirect(UUID owner, UUID projectId, UpdateProjectPlanRequest req) {
        TestProject p = owned(owner, projectId);
        p.committedCasesJson = writeJsonSafe(req.useCases() == null ? List.of() : req.useCases());
        p.onboardingStatus = "READY";
        p.updatedAt = Instant.now();
        return detail(projects.save(p), owner);
    }

    @Transactional
    public ApplyPlanResponseDto applyProposedPlan(UUID owner, UUID projectId, ApplyPlanRequest req) {
        TestProject p = owned(owner, projectId);
        List<Map<String, Object>> proposed = decodeList(p.proposedPlanJson);
        List<Map<String, Object>> selectedGroups = filterPlanByIds(proposed, req.selectedCaseIds());
        if (selectedGroups.isEmpty()) {
            throw ApiException.invalid("Vui lòng chọn ít nhất 1 Test Case để áp dụng.");
        }
        p.committedCasesJson = writeJsonSafe(selectedGroups);
        p.proposedPlanJson = "[]";
        p.onboardingStatus = "READY";
        p.updatedAt = Instant.now();
        projects.save(p);
        saveImmutablePlanVersion(p, selectedGroups, "USER_APPROVED");

        int appliedCount = countCasesInGroups(selectedGroups);
        ProjectAgentMessage msg = new ProjectAgentMessage();
        msg.projectId = p.id;
        msg.sessionId = p.activeSessionId == null ? "session-1" : p.activeSessionId;
        msg.role = "assistant";
        msg.actionType = "PLAN_APPLIED";
        msg.content = req.runImmediately()
            ? String.format("Đã lưu **%d Test Cases** vào tab **Test Cases** và đang khởi chạy phiên kiểm thử chức năng trên trình duyệt.", appliedCount)
            : String.format("Đã lưu **%d Test Cases** vào tab **Test Cases**. Bạn có thể chạy bất kỳ lúc nào bằng nút **Chạy Suite** hoặc gõ `/run`.", appliedCount);
        messages.save(msg);

        TestSuiteView startedRun = null;
        if (req.runImmediately()) {
            startedRun = suiteService.startFunctionalSuite(owner, new StartAutonomousSuiteRequest(
                p.baseUrl, p.name, null, true, 60, req.enableLoadProbe(), req.resolvedLoadProbeLevel(),
                p.id, selectedGroups, null, null
            ));
        }
        return new ApplyPlanResponseDto(detail(owned(owner, projectId), owner), startedRun);
    }

    @Transactional
    public TestProjectDetail rejectProposedPlan(UUID owner, UUID projectId, String reason) {
        TestProject p = owned(owner, projectId);
        p.proposedPlanJson = "[]";
        List<Map<String, Object>> committed = decodeList(p.committedCasesJson);
        p.onboardingStatus = committed.isEmpty() ? "ANALYZED" : "READY";
        p.updatedAt = Instant.now();
        projects.save(p);

        String trimmedReason = trimOrNull(reason);
        if (trimmedReason != null) {
            ProjectAgentMessage userMsg = new ProjectAgentMessage();
            userMsg.projectId = p.id;
            userMsg.sessionId = p.activeSessionId == null ? "session-1" : p.activeSessionId;
            userMsg.role = "user";
            userMsg.content = "Từ chối bản đề xuất kế hoạch: " + trimmedReason;
            messages.save(userMsg);
        }

        ProjectAgentMessage msg = new ProjectAgentMessage();
        msg.projectId = p.id;
        msg.sessionId = p.activeSessionId == null ? "session-1" : p.activeSessionId;
        msg.role = "assistant";
        msg.actionType = "PLAN_REJECTED";
        msg.content = "Đã hủy bản đề xuất vừa rồi (bộ Test Cases hiện tại không bị thay đổi). Bạn hãy nhắn rõ thay đổi mong muốn hoặc gõ `/plan` để Agent đề xuất lại nhé.";
        messages.save(msg);
        return detail(p, owner);
    }

    @Transactional
    public TestProjectDetail createSession(UUID owner, UUID projectId) {
        TestProject p = owned(owner, projectId);
        String nextSession = "session-" + UUID.randomUUID().toString().substring(0, 8);
        p.activeSessionId = nextSession;
        p.updatedAt = Instant.now();
        projects.save(p);

        int committedCount = countCasesInGroups(decodeList(p.committedCasesJson));
        ProjectAgentMessage greeting = new ProjectAgentMessage();
        greeting.projectId = p.id;
        greeting.sessionId = nextSession;
        greeting.role = "assistant";
        greeting.actionType = "NEW_SESSION";
        greeting.content = String.format(
            "Đã mở **Phiên Agent mới** cho **%s**. Mọi Ghi chú Khám phá và **%d Test Cases** đã lưu của Project vẫn được giữ nguyên — bạn muốn thêm kịch bản hay kiểm tra gì tiếp theo?",
            p.name, committedCount
        );
        messages.save(greeting);
        return detail(p, owner);
    }

    @Transactional
    public TestProjectDetail switchSession(UUID owner, UUID projectId, String sessionId) {
        TestProject p = owned(owner, projectId);
        p.activeSessionId = (sessionId == null || sessionId.isBlank()) ? "session-1" : sessionId.trim();
        p.updatedAt = Instant.now();
        return detail(projects.save(p), owner);
    }

    public TestSuiteView startProjectRun(UUID owner, UUID projectId, StartProjectRunRequest req) {
        TestProject p = owned(owner, projectId);
        if (p.baseUrl == null || p.baseUrl.isBlank()) {
            throw ApiException.invalid("Dự án chưa có URL đích. Hãy dán URL vào khung chat hoặc nhập ở tab Thiết lập trước khi chạy kiểm thử.");
        }
        List<Map<String, Object>> baseCases;
        boolean useProposedPlan = false;
        if (req.gateRun()) {
            baseCases = decodeList(p.proposedPlanJson);
            if (baseCases.isEmpty()) {
                baseCases = decodeList(p.committedCasesJson);
            }
        } else {
            baseCases = decodeList(p.committedCasesJson);
            if (baseCases.isEmpty()) {
                baseCases = decodeList(p.proposedPlanJson);
                useProposedPlan = !baseCases.isEmpty();
            }
        }
        List<Map<String, Object>> plan = filterPlanByIds(baseCases, req.caseIds());
        if (req.caseIds() != null && !req.caseIds().isEmpty() && plan.isEmpty()) {
            throw ApiException.invalid(req.gateRun()
                ? "Không tìm thấy Test Case đã chọn để chạy thử nháp (Gate Run)."
                : "Các Test Case đã chọn không còn tồn tại. Hãy tải lại danh sách và chọn lại.");
        }
        List<AuthRoleInput> authProfiles = vault.decryptAuthRoles(p.authProfilesEnc);
        Map<String, Object> normSpec = decodeMap(p.normalizedSpecJson);
        UUID latestPlanVersionId = null;
        if (planVersionRepo != null) {
            latestPlanVersionId = planVersionRepo.findFirstByProjectIdOrderByVersionNumberDesc(p.id)
                .map(v -> v.id).orElse(null);
        }
        String reqSnapshot = null;
        if (requirementRepo != null) {
            List<ProjectRequirement> reqs = requirementRepo.findByProjectIdOrderByReqCodeAsc(p.id);
            if (!reqs.isEmpty()) {
                reqSnapshot = writeJsonSafe(reqs.stream().map(this::toRequirementDto).toList());
            }
        }
        String envType = (p.environmentType == null || p.environmentType.isBlank()) ? "STAGING" : p.environmentType.trim().toUpperCase(Locale.ROOT);
        boolean allowMutations = !"PRODUCTION".equals(envType);

        StartAutonomousSuiteRequest runReq = new StartAutonomousSuiteRequest(
            p.baseUrl,
            p.name,
            req.promptScope(),
            true,
            plan.isEmpty() ? 24 : 60,
            req.enableLoadProbe(),
            req.resolvedLoadProbeLevel(),
            p.id,
            plan,
            authProfiles,
            normSpec,
            req.gateRun(),
            envType,
            allowMutations,
            latestPlanVersionId,
            reqSnapshot
        );
        if (!req.gateRun()) {
            if (useProposedPlan) {
                p.committedCasesJson = p.proposedPlanJson;
                p.proposedPlanJson = "[]";
            }
            p.onboardingStatus = "READY";
            p.updatedAt = Instant.now();
            projects.save(p);
        }
        return suiteService.startAutonomousSuite(owner, runReq);
    }

    public ProjectAgentChatResponseDto agentChat(UUID owner, UUID projectId, ProjectAgentChatRequestDto req) {
        ReentrantLock lock = projectChatLocks.computeIfAbsent(projectId, k -> new ReentrantLock());
        boolean locked = false;
        try {
            locked = lock.tryLock(4, TimeUnit.SECONDS);
            if (!locked) {
                throw new ApiException(HttpStatus.CONFLICT, "AGENT_BUSY", "Agent đang xử lý yêu cầu trước đó cho dự án này, vui lòng chờ giây lát.");
            }
            AtomicBoolean cancelFlag = chatCancelledFlags.computeIfAbsent(projectId, k -> new AtomicBoolean(false));
            cancelFlag.set(false);
            activeChatThreads.put(projectId, Thread.currentThread());
            return doAgentChat(owner, projectId, req);
        } catch (ApiException e) {
            AtomicBoolean cancelFlag = chatCancelledFlags.get(projectId);
            if (cancelFlag != null && cancelFlag.get()) {
                Thread.interrupted(); // clear interrupt status before returning
                throw new ApiException(HttpStatus.CONFLICT, "AGENT_CANCELLED", "Đã ngắt lượt xử lý hiện tại.");
            }
            throw e;
        } catch (InterruptedException e) {
            Thread.interrupted();
            throw new ApiException(HttpStatus.CONFLICT, "AGENT_CANCELLED", "Đã ngắt lượt xử lý hiện tại.");
        } finally {
            activeChatThreads.remove(projectId, Thread.currentThread());
            AtomicBoolean cancelFlag = chatCancelledFlags.get(projectId);
            if (cancelFlag != null) cancelFlag.set(false);
            if (locked) lock.unlock();
        }
    }

    public Map<String, Object> cancelAgentChat(UUID owner, UUID projectId) {
        owned(owner, projectId);
        AtomicBoolean cancelFlag = chatCancelledFlags.computeIfAbsent(projectId, k -> new AtomicBoolean(false));
        cancelFlag.set(true);
        Thread active = activeChatThreads.get(projectId);
        boolean interrupted = false;
        if (active != null && active.isAlive()) {
            active.interrupt();
            interrupted = true;
        }
        return Map.of("cancelled", interrupted, "projectId", projectId.toString());
    }

    private ProjectAgentChatResponseDto doAgentChat(UUID owner, UUID projectId, ProjectAgentChatRequestDto req) {
        TestProject p = owned(owner, projectId);
        String activeSess = (p.activeSessionId == null || p.activeSessionId.isBlank()) ? "session-1" : p.activeSessionId;
        ProjectAgentAttachmentsDto att = req.attachments();

        // 1. Apply and encrypt any attached secrets/context immediately BEFORE saving user message
        List<String> safeAttachmentTags = new ArrayList<>();
        Map<String, Object> agentAttachments = new LinkedHashMap<>();
        if (att != null) {
            if (att.targetUrl() != null && !att.targetUrl().isBlank()) {
                URI uri = policy.validateEndpointForProbe(att.targetUrl(), "GET", Map.of(), null, owner, true);
                p.baseUrl = uri.toString();
                agentAttachments.put("targetUrl", p.baseUrl);
                safeAttachmentTags.add("URL: " + p.baseUrl);
            }
            if (att.githubRepoUrl() != null && !att.githubRepoUrl().isBlank()) {
                p.githubRepoUrl = att.githubRepoUrl().trim();
                p.githubBranch = trimOrNull(att.githubBranch());
                agentAttachments.put("githubRepoUrl", p.githubRepoUrl);
                if (p.githubBranch != null) agentAttachments.put("githubBranch", p.githubBranch);
                safeAttachmentTags.add("GitHub: " + p.githubRepoUrl);
            }
            if (att.githubToken() != null && !att.githubToken().isBlank()) {
                p.githubTokenEnc = vault.encryptString(att.githubToken().trim());
                agentAttachments.put("githubToken", att.githubToken().trim());
                safeAttachmentTags.add("Secret Card: GitHub PAT [Đã mã hóa]");
            } else {
                String existingPat = vault.decryptString(p.githubTokenEnc);
                if (existingPat != null) agentAttachments.put("githubToken", existingPat);
            }
            if (att.docsContext() != null && !att.docsContext().isBlank()) {
                p.docsContext = att.docsContext().trim();
                agentAttachments.put("docsContext", p.docsContext);
                safeAttachmentTags.add("Tài liệu PRD/Docs (" + p.docsContext.length() + " ký tự)");
            }
            if (att.authRoles() != null && !att.authRoles().isEmpty()) {
                List<AuthRoleInput> merged = mergeAuthRoles(vault.decryptAuthRoles(p.authProfilesEnc), att.authRoles());
                p.authProfilesEnc = vault.encryptAuthRoles(merged);
                agentAttachments.put("authRoles", merged);
                for (AuthRoleInput r : att.authRoles()) {
                    safeAttachmentTags.add("Secret Card RBAC: " + r.roleName() + " (" + r.username() + ")");
                }
            }
        } else {
            String existingPat = vault.decryptString(p.githubTokenEnc);
            if (existingPat != null) agentAttachments.put("githubToken", existingPat);
        }

        if (githubIntegration != null && p.githubRepoUrl != null && !p.githubRepoUrl.isBlank()) {
            String currentToken = githubIntegration.tokenForProject(owner, p);
            if (currentToken != null && !currentToken.isBlank()) agentAttachments.put("githubToken", currentToken);
        }

        // Handle secret authRoles embedded inside cardAction (e.g. from ClarificationCard submission)
        Map<String, Object> sanitizedCardAction = req.cardAction() == null ? null : new LinkedHashMap<>(req.cardAction());
        if (sanitizedCardAction != null && sanitizedCardAction.get("authRoles") instanceof List<?> rawRoles) {
            List<AuthRoleInput> parsedRoles = json.convertValue(rawRoles, new TypeReference<>() {});
            if (!parsedRoles.isEmpty()) {
                List<AuthRoleInput> merged = mergeAuthRoles(vault.decryptAuthRoles(p.authProfilesEnc), parsedRoles);
                p.authProfilesEnc = vault.encryptAuthRoles(merged);
                for (AuthRoleInput r : parsedRoles) {
                    safeAttachmentTags.add("Secret Card RBAC: " + r.roleName() + " (" + r.username() + ")");
                }
            }
            sanitizedCardAction.remove("authRoles");
        }

        String userText = req.message() == null ? "" : req.message().trim();
        if (userText.isBlank() && !safeAttachmentTags.isEmpty()) {
            userText = "Đã đính kèm: " + String.join(", ", safeAttachmentTags);
        } else if (!safeAttachmentTags.isEmpty()) {
            userText = userText + "\n[" + String.join(" | ", safeAttachmentTags) + "]";
        } else if (userText.isBlank() && sanitizedCardAction != null) {
            userText = "Thao tác trên thẻ: " + sanitizedCardAction.getOrDefault("type", "ACTION");
        }

        ProjectAgentMessage userMsg = new ProjectAgentMessage();
        userMsg.projectId = p.id;
        userMsg.sessionId = activeSess;
        userMsg.role = "user";
        userMsg.content = userText.isBlank() ? "(Không có nội dung)" : userText;
        userMsg = messages.save(userMsg);

        // 2. Build projectState & recent history for Python ProjectAgent
        List<ProjectAgentMessage> historyRows = messages.findByProjectIdAndSessionIdOrderByCreatedAtAsc(p.id, activeSess);
        List<Map<String, Object>> recentMsgs = historyRows.stream()
            .skip(Math.max(0, historyRows.size() - 12))
            .map(m -> Map.<String, Object>of("role", m.role, "content", m.content))
            .toList();

        List<AuthRoleInput> currentDecryptedRoles = vault.decryptAuthRoles(p.authProfilesEnc);
        Map<String, Object> projectState = new LinkedHashMap<>();
        projectState.put("id", p.id.toString());
        projectState.put("name", p.name);
        projectState.put("baseUrl", p.baseUrl);
        projectState.put("projectType", p.projectType == null ? "UI" : p.projectType);
        projectState.put("environmentType", p.environmentType == null ? "STAGING" : p.environmentType);
        projectState.put("githubRepoUrl", p.githubRepoUrl == null ? "" : p.githubRepoUrl);
        projectState.put("githubBranch", p.githubBranch);
        projectState.put("docsContext", p.docsContext == null ? "" : p.docsContext);
        projectState.put("authRoles", currentDecryptedRoles);
        projectState.put("codeSummary", decodeMap(p.codeSummaryJson));
        projectState.put("explorationNotes", decodeMap(p.explorationNotesJson));
        projectState.put("normalizedSpec", decodeMap(p.normalizedSpecJson));
        projectState.put("clarificationQa", decodeList(p.clarificationQaJson));
        projectState.put("proposedPlan", decodeList(p.proposedPlanJson));
        projectState.put("committedCases", decodeList(p.committedCasesJson));
        projectState.put("onboardingStatus", p.onboardingStatus);
        if (knowledgeRepo != null) {
            projectState.put("knowledgeItems", knowledgeRepo.findByProjectIdAndStatusOrderByTrustScoreDesc(p.id, "ACTIVE").stream()
                .map(this::knowledgeToMap).toList());
        }
        projectState.put("caseRegistry", computeCaseRegistryAndStats(p.id, owner).registry());

        List<TestSuite> projectRuns = suites.findByProjectIdAndUserIdOrderByUpdatedAtDesc(p.id, owner);
        Map<String, Object> latestRunMap = null;
        if (!projectRuns.isEmpty()) {
            TestSuiteView latestView = suiteService.toView(projectRuns.get(0));
            latestRunMap = json.convertValue(latestView, new TypeReference<>() {});
        }

        Map<String, Object> aiReq = new LinkedHashMap<>();
        aiReq.put("message", req.message() == null ? "" : req.message().trim());
        aiReq.put("cardAction", sanitizedCardAction);
        aiReq.put("attachments", agentAttachments);
        aiReq.put("projectState", projectState);
        aiReq.put("recentMessages", recentMsgs);
        aiReq.put("latestRun", latestRunMap);
        aiReq.put("allowedHosts", new ArrayList<>(policy.allowedHosts(owner)));

        JsonNode aiRes = ai.call("/agent/projects/chat", aiReq);

        // 3. Persist updated project state fields returned by AI Agent
        JsonNode upd = aiRes.path("updatedState");
        if (upd.isObject()) {
            if (upd.hasNonNull("baseUrl") && !upd.path("baseUrl").asText().isBlank()) {
                String candidateUrl = upd.path("baseUrl").asText().trim();
                if (!candidateUrl.equals(p.baseUrl)) {
                    URI validatedUri = policy.validateEndpointForProbe(candidateUrl, "GET", Map.of(), null, owner, true);
                    p.baseUrl = validatedUri.toString();
                    if (p.name == null || p.name.isBlank() || "Dự án mới".equals(p.name)) {
                        String host = validatedUri.getHost() == null ? "Project" : validatedUri.getHost();
                        p.name = validatedUri.getPort() > 0 ? (host + ":" + validatedUri.getPort()) : host;
                    }
                }
            }
            if (upd.hasNonNull("projectType")) {
                String pt = upd.path("projectType").asText("").trim().toUpperCase(Locale.ROOT);
                if ("UI".equals(pt) || "API".equals(pt)) p.projectType = pt;
            }
            if (upd.hasNonNull("environmentType")) {
                String et = upd.path("environmentType").asText("").trim().toUpperCase(Locale.ROOT);
                if ("STAGING".equals(et) || "PRODUCTION".equals(et)) p.environmentType = et;
            }
            if (upd.hasNonNull("githubRepoUrl")) p.githubRepoUrl = trimOrNull(upd.path("githubRepoUrl").asText());
            if (upd.hasNonNull("codeSummary")) p.codeSummaryJson = writeJsonSafe(upd.path("codeSummary"));
            if (upd.hasNonNull("explorationNotes")) p.explorationNotesJson = writeJsonSafe(upd.path("explorationNotes"));
            if (upd.hasNonNull("clarificationQuestions") && decodeList(p.clarificationQaJson).isEmpty()) {
                p.clarificationQaJson = writeJsonSafe(upd.path("clarificationQuestions"));
            }
            if (upd.hasNonNull("clarificationQa")) p.clarificationQaJson = writeJsonSafe(upd.path("clarificationQa"));
            if (upd.hasNonNull("normalizedSpec")) p.normalizedSpecJson = writeJsonSafe(upd.path("normalizedSpec"));
            if (upd.hasNonNull("proposedPlan")) p.proposedPlanJson = writeJsonSafe(upd.path("proposedPlan"));
            if (upd.hasNonNull("onboardingStatus") && !upd.path("onboardingStatus").asText().isBlank()) {
                p.onboardingStatus = upd.path("onboardingStatus").asText();
            }
            if (upd.hasNonNull("explorationRecord") && upd.path("explorationRecord").isObject()) {
                persistExplorationRecord(p.id, activeSess, upd.path("explorationRecord"), upd.path("explorationNotes"));
            }
            if (upd.hasNonNull("autoRegisteredAccount") && upd.path("autoRegisteredAccount").isObject()) {
                persistAutoRegisteredAccount(p, upd.path("autoRegisteredAccount"));
            }
        }
        p.updatedAt = Instant.now();
        p = projects.save(p);
        syncDefaultEnvironment(p);

        ProjectAgentMessage assistantMsg = new ProjectAgentMessage();
        assistantMsg.projectId = p.id;
        assistantMsg.sessionId = activeSess;
        assistantMsg.role = "assistant";
        assistantMsg.content = aiRes.path("assistantMessage").asText("Đã xử lý yêu cầu.");
        assistantMsg.actionType = aiRes.path("actionType").asText(null);
        assistantMsg.cardType = aiRes.hasNonNull("cardType") ? aiRes.path("cardType").asText(null) : null;
        if (aiRes.hasNonNull("cardPayload")) {
            assistantMsg.cardPayloadJson = writeJsonSafe(aiRes.path("cardPayload"));
        }
        assistantMsg = messages.save(assistantMsg);

        // 4. Trigger autonomous run if requested by Agent tool
        TestSuiteView startedRun = null;
        JsonNode trig = aiRes.path("triggerRun");
        if (trig.isObject()) {
            List<String> caseIds = trig.hasNonNull("caseIds")
                ? json.convertValue(trig.path("caseIds"), new TypeReference<>() {})
                : null;
            boolean enableProbe = trig.path("enableLoadProbe").asBoolean(false);
            String probeLevel = trig.path("loadProbeLevel").asText("STANDARD");
            startedRun = startProjectRun(owner, p.id, new StartProjectRunRequest(null, caseIds, enableProbe, probeLevel));
        }

        return new ProjectAgentChatResponseDto(
            toMessageView(userMsg),
            toMessageView(assistantMsg),
            detail(p, owner),
            startedRun
        );
    }

    private List<Map<String, Object>> filterPlanByIds(List<Map<String, Object>> groups, List<String> caseIds) {
        if (groups == null || groups.isEmpty() || caseIds == null || caseIds.isEmpty()) {
            return groups == null ? List.of() : groups;
        }
        Set<String> keep = new HashSet<>(caseIds);
        List<Map<String, Object>> filtered = new ArrayList<>();
        for (Map<String, Object> grp : groups) {
            Object rawList = grp.get("testCases");
            if (!(rawList instanceof List<?> list)) continue;
            List<Object> keptTcs = new ArrayList<>();
            for (Object item : list) {
                if (item instanceof Map<?, ?> m && keep.contains(String.valueOf(m.get("id")))) {
                    keptTcs.add(item);
                }
            }
            if (!keptTcs.isEmpty()) {
                Map<String, Object> nextGrp = new LinkedHashMap<>(grp);
                nextGrp.put("testCases", keptTcs);
                filtered.add(nextGrp);
            }
        }
        return filtered;
    }

    private List<AuthRoleInput> mergeAuthRoles(List<AuthRoleInput> existing, List<AuthRoleInput> incoming) {
        Map<String, AuthRoleInput> map = new LinkedHashMap<>();
        for (AuthRoleInput r : existing) {
            map.put(r.roleName().trim().toLowerCase(Locale.ROOT), r);
        }
        for (AuthRoleInput r : incoming) {
            String key = r.roleName().trim().toLowerCase(Locale.ROOT);
            AuthRoleInput prev = map.get(key);
            String pwd = (r.password() != null && !r.password().isBlank()) ? r.password() : (prev != null ? prev.password() : "");
            map.put(key, new AuthRoleInput(
                key,
                trimOrNull(r.loginUrl()) != null ? r.loginUrl() : (prev != null ? prev.loginUrl() : null),
                r.username(),
                pwd,
                r.usernameSelector(),
                r.passwordSelector(),
                r.submitSelector()
            ));
        }
        return new ArrayList<>(map.values());
    }

    @Transactional
    public TestProjectDetail deleteAuthRole(UUID owner, UUID projectId, String roleName) {
        TestProject p = owned(owner, projectId);
        List<AuthRoleInput> remaining = vault.decryptAuthRoles(p.authProfilesEnc).stream()
            .filter(r -> !r.roleName().equalsIgnoreCase(roleName))
            .toList();
        p.authProfilesEnc = vault.encryptAuthRoles(remaining);
        p.updatedAt = Instant.now();
        TestProject saved = projects.save(p);
        if (envRepo != null) {
            envRepo.findFirstByProjectIdAndIsDefaultTrue(p.id).ifPresent(env -> {
                env.authAccountsEnc = p.authProfilesEnc;
                envRepo.save(env);
            });
        }
        syncDefaultEnvironment(saved);
        return detail(saved, owner);
    }

    // ---- Milestone 2: Product Knowledge Memory (Memidex) & Heal Proposal Review ----
    public List<KnowledgeItemDto> listKnowledge(UUID owner, UUID projectId) {
        owned(owner, projectId);
        if (knowledgeRepo == null) return List.of();
        return knowledgeRepo.findByProjectIdOrderByUpdatedAtDesc(projectId).stream()
            .map(this::toKnowledgeDto).toList();
    }

    @Transactional
    public KnowledgeItemDto createKnowledge(UUID owner, UUID projectId, CreateKnowledgeItemRequest req) {
        owned(owner, projectId);
        if (knowledgeRepo == null) throw ApiException.invalid("Knowledge store chưa được cấu hình");
        ProjectKnowledgeItem item = new ProjectKnowledgeItem();
        item.projectId = projectId;
        item.kind = (req.kind() == null || req.kind().isBlank()) ? "PRODUCT_FACT" : req.kind().trim().toUpperCase(Locale.ROOT);
        item.scopePath = (req.scopePath() == null || req.scopePath().isBlank()) ? "/" : req.scopePath().trim();
        item.title = req.title().trim();
        item.contentJson = writeJsonSafe(req.content() == null ? Map.of() : req.content());
        item.status = (req.status() == null || req.status().isBlank()) ? "ACTIVE" : req.status().trim().toUpperCase(Locale.ROOT);
        item.trustScore = "ACTIVE".equals(item.status) ? 0.85 : 0.6;
        item.verifiedCount = 1;
        item.lastVerifiedAt = Instant.now();
        item.updatedAt = Instant.now();
        return toKnowledgeDto(knowledgeRepo.save(item));
    }

    @Transactional
    public KnowledgeItemDto updateKnowledge(UUID owner, UUID projectId, UUID itemId, UpdateKnowledgeItemRequest req) {
        owned(owner, projectId);
        if (knowledgeRepo == null) throw ApiException.missing();
        ProjectKnowledgeItem item = knowledgeRepo.findByIdAndProjectId(itemId, projectId).orElseThrow(ApiException::missing);
        if (req.title() != null && !req.title().isBlank()) item.title = req.title().trim();
        if (req.scopePath() != null && !req.scopePath().isBlank()) item.scopePath = req.scopePath().trim();
        if (req.content() != null) item.contentJson = writeJsonSafe(req.content());
        if (req.status() != null && !req.status().isBlank()) {
            item.status = req.status().trim().toUpperCase(Locale.ROOT);
            if ("ACTIVE".equals(item.status) && item.trustScore < 0.7) item.trustScore = 0.8;
        }
        if (req.trustScore() != null) {
            item.trustScore = Math.max(0.0, Math.min(1.0, req.trustScore()));
        }
        item.updatedAt = Instant.now();
        return toKnowledgeDto(knowledgeRepo.save(item));
    }

    @Transactional
    public void deleteKnowledge(UUID owner, UUID projectId, UUID itemId) {
        owned(owner, projectId);
        if (knowledgeRepo == null) throw ApiException.missing();
        ProjectKnowledgeItem item = knowledgeRepo.findByIdAndProjectId(itemId, projectId).orElseThrow(ApiException::missing);
        knowledgeRepo.delete(item);
    }

    public List<HealProposalDto> listHealProposals(UUID owner, UUID projectId, String status) {
        owned(owner, projectId);
        if (healRepo == null) return List.of();
        List<HealProposal> rows = (status != null && !status.isBlank())
            ? healRepo.findByProjectIdAndStatusOrderByCreatedAtDesc(projectId, status.trim().toUpperCase(Locale.ROOT))
            : healRepo.findByProjectIdOrderByCreatedAtDesc(projectId);
        return rows.stream().map(this::toHealDto).toList();
    }

    @Transactional
    public HealProposalDto approveHealProposal(UUID owner, UUID projectId, UUID proposalId) {
        TestProject p = owned(owner, projectId);
        if (healRepo == null) throw ApiException.missing();
        HealProposal hp = healRepo.findByIdAndProjectId(proposalId, projectId).orElseThrow(ApiException::missing);
        if (!"PENDING".equalsIgnoreCase(hp.status)) {
            return toHealDto(hp);
        }
        Map<String, Object> proposedStep = decodeMap(hp.proposedStepJson);

        // Patch committed_cases_json (and proposed_plan_json if present)
        List<Map<String, Object>> committed = new ArrayList<>(decodeList(p.committedCasesJson));
        if (patchStepInGroups(committed, hp.caseId, hp.stepNumber, proposedStep)) {
            p.committedCasesJson = writeJsonSafe(committed);
            p.updatedAt = Instant.now();
            projects.save(p);
        }

        // Upsert verified descriptor into action_locator_cache
        if (cacheRepo != null && proposedStep.get("descriptor") instanceof Map<?, ?> descMap && !descMap.isEmpty()) {
            String targetUrl = resolveCaseTargetUrl(committed, hp.caseId, p.baseUrl);
            String role = resolveCaseRole(committed, hp.caseId);
            String routeKey = normalizeRouteKey(targetUrl);
            String intentText = String.valueOf(proposedStep.getOrDefault("intent", proposedStep.getOrDefault("label", "")));
            String intentHash = computeIntentHash(proposedStep);
            ActionLocatorCacheEntry entry = cacheRepo
                .findByProjectIdAndRouteKeyAndRoleNameAndIntentHash(projectId, routeKey, role, intentHash)
                .orElseGet(() -> {
                    ActionLocatorCacheEntry n = new ActionLocatorCacheEntry();
                    n.projectId = projectId;
                    n.routeKey = routeKey;
                    n.roleName = role;
                    n.intentHash = intentHash;
                    return n;
                });
            entry.intentText = intentText.length() > 200 ? intentText.substring(0, 200) : intentText;
            entry.descriptorJson = writeJsonSafe(descMap);
            entry.lastVerifiedAt = Instant.now();
            cacheRepo.save(entry);
        }

        hp.status = "APPROVED";
        hp.resolvedAt = Instant.now();
        return toHealDto(healRepo.save(hp));
    }

    @Transactional
    public HealProposalDto rejectHealProposal(UUID owner, UUID projectId, UUID proposalId) {
        owned(owner, projectId);
        if (healRepo == null) throw ApiException.missing();
        HealProposal hp = healRepo.findByIdAndProjectId(proposalId, projectId).orElseThrow(ApiException::missing);
        hp.status = "REJECTED";
        hp.resolvedAt = Instant.now();
        return toHealDto(healRepo.save(hp));
    }

    private boolean patchStepInGroups(List<Map<String, Object>> groups, String caseId, int stepNumber, Map<String, Object> proposedStep) {
        if (stepNumber < 1 || proposedStep == null || proposedStep.isEmpty()) return false;
        for (Map<String, Object> grp : groups) {
            Object rawList = grp.get("testCases");
            if (!(rawList instanceof List<?> list)) continue;
            for (Object item : list) {
                if (!(item instanceof Map<?, ?> rawTc)) continue;
                if (!Objects.equals(String.valueOf(rawTc.get("id")), caseId)) continue;
                @SuppressWarnings("unchecked")
                Map<String, Object> tc = (Map<String, Object>) rawTc;
                Object rawSteps = tc.get("actionSteps");
                if (rawSteps instanceof List<?> stepsList && stepsList.size() >= stepNumber) {
                    @SuppressWarnings("unchecked")
                    List<Object> mutableSteps = new ArrayList<>((List<Object>) stepsList);
                    mutableSteps.set(stepNumber - 1, new LinkedHashMap<>(proposedStep));
                    tc.put("actionSteps", mutableSteps);
                    return true;
                }
            }
        }
        return false;
    }

    private String resolveCaseTargetUrl(List<Map<String, Object>> groups, String caseId, String fallback) {
        for (Map<String, Object> grp : groups) {
            if (!(grp.get("testCases") instanceof List<?> list)) continue;
            for (Object item : list) {
                if (item instanceof Map<?, ?> tc && Objects.equals(String.valueOf(tc.get("id")), caseId)) {
                    Object u = tc.get("targetUrl");
                    if (u != null && !String.valueOf(u).isBlank()) return String.valueOf(u);
                }
            }
        }
        return fallback == null ? "/" : fallback;
    }

    private String resolveCaseRole(List<Map<String, Object>> groups, String caseId) {
        for (Map<String, Object> grp : groups) {
            if (!(grp.get("testCases") instanceof List<?> list)) continue;
            for (Object item : list) {
                if (item instanceof Map<?, ?> tc && Objects.equals(String.valueOf(tc.get("id")), caseId)) {
                    Object r = tc.get("role");
                    if (r != null && !String.valueOf(r).isBlank()) return String.valueOf(r).trim().toLowerCase(Locale.ROOT);
                }
            }
        }
        return "guest";
    }

    private String normalizeRouteKey(String rawUrl) {
        try {
            URI u = URI.create(rawUrl);
            if (u.getScheme() != null && u.getAuthority() != null) {
                String path = (u.getPath() == null || u.getPath().isBlank()) ? "/" : u.getPath().replaceAll("/+$", "");
                if (path.isEmpty()) path = "/";
                return u.getScheme().toLowerCase(Locale.ROOT) + "://" + u.getAuthority().toLowerCase(Locale.ROOT) + path;
            }
        } catch (Exception ignored) {}
        return rawUrl == null || rawUrl.isBlank() ? "/" : rawUrl;
    }

    private String computeIntentHash(Map<String, Object> step) {
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> desc = step.get("descriptor") instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
            String joined = String.join("|",
                String.valueOf(step.getOrDefault("kind", "")).toLowerCase(Locale.ROOT).trim(),
                String.valueOf(step.getOrDefault("intent", step.getOrDefault("label", ""))).toLowerCase(Locale.ROOT).trim(),
                String.valueOf(desc.getOrDefault("role", "")).toLowerCase(Locale.ROOT).trim(),
                String.valueOf(desc.getOrDefault("name", desc.getOrDefault("label", ""))).toLowerCase(Locale.ROOT).trim(),
                String.valueOf(step.getOrDefault("fallbackText", "")).toLowerCase(Locale.ROOT).trim(),
                String.valueOf(step.getOrDefault("selector", "")).trim()
            );
            var md = java.security.MessageDigest.getInstance("SHA-256");
            byte[] dig = md.digest(joined.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            return java.util.HexFormat.of().formatHex(dig).substring(0, 16);
        } catch (Exception e) {
            return UUID.randomUUID().toString().substring(0, 16);
        }
    }

    private KnowledgeItemDto toKnowledgeDto(ProjectKnowledgeItem k) {
        return new KnowledgeItemDto(
            k.id, k.projectId, k.kind, k.scopePath, k.title, decodeMap(k.contentJson),
            k.status, k.trustScore, k.verifiedCount, k.contradictionCount,
            k.sourceRunId, k.lastVerifiedAt, k.createdAt, k.updatedAt
        );
    }

    private Map<String, Object> knowledgeToMap(ProjectKnowledgeItem k) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", k.id.toString());
        m.put("kind", k.kind);
        m.put("scopePath", k.scopePath);
        m.put("title", k.title);
        m.put("content", decodeMap(k.contentJson));
        m.put("status", k.status);
        m.put("trustScore", k.trustScore);
        m.put("verifiedCount", k.verifiedCount);
        m.put("contradictionCount", k.contradictionCount);
        return m;
    }

    private HealProposalDto toHealDto(HealProposal h) {
        return new HealProposalDto(
            h.id, h.projectId, h.suiteId, h.caseId, h.stepNumber,
            decodeMap(h.oldStepJson), decodeMap(h.proposedStepJson),
            h.reason, h.confidence, h.status, h.createdAt, h.resolvedAt
        );
    }

    private TestProject owned(UUID owner, UUID id) {
        return projects.findByIdAndUserId(id, owner).orElseThrow(ApiException::missing);
    }

    private TestProjectSummary summary(TestProject p, UUID owner) {
        List<TestSuiteSummary> runList = suites.findByProjectIdAndUserIdOrderByUpdatedAtDesc(p.id, owner)
            .stream().map(suiteService::toSummary).toList();
        List<TestSuiteSummary> outcomeRuns = runList.stream().filter(r -> !r.isGateRun()).toList();
        Integer passRate = null;
        Integer qScore = null;
        if (!outcomeRuns.isEmpty()) {
            TestSuiteSummary latest = outcomeRuns.get(0);
            if (latest.totalCases() > 0) {
                passRate = (int) Math.round((latest.passedCases() * 100.0) / latest.totalCases());
            }
            qScore = latest.qualityScore();
        }
        int committedCnt = countCasesInGroups(decodeList(p.committedCasesJson));
        int proposedCnt = countCasesInGroups(decodeList(p.proposedPlanJson));
        ProjectCaseStatsDto stats = computeCaseRegistryAndStats(p.id, owner).stats();
        return new TestProjectSummary(
            p.id, p.name, p.description, p.baseUrl, p.githubRepoUrl,
            p.githubTokenEnc != null && !p.githubTokenEnc.isBlank(),
            p.docsContext != null && !p.docsContext.isBlank(),
            vault.maskAuthRoles(p.authProfilesEnc).size(),
            p.onboardingStatus, outcomeRuns.size(), passRate, qScore,
            p.createdAt, p.updatedAt,
            p.projectType == null ? "UI" : p.projectType,
            p.environmentType == null ? "STAGING" : p.environmentType,
            committedCnt,
            proposedCnt,
            stats
        );
    }

    private TestProjectDetail detail(TestProject p, UUID owner) {
        String activeSess = (p.activeSessionId == null || p.activeSessionId.isBlank()) ? "session-1" : p.activeSessionId;
        List<TestSuiteSummary> runList = suites.findByProjectIdAndUserIdOrderByUpdatedAtDesc(p.id, owner)
            .stream().map(suiteService::toSummary).toList();
        List<ProjectAgentMessage> allMsgs = messages.findByProjectIdOrderByCreatedAtAsc(p.id);
        List<ProjectAgentMessageView> msgList = allMsgs.stream()
            .filter(m -> activeSess.equals(m.sessionId == null ? "session-1" : m.sessionId))
            .map(this::toMessageView)
            .toList();
        List<ProjectSessionDto> sessionList = buildSessions(allMsgs, activeSess);
        ProjectCaseStatsDto stats = computeCaseRegistryAndStats(p.id, owner).stats();
        return new TestProjectDetail(
            p.id, p.name, p.description, p.baseUrl,
            p.githubRepoUrl, p.githubBranch,
            p.githubTokenEnc != null && !p.githubTokenEnc.isBlank(),
            p.docsContext,
            vault.maskAuthRoles(p.authProfilesEnc),
            decodeMap(p.codeSummaryJson),
            decodeMap(p.explorationNotesJson),
            decodeMap(p.normalizedSpecJson),
            decodeList(p.clarificationQaJson),
            decodeList(p.proposedPlanJson),
            p.onboardingStatus,
            runList,
            msgList,
            p.createdAt,
            p.updatedAt,
            p.projectType == null ? "UI" : p.projectType,
            p.environmentType == null ? "STAGING" : p.environmentType,
            decodeList(p.committedCasesJson),
            activeSess,
            sessionList,
            stats
        );
    }

    private List<ProjectSessionDto> buildSessions(List<ProjectAgentMessage> allMsgs, String activeSess) {
        Map<String, List<ProjectAgentMessage>> grouped = new LinkedHashMap<>();
        for (ProjectAgentMessage m : allMsgs) {
            String sid = (m.sessionId == null || m.sessionId.isBlank()) ? "session-1" : m.sessionId;
            grouped.computeIfAbsent(sid, k -> new ArrayList<>()).add(m);
        }
        if (!grouped.containsKey(activeSess)) {
            grouped.put(activeSess, List.of());
        }
        List<ProjectSessionDto> list = new ArrayList<>();
        int idx = 1;
        for (Map.Entry<String, List<ProjectAgentMessage>> e : grouped.entrySet()) {
            List<ProjectAgentMessage> ms = e.getValue();
            String firstUser = ms.stream()
                .filter(m -> "user".equals(m.role) && m.content != null && !m.content.isBlank())
                .map(m -> m.content.replaceAll("\\s+", " ").trim())
                .findFirst()
                .orElse("Phiên " + idx);
            if (firstUser.length() > 38) firstUser = firstUser.substring(0, 35) + "…";
            Instant lastAt = ms.isEmpty() ? Instant.now() : ms.get(ms.size() - 1).createdAt;
            list.add(new ProjectSessionDto(e.getKey(), firstUser, ms.size(), lastAt));
            idx++;
        }
        return list;
    }

    private int countCasesInGroups(List<Map<String, Object>> groups) {
        int total = 0;
        for (Map<String, Object> grp : groups) {
            if (grp.get("testCases") instanceof List<?> list) total += list.size();
        }
        return total;
    }

    private ProjectAgentMessageView toMessageView(ProjectAgentMessage m) {
        return new ProjectAgentMessageView(
            m.id, m.projectId, m.sessionId == null ? "session-1" : m.sessionId,
            m.role, m.content, m.actionType, m.cardType, decodeMap(m.cardPayloadJson), m.createdAt
        );
    }

    private TestProjectDetail createUrlLessDraft(UUID owner, ConversationalProjectRequest req, String promptText) {
        TestProject p = new TestProject();
        p.userId = owner;
        String derivedName = trimOrNull(req.name());
        p.name = derivedName != null ? derivedName : "Dự án mới";
        p.description = promptText.isBlank() ? null : promptText.substring(0, Math.min(300, promptText.length()));
        p.baseUrl = "";
        p.githubRepoUrl = trimOrNull(req.githubRepoUrl());
        p.githubBranch = trimOrNull(req.githubBranch());
        if (req.githubToken() != null && !req.githubToken().isBlank()) {
            p.githubTokenEnc = vault.encryptString(req.githubToken().trim());
        }
        p.docsContext = trimOrNull(req.docsContext());
        if (req.authRoles() != null && !req.authRoles().isEmpty()) {
            p.authProfilesEnc = vault.encryptAuthRoles(req.authRoles());
        }
        p.projectType = (req.projectType() != null && !req.projectType().isBlank()) ? req.projectType().trim().toUpperCase(Locale.ROOT) : "UI";
        p.environmentType = (req.environmentType() != null && !req.environmentType().isBlank()) ? req.environmentType().trim().toUpperCase(Locale.ROOT) : "STAGING";
        p.activeSessionId = "session-1";
        p.onboardingStatus = "DRAFT";
        p.updatedAt = Instant.now();
        TestProject saved = projects.save(p);
        syncDefaultEnvironment(saved);

        if (!promptText.isBlank()) {
            ProjectAgentMessage userOpening = new ProjectAgentMessage();
            userOpening.projectId = saved.id;
            userOpening.sessionId = saved.activeSessionId;
            userOpening.role = "user";
            userOpening.content = promptText;
            userOpening.createdAt = saved.createdAt.minusMillis(10);
            messages.save(userOpening);
        }

        ProjectAgentMessage welcome = new ProjectAgentMessage();
        welcome.projectId = saved.id;
        welcome.sessionId = saved.activeSessionId;
        welcome.role = "assistant";
        welcome.actionType = "ONBOARDING_GUIDE";
        welcome.cardType = "ONBOARDING_GUIDE";
        welcome.content = String.join("\n",
            "Chào bạn! Mình là **Project Testing Agent** của LoadSense. Hiện dự án đang ở chế độ **Bản nháp (Draft)** — chưa có bất kỳ kiểm thử nào tự động chạy cả.",
            "",
            "Lộ trình 4 bước trước khi kiểm thử:",
            "1. **Thiết lập & Nguồn**: Cung cấp URL ứng dụng (hoặc PRD/GitHub nếu có).",
            "2. **Khám phá ứng dụng**: Agent mở trình duyệt rà soát các màn hình & luồng chính.",
            "3. **Duyệt Kế hoạch Test**: Bạn xem, hỏi làm rõ, chỉnh sửa hoặc bỏ chọn từng Test Case.",
            "4. **Chạy khi bạn xác nhận**: Agent chỉ thực thi và báo cáo khi bạn bấm nút chạy.",
            "",
            "Bạn có thể đọc **Khung Tài liệu** bên phải và hỏi mình bất kỳ điều gì trước khi bắt đầu. Khi sẵn sàng, hãy cho mình biết:",
            "- **URL ứng dụng** cần kiểm thử (Staging/Local hay Production)?",
            "- **Cách đăng nhập** (tài khoản test RBAC nếu có, hoặc trang công khai)?",
            "- **Tài liệu PRD / OpenAPI** hoặc luồng bạn muốn ưu tiên kiểm tra trước?"
        );
        welcome.cardPayloadJson = writeJsonSafe(Map.of(
            "stage", "DRAFT_NO_URL",
            "suggestedPrompts", List.of(
                "Quy trình kiểm thử diễn ra thế nào?",
                "Chạy test có làm thay đổi dữ liệu thật không?",
                "Tôi cần chuẩn bị gì trước khi chạy test?"
            )
        ));
        messages.save(welcome);
        return get(owner, saved.id);
    }

    // ---- Thesis Milestone 1: Environments, Context Sources, Explorations, Case Registry & Auto Sign-Up ----
    private record CaseRegistryResult(List<Map<String, Object>> registry, ProjectCaseStatsDto stats) {}

    private CaseRegistryResult computeCaseRegistryAndStats(UUID projectId, UUID owner) {
        List<TestSuite> runs = suites.findByProjectIdAndUserIdOrderByUpdatedAtDesc(projectId, owner).stream()
            .filter(r -> !r.isGateRun && "COMPLETED".equalsIgnoreCase(r.runStatus))
            .collect(java.util.stream.Collectors.toList());
        Collections.reverse(runs); // oldest -> newest so latest verdict wins
        Map<String, Map<String, Object>> latestById = new LinkedHashMap<>();
        for (TestSuite s : runs) {
            List<Map<String, Object>> groups = decodeList(s.casesJson);
            for (Map<String, Object> grp : groups) {
                if (!(grp.get("testCases") instanceof List<?> list)) continue;
                for (Object raw : list) {
                    if (!(raw instanceof Map<?, ?> rawMap)) continue;
                    @SuppressWarnings("unchecked")
                    Map<String, Object> m = (Map<String, Object>) rawMap;
                    String cid = String.valueOf(m.getOrDefault("id", "")).trim();
                    if (cid.isEmpty()) continue;
                    String st = String.valueOf(m.getOrDefault("status", "")).toUpperCase(Locale.ROOT);
                    if (!Set.of("PASSED", "BLOCKED", "FAILED", "INCONCLUSIVE", "TEST_ERROR", "FLAKY").contains(st)) continue;
                    Map<String, Object> entry = new LinkedHashMap<>();
                    entry.put("id", cid);
                    entry.put("name", String.valueOf(m.getOrDefault("name", cid)));
                    entry.put("targetUrl", String.valueOf(m.getOrDefault("targetUrl", "")));
                    entry.put("status", st);
                    entry.put("testCase", m);
                    latestById.put(cid, entry);
                }
            }
        }
        int passed = 0, blocked = 0, failed = 0;
        for (Map<String, Object> e : latestById.values()) {
            String st = String.valueOf(e.get("status"));
            if ("PASSED".equals(st)) passed++;
            else if ("BLOCKED".equals(st) || "INCONCLUSIVE".equals(st) || "TEST_ERROR".equals(st)) blocked++;
            else if ("FAILED".equals(st) || "FLAKY".equals(st)) failed++;
        }
        return new CaseRegistryResult(
            new ArrayList<>(latestById.values()),
            new ProjectCaseStatsDto(passed, blocked, failed, passed + blocked + failed)
        );
    }

    private void syncDefaultEnvironment(TestProject p) {
        if (envRepo == null || p == null) return;
        ProjectEnvironment env = envRepo.findFirstByProjectIdAndIsDefaultTrue(p.id).orElseGet(() -> {
            ProjectEnvironment n = new ProjectEnvironment();
            n.projectId = p.id;
            n.name = "default";
            n.isDefault = true;
            return n;
        });
        env.baseUrl = p.baseUrl == null ? "" : p.baseUrl;
        env.environmentType = p.environmentType == null ? "STAGING" : p.environmentType;
        if (p.authProfilesEnc != null && !p.authProfilesEnc.isBlank()) {
            env.authAccountsEnc = p.authProfilesEnc;
        }
        env.updatedAt = Instant.now();
        envRepo.save(env);
    }

    private void persistExplorationRecord(UUID projectId, String sessionId, JsonNode rec, JsonNode notes) {
        if (explorationRepo == null || rec == null) return;
        try {
            ProjectExploration exp = new ProjectExploration();
            exp.projectId = projectId;
            exp.sessionId = (sessionId == null || sessionId.isBlank()) ? "session-1" : sessionId;
            exp.targetUrl = rec.path("targetUrl").asText("");
            String rootShot = rec.path("rootScreenshot").asText("");
            if (mediaStorage != null && !rootShot.isBlank()) {
                exp.landingImagePath = mediaStorage.persistDataUrlIfPresent(
                    projectId, "explorations/" + exp.id + "-landing.jpg", rootShot
                );
            }
            List<Map<String, Object>> walkOut = new ArrayList<>();
            if (rec.path("walkthroughSteps").isArray()) {
                int i = 1;
                for (JsonNode st : rec.path("walkthroughSteps")) {
                    Map<String, Object> m = json.convertValue(st, new TypeReference<>() {});
                    Object rawS = m.get("screenshot");
                    if (mediaStorage != null && rawS instanceof String ss && ss.startsWith("data:image/")) {
                        String u = mediaStorage.persistDataUrlIfPresent(
                            projectId, "explorations/" + exp.id + "-walk-" + i + ".jpg", ss
                        );
                        m.put("screenshot", u);
                    }
                    walkOut.add(m);
                    i++;
                }
            }
            exp.walkthroughStepsJson = writeJsonSafe(walkOut);
            exp.aiDocMarkdown = rec.path("aiDocMarkdown").asText("");
            exp.structuredNotesJson = notes != null && notes.isObject() ? writeJsonSafe(notes) : "{}";
            explorationRepo.save(exp);
        } catch (Exception ignored) {}
    }

    private void persistAutoRegisteredAccount(TestProject p, JsonNode acct) {
        if (acct == null || !acct.isObject()) return;
        String user = acct.path("email").asText(acct.path("username").asText(""));
        String pass = acct.path("password").asText("");
        if (user.isBlank() || pass.isBlank()) return;
        String loginUrl = acct.path("loginUrl").asText(p.baseUrl);
        String role = acct.path("roleName").asText("user");
        AuthRoleInput added = new AuthRoleInput(role, loginUrl, user, pass, null, null, null);
        List<AuthRoleInput> merged = mergeAuthRoles(vault.decryptAuthRoles(p.authProfilesEnc), List.of(added));
        p.authProfilesEnc = vault.encryptAuthRoles(merged);
    }

    public List<ProjectEnvironmentDto> listEnvironments(UUID owner, UUID projectId) {
        TestProject p = owned(owner, projectId);
        if (envRepo == null) return List.of();
        List<ProjectEnvironment> list = envRepo.findByProjectIdOrderByIsDefaultDescCreatedAtAsc(projectId);
        if (list.isEmpty()) {
            syncDefaultEnvironment(p);
            list = envRepo.findByProjectIdOrderByIsDefaultDescCreatedAtAsc(projectId);
        }
        return list.stream().map(this::toEnvDto).toList();
    }

    @Transactional
    public ProjectEnvironmentDto createEnvironment(UUID owner, UUID projectId, UpsertEnvironmentRequest req) {
        TestProject p = owned(owner, projectId);
        if (envRepo == null) throw ApiException.invalid("Environment store chưa sẵn sàng");
        ProjectEnvironment env = new ProjectEnvironment();
        env.projectId = projectId;
        env.name = (req.name() == null || req.name().isBlank()) ? "staging" : req.name().trim();
        String urlVal = (req.baseUrl() == null || req.baseUrl().isBlank()) ? p.baseUrl : req.baseUrl().trim();
        if (urlVal != null && !urlVal.isBlank()) {
            env.baseUrl = policy.validateEndpointForProbe(urlVal, "GET", Map.of(), null, owner, true).toString();
        }
        env.environmentType = (req.environmentType() == null || req.environmentType().isBlank()) ? "STAGING" : req.environmentType().trim().toUpperCase(Locale.ROOT);
        env.isDefault = Boolean.TRUE.equals(req.isDefault());
        if (req.authAccounts() != null && !req.authAccounts().isEmpty()) {
            env.authAccountsEnc = vault.encryptAuthRoles(req.authAccounts());
        }
        env.updatedAt = Instant.now();
        return toEnvDto(envRepo.save(env));
    }

    @Transactional
    public ProjectEnvironmentDto updateEnvironment(UUID owner, UUID projectId, UUID envId, UpsertEnvironmentRequest req) {
        TestProject p = owned(owner, projectId);
        if (envRepo == null) throw ApiException.missing();
        ProjectEnvironment env = envRepo.findByIdAndProjectId(envId, projectId).orElseThrow(ApiException::missing);
        if (req.name() != null && !req.name().isBlank()) env.name = req.name().trim();
        if (req.baseUrl() != null && !req.baseUrl().isBlank()) {
            env.baseUrl = policy.validateEndpointForProbe(req.baseUrl(), "GET", Map.of(), null, owner, true).toString();
            if (env.isDefault) p.baseUrl = env.baseUrl;
        }
        if (req.environmentType() != null && !req.environmentType().isBlank()) {
            env.environmentType = req.environmentType().trim().toUpperCase(Locale.ROOT);
        }
        if (req.authAccounts() != null) {
            List<AuthRoleInput> merged = mergeAuthRoles(vault.decryptAuthRoles(env.authAccountsEnc), req.authAccounts());
            env.authAccountsEnc = vault.encryptAuthRoles(merged);
            if (env.isDefault) p.authProfilesEnc = env.authAccountsEnc;
        }
        env.updatedAt = Instant.now();
        if (env.isDefault) {
            p.updatedAt = Instant.now();
            projects.save(p);
        }
        return toEnvDto(envRepo.save(env));
    }

    @Transactional
    public Map<String, Object> autoSignupForEnvironment(UUID owner, UUID projectId, UUID envId) {
        TestProject p = owned(owner, projectId);
        if (envRepo == null) throw ApiException.missing();
        ProjectEnvironment env = envRepo.findByIdAndProjectId(envId, projectId).orElseThrow(ApiException::missing);
        String target = (env.baseUrl == null || env.baseUrl.isBlank()) ? p.baseUrl : env.baseUrl;
        if (target == null || target.isBlank()) {
            throw ApiException.invalid("Môi trường chưa có URL đích để đăng ký tài khoản.");
        }
        JsonNode res = ai.call("/agent/projects/auto-signup", Map.of(
            "targetUrl", target,
            "allowedHosts", new ArrayList<>(policy.allowedHosts(owner))
        ));
        if (res.path("ok").asBoolean(false) && res.path("account").isObject()) {
            JsonNode acct = res.path("account");
            AuthRoleInput added = new AuthRoleInput(
                acct.path("roleName").asText("user"),
                acct.path("loginUrl").asText(target),
                acct.path("email").asText(acct.path("username").asText("")),
                acct.path("password").asText(""),
                null, null, null
            );
            List<AuthRoleInput> merged = mergeAuthRoles(vault.decryptAuthRoles(env.authAccountsEnc), List.of(added));
            env.authAccountsEnc = vault.encryptAuthRoles(merged);
            env.updatedAt = Instant.now();
            envRepo.save(env);
            if (env.isDefault) {
                p.authProfilesEnc = env.authAccountsEnc;
                p.updatedAt = Instant.now();
                projects.save(p);
            }
        }
        return json.convertValue(res, new TypeReference<>() {});
    }

    public TestSuiteView rerunBlockedForEnvironment(UUID owner, UUID projectId, UUID envId) {
        owned(owner, projectId);
        CaseRegistryResult reg = computeCaseRegistryAndStats(projectId, owner);
        List<String> blockedIds = reg.registry().stream()
            .filter(e -> "BLOCKED".equals(e.get("status")))
            .map(e -> String.valueOf(e.get("id")))
            .toList();
        if (blockedIds.isEmpty()) {
            throw ApiException.invalid("Hiện không có Test Case nào ở trạng thái Bị chặn (BLOCKED) để chạy lại.");
        }
        return startProjectRun(owner, projectId, new StartProjectRunRequest(null, blockedIds, false, "STANDARD", false));
    }

    public List<ContextSourceDto> listSources(UUID owner, UUID projectId) {
        owned(owner, projectId);
        if (sourceRepo == null) return List.of();
        return sourceRepo.findByProjectIdOrderByCreatedAtDesc(projectId).stream().map(this::toSourceDto).toList();
    }

    @Transactional
    public ContextSourceDto createSource(UUID owner, UUID projectId, CreateContextSourceRequest req) {
        TestProject p = owned(owner, projectId);
        if (sourceRepo == null) throw ApiException.invalid("Context source store chưa sẵn sàng");
        ProjectContextSource s = new ProjectContextSource();
        s.projectId = projectId;
        s.environmentId = req.environmentId();
        s.sourceType = (req.sourceType() == null || req.sourceType().isBlank()) ? "PRD_DOC" : req.sourceType().trim().toUpperCase(Locale.ROOT);
        s.title = req.title().trim();
        s.repoUrl = trimOrNull(req.repoUrl());
        s.repoBranch = trimOrNull(req.repoBranch());
        if (req.secretToken() != null && !req.secretToken().isBlank()) {
            s.secretTokenEnc = vault.encryptString(req.secretToken().trim());
        }
        s.contentText = trimOrNull(req.contentText());
        s.updatedAt = Instant.now();
        ProjectContextSource saved = sourceRepo.save(s);
        if ("GITHUB_REPO".equals(saved.sourceType) && saved.repoUrl != null) {
            p.githubRepoUrl = saved.repoUrl;
            p.githubBranch = saved.repoBranch;
            if (saved.secretTokenEnc != null) p.githubTokenEnc = saved.secretTokenEnc;
            projects.save(p);
        } else if (("PRD_DOC".equals(saved.sourceType) || "OPENAPI_SPEC".equals(saved.sourceType)) && saved.contentText != null) {
            p.docsContext = (p.docsContext == null || p.docsContext.isBlank())
                ? saved.contentText
                : (p.docsContext + "\n\n---\n# " + saved.title + "\n" + saved.contentText);
            projects.save(p);
        }
        return toSourceDto(saved);
    }

    @Transactional
    public void deleteSource(UUID owner, UUID projectId, UUID sourceId) {
        owned(owner, projectId);
        if (sourceRepo == null) throw ApiException.missing();
        ProjectContextSource s = sourceRepo.findByIdAndProjectId(sourceId, projectId).orElseThrow(ApiException::missing);
        sourceRepo.delete(s);
    }

    public List<ProjectExplorationDto> listExplorations(UUID owner, UUID projectId) {
        owned(owner, projectId);
        if (explorationRepo == null) return List.of();
        return explorationRepo.findByProjectIdOrderByCreatedAtDesc(projectId).stream().map(this::toExplorationDto).toList();
    }

    // ---- Manual Bug Tickets CRUD (scoped per Project; NEVER auto-created on runs) ----
    public List<BugTicketDto> listBugTickets(UUID owner, UUID projectId, String statusFilter, String severityFilter) {
        owned(owner, projectId);
        if (bugRepo == null) return List.of();
        String sf = statusFilter == null ? "" : statusFilter.trim().toUpperCase(Locale.ROOT);
        String sv = severityFilter == null ? "" : severityFilter.trim().toUpperCase(Locale.ROOT);
        return bugRepo.findByProjectIdOrderByCreatedAtDesc(projectId).stream()
            .filter(b -> sf.isBlank() || "ALL".equals(sf) || sf.equalsIgnoreCase(b.status))
            .filter(b -> sv.isBlank() || "ALL".equals(sv) || sv.equalsIgnoreCase(b.severity))
            .map(this::toBugDto)
            .toList();
    }

    @Transactional
    public BugTicketDto createBugTicket(UUID owner, UUID projectId, CreateBugTicketRequest req) {
        TestProject p = owned(owner, projectId);
        if (bugRepo == null) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BUG_STORE_UNAVAILABLE", "Chưa sẵn sàng kho Bug Tickets");
        String fp = trimOrNull(req.fingerprint());
        if (fp != null) {
            Optional<ProjectBugTicket> existing = bugRepo.findFirstByProjectIdAndFingerprint(projectId, fp);
            if (existing.isPresent() && ("OPEN".equalsIgnoreCase(existing.get().status) || "IN_PROGRESS".equalsIgnoreCase(existing.get().status))) {
                ProjectBugTicket b = existing.get();
                if (req.suiteId() != null) b.suiteId = req.suiteId();
                if (req.title() != null && !req.title().isBlank()) b.title = req.title().trim();
                if (req.severity() != null && !req.severity().isBlank()) b.severity = req.severity().trim().toUpperCase(Locale.ROOT);
                if (req.rootCause() != null && !req.rootCause().isBlank()) b.rootCause = req.rootCause();
                if (req.proposedFix() != null && !req.proposedFix().isBlank()) b.proposedFix = req.proposedFix();
                if (req.fixPrompt() != null && !req.fixPrompt().isBlank()) b.fixPrompt = req.fixPrompt();
                if (req.actualResult() != null && !req.actualResult().isBlank()) b.actualResult = req.actualResult();
                if (req.stepsToReproduce() != null && !req.stepsToReproduce().isEmpty()) b.stepsToReproduceJson = writeJsonSafe(req.stepsToReproduce());
                if (req.evidenceFrames() != null && !req.evidenceFrames().isEmpty()) b.evidenceFramesJson = writeJsonSafe(req.evidenceFrames());
                b.updatedAt = Instant.now();
                return toBugDto(bugRepo.save(b));
            }
        }
        int nextSeq = (int) bugRepo.countByProjectId(projectId) + 1;
        String code = String.format("BUG-%03d", nextSeq);
        List<ProjectBugTicket> current = bugRepo.findByProjectIdOrderByCreatedAtDesc(projectId);
        Set<String> usedCodes = new HashSet<>();
        for (ProjectBugTicket t : current) usedCodes.add(t.ticketCode);
        while (usedCodes.contains(code)) {
            nextSeq++;
            code = String.format("BUG-%03d", nextSeq);
        }

        ProjectBugTicket b = new ProjectBugTicket();
        b.projectId = projectId;
        b.ticketCode = code;
        b.suiteId = req.suiteId();
        b.caseId = req.caseId().trim();
        b.caseName = trimOrNull(req.caseName());
        b.title = req.title().trim();
        b.severity = (req.severity() == null || req.severity().isBlank()) ? "HIGH" : req.severity().trim().toUpperCase(Locale.ROOT);
        b.status = "OPEN";
        b.environmentName = trimOrNull(req.environmentName()) != null ? req.environmentName().trim() : (p.environmentType != null ? p.environmentType : "default");
        b.targetUrl = trimOrNull(req.targetUrl()) != null ? req.targetUrl().trim() : p.baseUrl;
        b.rootCause = req.rootCause();
        b.proposedFix = req.proposedFix();
        b.fixPrompt = req.fixPrompt();
        b.stepsToReproduceJson = writeJsonSafe(req.stepsToReproduce() == null ? List.of() : req.stepsToReproduce());
        b.expectedResult = req.expectedResult();
        b.actualResult = req.actualResult();
        b.evidenceFramesJson = writeJsonSafe(req.evidenceFrames() == null ? List.of() : req.evidenceFrames());
        b.fingerprint = fp;
        b.createdAt = Instant.now();
        b.updatedAt = Instant.now();
        return toBugDto(bugRepo.save(b));
    }

    @Transactional
    public BugTicketDto updateBugTicket(UUID owner, UUID projectId, UUID bugId, UpdateBugTicketRequest req) {
        owned(owner, projectId);
        if (bugRepo == null) throw ApiException.missing();
        ProjectBugTicket b = bugRepo.findByIdAndProjectId(bugId, projectId).orElseThrow(ApiException::missing);
        if (req.status() != null && !req.status().isBlank()) b.status = req.status().trim().toUpperCase(Locale.ROOT);
        if (req.severity() != null && !req.severity().isBlank()) b.severity = req.severity().trim().toUpperCase(Locale.ROOT);
        if (req.title() != null && !req.title().isBlank()) b.title = req.title().trim();
        if (req.rootCause() != null) b.rootCause = req.rootCause();
        if (req.proposedFix() != null) b.proposedFix = req.proposedFix();
        if (req.fixPrompt() != null) b.fixPrompt = req.fixPrompt();
        b.updatedAt = Instant.now();
        return toBugDto(bugRepo.save(b));
    }

    @Transactional
    public void deleteBugTicket(UUID owner, UUID projectId, UUID bugId) {
        owned(owner, projectId);
        if (bugRepo == null) throw ApiException.missing();
        ProjectBugTicket b = bugRepo.findByIdAndProjectId(bugId, projectId).orElseThrow(ApiException::missing);
        bugRepo.delete(b);
    }

    private BugTicketDto toBugDto(ProjectBugTicket b) {
        return new BugTicketDto(
            b.id, b.projectId, b.ticketCode, b.suiteId, b.caseId, b.caseName,
            b.title, b.severity, b.status, b.environmentName, b.targetUrl,
            b.rootCause, b.proposedFix, b.fixPrompt,
            decodeStringList(b.stepsToReproduceJson),
            b.expectedResult, b.actualResult,
            decodeStringList(b.evidenceFramesJson),
            b.fingerprint, b.createdAt, b.updatedAt
        );
    }

    private List<String> decodeStringList(String raw) {
        if (raw == null || raw.isBlank()) return List.of();
        try { return json.readValue(raw, new TypeReference<List<String>>() {}); }
        catch (Exception e) { return List.of(); }
    }

    private ProjectEnvironmentDto toEnvDto(ProjectEnvironment e) {
        return new ProjectEnvironmentDto(
            e.id, e.projectId, e.name, e.baseUrl, e.environmentType,
            vault.maskAuthRoles(e.authAccountsEnc), e.lastBlockedSigninCount, e.isDefault,
            e.createdAt, e.updatedAt
        );
    }

    private ContextSourceDto toSourceDto(ProjectContextSource s) {
        String preview = s.contentText == null ? "" : (s.contentText.length() > 160 ? s.contentText.substring(0, 160) + "…" : s.contentText);
        return new ContextSourceDto(
            s.id, s.projectId, s.environmentId, s.sourceType, s.title, s.repoUrl, s.repoBranch,
            s.secretTokenEnc != null && !s.secretTokenEnc.isBlank(),
            s.contentText == null ? 0 : s.contentText.length(),
            preview, decodeMap(s.metadataJson), s.createdAt, s.updatedAt
        );
    }

    private ProjectExplorationDto toExplorationDto(ProjectExploration e) {
        return new ProjectExplorationDto(
            e.id, e.projectId, e.sessionId, e.environmentId, e.targetUrl,
            e.landingImagePath, decodeList(e.walkthroughStepsJson), e.aiDocMarkdown,
            decodeMap(e.structuredNotesJson), e.createdAt
        );
    }

    // ---- Loadsense V2: Requirements, State Graphs & Immutable Plan Versions ----

    @Transactional
    public List<ProjectRequirementDto> extractRequirements(UUID owner, UUID projectId) {
        TestProject p = owned(owner, projectId);
        if (requirementRepo == null) throw ApiException.missing();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("docsContext", p.docsContext == null ? "" : p.docsContext);
        body.put("codeSummary", decodeMap(p.codeSummaryJson));
        body.put("authRoles", vault.decryptAuthRoles(p.authProfilesEnc));
        if (stateGraphRepo != null) {
            stateGraphRepo.findFirstByProjectIdOrderByCreatedAtDesc(p.id)
                .ifPresent(sg -> body.put("stateGraph", Map.of(
                    "states", decodeList(sg.statesJson),
                    "transitions", decodeList(sg.transitionsJson),
                    "unreachableAreas", decodeList(sg.unreachableJson)
                )));
        }
        JsonNode res = ai.call("/agent/v2/requirements/extract", body);
        List<ProjectRequirementDto> saved = new ArrayList<>();
        for (JsonNode rn : res.path("requirements")) {
            String code = rn.path("reqCode").asText("").trim().toUpperCase(Locale.ROOT);
            if (code.isBlank()) continue;
            ProjectRequirement entity = requirementRepo.findByProjectIdAndReqCode(p.id, code)
                .orElseGet(ProjectRequirement::new);
            entity.projectId = p.id;
            entity.reqCode = code;
            entity.title = rn.path("title").asText(code);
            entity.description = rn.path("description").asText("");
            entity.sourceCitation = rn.path("sourceCitation").asText("PRD");
            entity.originType = rn.path("originType").asText("SPECIFIED").toUpperCase(Locale.ROOT);
            entity.rolesJson = writeJsonSafe(rn.path("roles"));
            entity.businessRulesJson = writeJsonSafe(rn.path("businessRules"));
            entity.acceptanceCriteriaJson = writeJsonSafe(rn.path("acceptanceCriteria"));
            entity.endpointsJson = writeJsonSafe(rn.path("endpoints"));
            entity.priority = rn.path("priority").asText("MEDIUM").toUpperCase(Locale.ROOT);
            entity.confirmationStatus = rn.path("confirmationStatus").asText("DRAFT").toUpperCase(Locale.ROOT);
            entity.openQuestionsJson = writeJsonSafe(rn.path("openQuestions"));
            entity.version = (entity.createdAt == null ? 1 : entity.version + (entity.updatedAt == null ? 0 : 1));
            entity.updatedAt = Instant.now();
            saved.add(toRequirementDto(requirementRepo.save(entity)));
        }
        return saved;
    }

    public List<ProjectRequirementDto> listRequirements(UUID owner, UUID projectId) {
        owned(owner, projectId);
        if (requirementRepo == null) return List.of();
        return requirementRepo.findByProjectIdOrderByReqCodeAsc(projectId).stream()
            .map(this::toRequirementDto).toList();
    }

    @Transactional
    public ProjectRequirementDto upsertRequirement(UUID owner, UUID projectId, String reqCode, UpsertRequirementRequest req) {
        owned(owner, projectId);
        if (requirementRepo == null) throw ApiException.missing();
        String code = reqCode.trim().toUpperCase(Locale.ROOT);
        ProjectRequirement entity = requirementRepo.findByProjectIdAndReqCode(projectId, code)
            .orElseGet(() -> {
                ProjectRequirement r = new ProjectRequirement();
                r.projectId = projectId;
                r.reqCode = code;
                r.title = (req.title() == null || req.title().isBlank()) ? code : req.title().trim();
                return r;
            });
        if (req.title() != null && !req.title().isBlank()) entity.title = req.title().trim();
        if (req.description() != null) entity.description = req.description();
        if (req.sourceCitation() != null) entity.sourceCitation = req.sourceCitation();
        if (req.originType() != null && !req.originType().isBlank()) entity.originType = req.originType().toUpperCase(Locale.ROOT);
        if (req.roles() != null) entity.rolesJson = writeJsonSafe(req.roles());
        if (req.businessRules() != null) entity.businessRulesJson = writeJsonSafe(req.businessRules());
        if (req.acceptanceCriteria() != null) entity.acceptanceCriteriaJson = writeJsonSafe(req.acceptanceCriteria());
        if (req.endpoints() != null) entity.endpointsJson = writeJsonSafe(req.endpoints());
        if (req.priority() != null && !req.priority().isBlank()) entity.priority = req.priority().toUpperCase(Locale.ROOT);
        if (req.confirmationStatus() != null && !req.confirmationStatus().isBlank()) entity.confirmationStatus = req.confirmationStatus().toUpperCase(Locale.ROOT);
        if (req.openQuestions() != null) entity.openQuestionsJson = writeJsonSafe(req.openQuestions());
        entity.version += 1;
        entity.updatedAt = Instant.now();
        return toRequirementDto(requirementRepo.save(entity));
    }

    @Transactional
    public ProjectStateGraphDto exploreV2(UUID owner, UUID projectId) {
        TestProject p = owned(owner, projectId);
        if (stateGraphRepo == null) throw ApiException.missing();
        if (p.baseUrl == null || p.baseUrl.isBlank()) {
            throw ApiException.invalid("Dự án chưa có URL đích để khám phá.");
        }
        policy.validateEndpointForProbe(p.baseUrl, "GET", Map.of(), null, owner, true);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("baseUrl", p.baseUrl);
        body.put("allowedHosts", new ArrayList<>(policy.allowedHosts(owner)));
        body.put("authProfiles", vault.decryptAuthRoles(p.authProfilesEnc));
        body.put("maxStepsPerRole", 8);
        String envType = (p.environmentType == null || p.environmentType.isBlank()) ? "STAGING" : p.environmentType;
        body.put("environmentType", envType);
        body.put("allowMutations", !"PRODUCTION".equalsIgnoreCase(envType));

        JsonNode res = ai.call("/agent/v2/explore", body);
        ProjectStateGraph sg = new ProjectStateGraph();
        sg.projectId = p.id;
        sg.explorationMode = res.path("explorationMode").asText("DETERMINISTIC_MULTI_ROLE");
        sg.baseUrl = p.baseUrl;
        sg.rolesExploredJson = writeJsonSafe(res.path("rolesExplored"));
        sg.failedRolesJson = writeJsonSafe(res.path("failedRoles"));
        sg.statesJson = writeJsonSafe(res.path("states"));
        sg.transitionsJson = writeJsonSafe(res.path("transitions"));
        sg.unreachableJson = writeJsonSafe(res.path("unreachableAreas"));
        sg.discoveredFeaturesJson = writeJsonSafe(res.path("discoveredFeatures"));
        sg.createdAt = Instant.now();
        return toStateGraphDto(stateGraphRepo.save(sg));
    }

    public ProjectStateGraphDto getLatestStateGraph(UUID owner, UUID projectId) {
        owned(owner, projectId);
        if (stateGraphRepo == null) return null;
        return stateGraphRepo.findFirstByProjectIdOrderByCreatedAtDesc(projectId)
            .map(this::toStateGraphDto).orElse(null);
    }

    public List<TestPlanVersionDto> listPlanVersions(UUID owner, UUID projectId) {
        owned(owner, projectId);
        if (planVersionRepo == null) return List.of();
        return planVersionRepo.findByProjectIdOrderByVersionNumberDesc(projectId).stream()
            .map(this::toPlanVersionDto).toList();
    }

    private void saveImmutablePlanVersion(TestProject p, List<Map<String, Object>> casesSnapshot, String source) {
        if (planVersionRepo == null) return;
        int nextVer = planVersionRepo.findFirstByProjectIdOrderByVersionNumberDesc(p.id)
            .map(v -> v.versionNumber + 1).orElse(1);
        TestPlanVersion ver = new TestPlanVersion();
        ver.projectId = p.id;
        ver.versionNumber = nextVer;
        ver.planSource = source;
        ver.testPlanJson = p.normalizedSpecJson;
        if (requirementRepo != null) {
            List<ProjectRequirementDto> reqs = requirementRepo.findByProjectIdOrderByReqCodeAsc(p.id)
                .stream().map(this::toRequirementDto).toList();
            ver.requirementsSnapshotJson = writeJsonSafe(reqs);
        }
        ver.casesSnapshotJson = writeJsonSafe(casesSnapshot == null ? List.of() : casesSnapshot);
        ver.createdAt = Instant.now();
        planVersionRepo.save(ver);
    }

    private ProjectRequirementDto toRequirementDto(ProjectRequirement r) {
        return new ProjectRequirementDto(
            r.id, r.projectId, r.reqCode, r.title, r.description, r.sourceCitation, r.originType,
            decodeStringList(r.rolesJson), decodeStringList(r.businessRulesJson),
            decodeStringList(r.acceptanceCriteriaJson), decodeStringList(r.endpointsJson),
            r.priority, r.confirmationStatus, decodeStringList(r.openQuestionsJson),
            r.version, r.createdAt, r.updatedAt
        );
    }

    private ProjectStateGraphDto toStateGraphDto(ProjectStateGraph sg) {
        return new ProjectStateGraphDto(
            sg.id, sg.projectId, sg.explorationMode, sg.baseUrl,
            decodeStringList(sg.rolesExploredJson), decodeStringList(sg.failedRolesJson),
            decodeList(sg.statesJson), decodeList(sg.transitionsJson),
            decodeList(sg.unreachableJson), decodeList(sg.discoveredFeaturesJson),
            sg.createdAt
        );
    }

    private TestPlanVersionDto toPlanVersionDto(TestPlanVersion v) {
        return new TestPlanVersionDto(
            v.id, v.projectId, v.versionNumber, v.appVersionTag, v.planSource,
            decodeMap(v.testPlanJson), decodeList(v.requirementsSnapshotJson),
            decodeList(v.casesSnapshotJson), v.createdAt
        );
    }

    private String trimOrNull(String val) {
        if (val == null) return null;
        String t = val.trim();
        return t.isEmpty() ? null : t;
    }

    private String writeJsonSafe(Object obj) {
        if (obj == null) return null;
        try { return json.writeValueAsString(obj); }
        catch (Exception e) { return null; }
    }

    private Map<String, Object> decodeMap(String raw) {
        if (raw == null || raw.isBlank()) return Map.of();
        try { return json.readValue(raw, new TypeReference<Map<String, Object>>() {}); }
        catch (Exception e) { return Map.of(); }
    }

    private List<Map<String, Object>> decodeList(String raw) {
        if (raw == null || raw.isBlank()) return List.of();
        try { return json.readValue(raw, new TypeReference<List<Map<String, Object>>>() {}); }
        catch (Exception e) { return List.of(); }
    }
}
