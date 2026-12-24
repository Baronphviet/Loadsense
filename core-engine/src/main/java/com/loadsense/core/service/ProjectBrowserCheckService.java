package com.loadsense.core.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.dto.BrowserCheckDtos.*;
import com.loadsense.core.entity.ProjectBrowserCaseRevision;
import com.loadsense.core.entity.ProjectBrowserContext;
import com.loadsense.core.entity.ProjectBrowserRun;
import com.loadsense.core.entity.TestProject;
import com.loadsense.core.repository.ProjectBrowserCaseRevisionRepository;
import com.loadsense.core.repository.ProjectBrowserContextRepository;
import com.loadsense.core.repository.ProjectBrowserRunRepository;
import com.loadsense.core.repository.TestProjectRepository;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;

@Service
public class ProjectBrowserCheckService {
    private static final Duration BROWSER_TIMEOUT = Duration.ofSeconds(40);
    private final TestProjectRepository projects;
    private final ProjectBrowserContextRepository contexts;
    private final ProjectBrowserCaseRevisionRepository revisions;
    private final ProjectBrowserRunRepository runs;
    private final ProjectMediaStorageService media;
    private final TargetPolicy targets;
    private final AiClient browser;
    private final RateLimiter browserLimiter = new RateLimiter(12, 60);

    public ProjectBrowserCheckService(TestProjectRepository projects, ProjectBrowserContextRepository contexts,
                                      ProjectBrowserCaseRevisionRepository revisions, ProjectBrowserRunRepository runs,
                                      ProjectMediaStorageService media, TargetPolicy targets, AiClient browser) {
        this.projects = projects;
        this.contexts = contexts;
        this.revisions = revisions;
        this.runs = runs;
        this.media = media;
        this.targets = targets;
        this.browser = browser;
    }

    @Transactional(readOnly = true)
    public Workspace workspace(UUID owner, UUID projectId) {
        project(owner, projectId);
        return new Workspace(
            contexts.findTop20ByProjectIdOrderByCapturedAtDescIdDesc(projectId).stream().map(this::view).toList(),
            revisions.findTop30ByProjectIdOrderByCreatedAtDescIdDesc(projectId).stream().map(this::view).toList()
        );
    }

    public Context capture(UUID owner, UUID projectId) {
        TestProject project = project(owner, projectId);
        String url = validateTarget(owner, project, project.baseUrl);
        browserLimiter.checkOrThrow(owner.toString(), "BROWSER_RATE_LIMITED", "Bạn đã đạt giới hạn kiểm thử trình duyệt.");
        JsonNode result = browser.call("/browser-checks/capture", Map.of("url", url), BROWSER_TIMEOUT);
        int status = result.path("httpStatus").asInt();
        if (status < 200 || status >= 300) {
            throw ApiException.invalid("Chỉ có thể ghi nhận Context từ trang truy cập được (HTTP " + status + ").");
        }

        ProjectBrowserContext context = new ProjectBrowserContext();
        context.projectId = projectId;
        context.url = url;
        context.title = result.path("title").asText();
        context.observedText = result.path("observedText").asText();
        context.httpStatus = status;
        context.screenshotPath = saveScreenshot(projectId, "contexts", context.id, result);
        return view(contexts.save(context));
    }

    public Context context(UUID owner, UUID projectId, UUID contextId) {
        project(owner, projectId);
        return view(contexts.findByIdAndProjectId(contextId, projectId).orElseThrow(ApiException::missing));
    }

    @Transactional
    public Revision create(UUID owner, UUID projectId, CreateRevision input) {
        project(owner, projectId);
        ProjectBrowserCaseRevision revision = new ProjectBrowserCaseRevision();
        revision.projectId = projectId;
        revision.caseId = input.previousRevisionId() == null ? UUID.randomUUID() :
            revisions.findByIdAndProjectId(input.previousRevisionId(), projectId).orElseThrow(ApiException::missing).caseId;
        revision.context = contexts.findByIdAndProjectId(input.contextId(), projectId).orElseThrow(ApiException::missing);
        revision.name = input.name().strip();
        revision.expectedText = input.expectedText().strip();
        return view(revisions.save(revision));
    }

    @Transactional
    public Revision approve(UUID owner, UUID projectId, UUID revisionId) {
        project(owner, projectId);
        ProjectBrowserCaseRevision revision = revisions.lockRevision(revisionId, projectId).orElseThrow(ApiException::missing);
        if (revision.approvedAt == null) revision.approvedAt = Instant.now();
        return view(revision);
    }

    @Transactional(readOnly = true)
    public History history(UUID owner, UUID projectId, int page) {
        project(owner, projectId);
        var slice = runs.findByProjectIdOrderByStartedAtDescIdDesc(projectId, PageRequest.of(page, 20));
        return new History(slice.getContent().stream().map(this::view).toList(), slice.hasNext());
    }

