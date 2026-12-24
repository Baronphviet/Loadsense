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

    @DeleteMapping("/{id}/auth-roles/{roleName}")
    public TestProjectDetail deleteAuthRole(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                            @PathVariable String roleName) {
        return projects.deleteAuthRole(UUID.fromString(jwt.getSubject()), id, roleName);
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

    @PostMapping("/{id}/agent/cancel")
    public Map<String, Object> cancelAgentChat(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.cancelAgentChat(UUID.fromString(jwt.getSubject()), id);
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
            input == null ? new StartProjectRunRequest(null, null, false, "STANDARD", false) : input);
    }

    @GetMapping("/{id}/knowledge")
    public List<KnowledgeItemDto> listKnowledge(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.listKnowledge(UUID.fromString(jwt.getSubject()), id);
    }

    @PostMapping("/{id}/knowledge")
    @ResponseStatus(HttpStatus.CREATED)
    public KnowledgeItemDto createKnowledge(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                            @Valid @RequestBody CreateKnowledgeItemRequest input) {
        return projects.createKnowledge(UUID.fromString(jwt.getSubject()), id, input);
    }

    @PatchMapping("/{id}/knowledge/{itemId}")
    public KnowledgeItemDto updateKnowledge(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                            @PathVariable UUID itemId,
                                            @Valid @RequestBody UpdateKnowledgeItemRequest input) {
        return projects.updateKnowledge(UUID.fromString(jwt.getSubject()), id, itemId, input);
    }

    @DeleteMapping("/{id}/knowledge/{itemId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteKnowledge(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                @PathVariable UUID itemId) {
        projects.deleteKnowledge(UUID.fromString(jwt.getSubject()), id, itemId);
    }

    @GetMapping("/{id}/heal-proposals")
    public List<HealProposalDto> listHealProposals(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                                   @RequestParam(required = false) String status) {
        return projects.listHealProposals(UUID.fromString(jwt.getSubject()), id, status);
    }

    @PostMapping("/{id}/heal-proposals/{proposalId}/approve")
    public HealProposalDto approveHealProposal(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                               @PathVariable UUID proposalId) {
        return projects.approveHealProposal(UUID.fromString(jwt.getSubject()), id, proposalId);
    }

    @PostMapping("/{id}/heal-proposals/{proposalId}/reject")
    public HealProposalDto rejectHealProposal(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                              @PathVariable UUID proposalId) {
        return projects.rejectHealProposal(UUID.fromString(jwt.getSubject()), id, proposalId);
    }

    @GetMapping("/{id}/environments")
    public List<ProjectEnvironmentDto> listEnvironments(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.listEnvironments(UUID.fromString(jwt.getSubject()), id);
    }

    @PostMapping("/{id}/environments")
    @ResponseStatus(HttpStatus.CREATED)
    public ProjectEnvironmentDto createEnvironment(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                                   @Valid @RequestBody UpsertEnvironmentRequest input) {
        return projects.createEnvironment(UUID.fromString(jwt.getSubject()), id, input);
    }

    @PutMapping("/{id}/environments/{envId}")
    public ProjectEnvironmentDto updateEnvironment(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                                   @PathVariable UUID envId,
                                                   @Valid @RequestBody UpsertEnvironmentRequest input) {
        return projects.updateEnvironment(UUID.fromString(jwt.getSubject()), id, envId, input);
    }

    @PostMapping("/{id}/environments/{envId}/auto-signup")
    public Map<String, Object> autoSignup(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                          @PathVariable UUID envId) {
        return projects.autoSignupForEnvironment(UUID.fromString(jwt.getSubject()), id, envId);
    }

    @PostMapping("/{id}/environments/{envId}/rerun-blocked")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public TestSuiteView rerunBlocked(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                      @PathVariable UUID envId) {
        return projects.rerunBlockedForEnvironment(UUID.fromString(jwt.getSubject()), id, envId);
    }

    @GetMapping("/{id}/sources")
    public List<ContextSourceDto> listSources(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.listSources(UUID.fromString(jwt.getSubject()), id);
    }

    @PostMapping("/{id}/sources")
    @ResponseStatus(HttpStatus.CREATED)
    public ContextSourceDto createSource(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                         @Valid @RequestBody CreateContextSourceRequest input) {
        return projects.createSource(UUID.fromString(jwt.getSubject()), id, input);
    }

    @DeleteMapping("/{id}/sources/{sourceId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteSource(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                             @PathVariable UUID sourceId) {
        projects.deleteSource(UUID.fromString(jwt.getSubject()), id, sourceId);
    }

    @GetMapping("/{id}/explorations")
    public List<ProjectExplorationDto> listExplorations(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.listExplorations(UUID.fromString(jwt.getSubject()), id);
    }

    @GetMapping("/{id}/bugs")
    public List<BugTicketDto> listBugs(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                       @RequestParam(required = false) String status,
                                       @RequestParam(required = false) String severity) {
        return projects.listBugTickets(UUID.fromString(jwt.getSubject()), id, status, severity);
    }

    @PostMapping("/{id}/bugs")
    @ResponseStatus(HttpStatus.CREATED)
    public BugTicketDto createBug(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                  @Valid @RequestBody CreateBugTicketRequest input) {
        return projects.createBugTicket(UUID.fromString(jwt.getSubject()), id, input);
    }

    @PatchMapping("/{id}/bugs/{bugId}")
    public BugTicketDto updateBug(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                  @PathVariable UUID bugId,
                                  @Valid @RequestBody UpdateBugTicketRequest input) {
        return projects.updateBugTicket(UUID.fromString(jwt.getSubject()), id, bugId, input);
    }

    @DeleteMapping("/{id}/bugs/{bugId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteBug(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                          @PathVariable UUID bugId) {
        projects.deleteBugTicket(UUID.fromString(jwt.getSubject()), id, bugId);
    }

    @PostMapping("/{id}/requirements/extract")
    public List<ProjectRequirementDto> extractRequirements(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.extractRequirements(UUID.fromString(jwt.getSubject()), id);
    }

    @GetMapping("/{id}/requirements")
    public List<ProjectRequirementDto> listRequirements(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.listRequirements(UUID.fromString(jwt.getSubject()), id);
    }

    @PutMapping("/{id}/requirements/{reqCode}")
    public ProjectRequirementDto upsertRequirement(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                                   @PathVariable String reqCode,
                                                   @Valid @RequestBody UpsertRequirementRequest input) {
        return projects.upsertRequirement(UUID.fromString(jwt.getSubject()), id, reqCode, input);
    }

    @PostMapping("/{id}/explore-v2")
    public ProjectStateGraphDto exploreV2(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.exploreV2(UUID.fromString(jwt.getSubject()), id);
    }

    @GetMapping("/{id}/state-graph")
    public ProjectStateGraphDto getStateGraph(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.getLatestStateGraph(UUID.fromString(jwt.getSubject()), id);
    }

    @GetMapping("/{id}/plan-versions")
    public List<TestPlanVersionDto> listPlanVersions(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return projects.listPlanVersions(UUID.fromString(jwt.getSubject()), id);
    }
}
