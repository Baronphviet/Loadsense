package com.loadsense.core.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.dto.ApiDtos.*;
import com.loadsense.core.entity.ProjectAgentMessage;
import com.loadsense.core.entity.TestProject;
import com.loadsense.core.entity.TestSuite;
import com.loadsense.core.repository.ProjectAgentMessageRepository;
import com.loadsense.core.repository.TestProjectRepository;
import com.loadsense.core.repository.TestSuiteRepository;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.net.URI;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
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
    private final ConcurrentHashMap<UUID, ReentrantLock> projectChatLocks = new ConcurrentHashMap<>();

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
        this.projects = projects;
        this.messages = messages;
        this.suites = suites;
        this.suiteService = suiteService;
        this.vault = vault;
        this.policy = policy;
        this.ai = ai;
        this.json = json;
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
        return detail(projects.save(p), owner);
    }

    @Transactional
    public void delete(UUID owner, UUID projectId) {
        projects.delete(owned(owner, projectId));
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
        msg.cardPayloadJson = writeJsonSafe(Map.of(
            "diff", res.path("diff"),
            "useCases", res.path("useCases"),
            "normalizedSpec", res.path("normalizedSpec"),
            "enableLoadProbe", false,
            "loadProbeLevel", "STANDARD"
        ));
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
        msg.cardPayloadJson = writeJsonSafe(Map.of(
            "diff", res.path("diff"),
            "useCases", res.path("useCases"),
            "normalizedSpec", decodeMap(p.normalizedSpecJson),
            "enableLoadProbe", false,
            "loadProbeLevel", "STANDARD"
        ));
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

        int appliedCount = countCasesInGroups(selectedGroups);
        ProjectAgentMessage msg = new ProjectAgentMessage();
        msg.projectId = p.id;
        msg.sessionId = p.activeSessionId == null ? "session-1" : p.activeSessionId;
        msg.role = "assistant";
        msg.actionType = "PLAN_APPLIED";
        msg.content = req.runImmediately()
            ? String.format("Đã lưu **%d Test Cases** vào tab **Test Cases** và đang khởi chạy phiên kiểm thử trên trình duyệt.", appliedCount)
            : String.format("Đã lưu **%d Test Cases** vào tab **Test Cases**. Bạn có thể chạy bất kỳ lúc nào bằng nút **Chạy Suite** hoặc gõ `/run`.", appliedCount);
        messages.save(msg);

        TestSuiteView startedRun = null;
        if (req.runImmediately()) {
            startedRun = startProjectRun(owner, projectId, new StartProjectRunRequest(null, null, req.enableLoadProbe(), req.resolvedLoadProbeLevel()));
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
        List<Map<String, Object>> baseCases = decodeList(p.committedCasesJson);
        if (baseCases.isEmpty()) {
            baseCases = decodeList(p.proposedPlanJson);
            if (!baseCases.isEmpty()) {
                p.committedCasesJson = p.proposedPlanJson;
                p.proposedPlanJson = "[]";
            }
        }
        List<Map<String, Object>> plan = filterPlanByIds(baseCases, req.caseIds());
        List<AuthRoleInput> authProfiles = vault.decryptAuthRoles(p.authProfilesEnc);
        Map<String, Object> normSpec = decodeMap(p.normalizedSpecJson);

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
            normSpec
        );
        p.onboardingStatus = "READY";
        p.updatedAt = Instant.now();
        projects.save(p);
        return suiteService.startAutonomousSuite(owner, runReq);
    }

    public ProjectAgentChatResponseDto agentChat(UUID owner, UUID projectId, ProjectAgentChatRequestDto req) {
        ReentrantLock lock = projectChatLocks.computeIfAbsent(projectId, k -> new ReentrantLock());
        boolean locked = false;
        try {
            locked = lock.tryLock(2, TimeUnit.SECONDS);
            if (!locked) {
                throw new ApiException(HttpStatus.CONFLICT, "AGENT_BUSY", "Agent đang xử lý yêu cầu trước đó cho dự án này, vui lòng chờ giây lát.");
            }
            return doAgentChat(owner, projectId, req);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "AGENT_INTERRUPTED", "Thao tác với Agent bị gián đoạn");
        } finally {
            if (locked) lock.unlock();
        }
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
        }
        p.updatedAt = Instant.now();
        p = projects.save(p);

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

    private TestProject owned(UUID owner, UUID id) {
        return projects.findByIdAndUserId(id, owner).orElseThrow(ApiException::missing);
    }

    private TestProjectSummary summary(TestProject p, UUID owner) {
        List<TestSuiteSummary> runList = suites.findByProjectIdAndUserIdOrderByUpdatedAtDesc(p.id, owner)
            .stream().map(suiteService::toSummary).toList();
        Integer passRate = null;
        Integer qScore = null;
        if (!runList.isEmpty()) {
            TestSuiteSummary latest = runList.get(0);
            if (latest.totalCases() > 0) {
                passRate = (int) Math.round((latest.passedCases() * 100.0) / latest.totalCases());
            }
            qScore = latest.qualityScore();
        }
        int committedCnt = countCasesInGroups(decodeList(p.committedCasesJson));
        int proposedCnt = countCasesInGroups(decodeList(p.proposedPlanJson));
        return new TestProjectSummary(
            p.id, p.name, p.description, p.baseUrl, p.githubRepoUrl,
            p.githubTokenEnc != null && !p.githubTokenEnc.isBlank(),
            p.docsContext != null && !p.docsContext.isBlank(),
            vault.maskAuthRoles(p.authProfilesEnc).size(),
            p.onboardingStatus, runList.size(), passRate, qScore,
            p.createdAt, p.updatedAt,
            p.projectType == null ? "UI" : p.projectType,
            p.environmentType == null ? "STAGING" : p.environmentType,
            committedCnt,
            proposedCnt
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
            sessionList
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
