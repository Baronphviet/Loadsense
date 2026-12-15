package com.loadsense.core.controller;

import com.loadsense.core.dto.ApiDtos.*;
import com.loadsense.core.service.RateLimiter;
import com.loadsense.core.service.TestProjectService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/** REST boundary cho quản lý Dự án (Project) & Hội thoại Agent Kiểm thử chuẩn TestSprite. */
@RestController
@RequestMapping("/api/projects")
public class TestProjectController {
    private final TestProjectService projects;
    private final RateLimiter chatLimiter = new RateLimiter(45, 60);

    public TestProjectController(TestProjectService projects) {
        this.projects = projects;
    }

    @GetMapping
    public List<TestProjectSummary> list(@AuthenticationPrincipal Jwt jwt) {
        return projects.list(UUID.fromString(jwt.getSubject()));
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public TestProjectDetail create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody CreateProjectRequest input) {
        return projects.create(UUID.fromString(jwt.getSubject()), input);
    }

    @PostMapping("/conversational")
    @ResponseStatus(HttpStatus.CREATED)
    public TestProjectDetail createConversational(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody ConversationalProjectRequest input) {
        return projects.createConversational(UUID.fromString(jwt.getSubject()), input);
    }

    @GetMapping("/{id}")
    public TestProjectDetail get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.get(UUID.fromString(jwt.getSubject()), id);
    }

    @PutMapping("/{id}")
    public TestProjectDetail update(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                    @Valid @RequestBody UpdateProjectRequest input) {
        return projects.update(UUID.fromString(jwt.getSubject()), id, input);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        projects.delete(UUID.fromString(jwt.getSubject()), id);
    }

    @GetMapping("/{id}/messages")
    public List<ProjectAgentMessageView> messages(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.getMessages(UUID.fromString(jwt.getSubject()), id);
    }

    @PostMapping("/{id}/agent/chat")
    public ProjectAgentChatResponseDto agentChat(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                                 @Valid @RequestBody ProjectAgentChatRequestDto input) {
        chatLimiter.checkOrThrow(jwt.getSubject(), "AI_RATE_LIMITED", "Thao tác với Agent quá nhanh; hãy thử lại sau");
        return projects.agentChat(UUID.fromString(jwt.getSubject()), id, input);
    }

    @PostMapping("/{id}/analyze")
    public TestProjectDetail analyze(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        chatLimiter.checkOrThrow(jwt.getSubject(), "AI_RATE_LIMITED", "Thao tác phân tích quá nhanh; hãy thử lại sau");
        return projects.analyze(UUID.fromString(jwt.getSubject()), id);
    }

    @PostMapping("/{id}/clarify")
    public TestProjectDetail clarify(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                     @Valid @RequestBody ClarifyProjectRequest input) {
        return projects.clarifyAndPlan(UUID.fromString(jwt.getSubject()), id, input);
    }

    @PostMapping("/{id}/plan/refine")
    public TestProjectDetail refinePlan(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                        @Valid @RequestBody RefinePlanRequest input) {
        return projects.refinePlan(UUID.fromString(jwt.getSubject()), id, input);
    }

    @PutMapping("/{id}/plan")
    public TestProjectDetail updatePlan(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                        @Valid @RequestBody UpdateProjectPlanRequest input) {
        return projects.updatePlanDirect(UUID.fromString(jwt.getSubject()), id, input);
    }

    @PostMapping("/{id}/plan/apply")
    public ApplyPlanResponseDto applyPlan(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                          @RequestBody(required = false) ApplyPlanRequest input) {
        return projects.applyProposedPlan(UUID.fromString(jwt.getSubject()), id,
            input == null ? new ApplyPlanRequest(null, false, false, "STANDARD") : input);
    }

    @PostMapping("/{id}/plan/reject")
    public TestProjectDetail rejectPlan(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                        @RequestBody(required = false) Map<String, String> body) {
        return projects.rejectProposedPlan(UUID.fromString(jwt.getSubject()), id,
            body != null ? body.getOrDefault("reason", "") : "");
    }

    @PutMapping("/{id}/cases")
    public TestProjectDetail updateCases(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                         @Valid @RequestBody UpdateProjectPlanRequest input) {
        return projects.updateCommittedCasesDirect(UUID.fromString(jwt.getSubject()), id, input);
    }

    @PostMapping("/{id}/sessions/new")
    public TestProjectDetail createSession(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.createSession(UUID.fromString(jwt.getSubject()), id);
    }

    @PutMapping("/{id}/sessions/{sessionId}")
    public TestProjectDetail switchSession(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                           @PathVariable String sessionId) {
        return projects.switchSession(UUID.fromString(jwt.getSubject()), id, sessionId);
    }

    @PostMapping("/{id}/runs")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public TestSuiteView run(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                             @RequestBody(required = false) StartProjectRunRequest input) {
        return projects.startProjectRun(UUID.fromString(jwt.getSubject()), id,
            input == null ? new StartProjectRunRequest(null, null, false, "STANDARD") : input);
    }
}