    public Run run(UUID owner, UUID projectId, StartRun input) {
        TestProject project = project(owner, projectId);
        var existing = runs.findByProjectIdAndRequestId(projectId, input.requestId());
        if (existing.isPresent()) return replay(existing.get(), input.revisionId());

        ProjectBrowserCaseRevision revision = revisions.findByIdAndProjectId(input.revisionId(), projectId)
            .orElseThrow(ApiException::missing);
        if (revision.approvedAt == null) throw ApiException.conflict("Cần duyệt revision trước khi chạy.");
        String url = validateTarget(owner, project, revision.context.url);
        browserLimiter.checkOrThrow(owner.toString(), "BROWSER_RATE_LIMITED", "Bạn đã đạt giới hạn kiểm thử trình duyệt.");

        ProjectBrowserRun run = new ProjectBrowserRun();
        run.projectId = projectId;
        run.requestId = input.requestId();
        run.revision = revision;
        try {
            run = runs.saveAndFlush(run);
        } catch (DataIntegrityViolationException exception) {
            return replay(runs.findByProjectIdAndRequestId(projectId, input.requestId())
                .orElseThrow(() -> exception), input.revisionId());
        }
        // Keep the loaded revision after saving so the response can be rendered outside a transaction.
        run.revision = revision;
        try {
            JsonNode result = browser.call("/browser-checks/capture",
                Map.of("url", url, "expectedText", revision.expectedText), BROWSER_TIMEOUT);
            applyResult(run, result);
        } catch (ApiException exception) {
            run.status = "INCONCLUSIVE";
            run.detail = "Không thể hoàn thành phép kiểm tra bằng Playwright.";
        }
        run.finishedAt = Instant.now();
        run.durationMs = Duration.between(run.startedAt, run.finishedAt).toMillis();
        runs.save(run);
        return view(run);
    }

    private void applyResult(ProjectBrowserRun run, JsonNode result) {
        run.httpStatus = result.path("httpStatus").asInt();
        run.observedText = result.path("observedText").asText();
        run.screenshotPath = saveScreenshot(run.projectId, "runs", run.id, result);
        if (run.httpStatus == 401 || run.httpStatus == 403) {
            run.status = "BLOCKED";
            run.detail = "Trang yêu cầu quyền truy cập.";
        } else if (run.httpStatus < 200 || run.httpStatus >= 300 || !result.path("matched").isBoolean()) {
            run.status = "INCONCLUSIVE";
            run.detail = "Không thể đánh giá nội dung trang.";
        } else if (result.path("matched").booleanValue()) {
            run.status = "PASS";
            run.detail = "Trang hiển thị nội dung kỳ vọng.";
        } else {
            run.status = "FAIL";
            run.detail = "Không tìm thấy nội dung kỳ vọng trên trang.";
        }
    }

    private Run replay(ProjectBrowserRun run, UUID revisionId) {
        if (!run.revision.id.equals(revisionId)) {
            throw ApiException.conflict("Yêu cầu chạy này đã được dùng cho revision khác.");
        }
        return view(run);
    }

    private TestProject project(UUID owner, UUID projectId) {
        return projects.findByIdAndUserId(projectId, owner).orElseThrow(ApiException::missing);
    }

    private String validateTarget(UUID owner, TestProject project, String url) {
        if ("PRODUCTION".equalsIgnoreCase(project.environmentType)) {
            throw ApiException.invalid("Kiểm thử này cần môi trường thử nghiệm.");
        }
        return targets.validateEndpointForProbe(url, "GET", Map.of(), null, owner, false).toASCIIString();
    }

    private String saveScreenshot(UUID projectId, String group, UUID id, JsonNode result) {
        String screenshot = result.path("screenshot").asText("");
        if (!screenshot.startsWith("data:image/jpeg;base64,") || screenshot.length() > 1_500_000) return "";
        return media.persistDataUrlIfPresent(projectId, "browser-checks/" + group + "/" + id + ".jpg", screenshot);
    }

    private Context view(ProjectBrowserContext context) {
        return new Context(context.id, context.url, context.title, context.observedText, context.httpStatus,
            context.screenshotPath, context.capturedAt);
    }

    private Revision view(ProjectBrowserCaseRevision revision) {
        return new Revision(revision.id, revision.caseId, revision.context.id, revision.name,
            revision.expectedText, revision.createdAt, revision.approvedAt);
    }

    private Run view(ProjectBrowserRun run) {
        boolean interrupted = "RUNNING".equals(run.status) &&
            run.startedAt.plus(BROWSER_TIMEOUT).plusSeconds(20).isBefore(Instant.now());
        return new Run(run.id, view(run.revision), run.revision.context.url,
            interrupted ? "INCONCLUSIVE" : run.status, run.httpStatus, run.observedText, run.screenshotPath,
            interrupted ? "Lần chạy bị gián đoạn trước khi có kết quả." : run.detail,
            run.durationMs, run.startedAt, run.finishedAt);
    }
}
