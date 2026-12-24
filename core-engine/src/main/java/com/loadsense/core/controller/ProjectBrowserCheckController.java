package com.loadsense.core.controller;

import com.loadsense.core.dto.BrowserCheckDtos.*;
import com.loadsense.core.service.ProjectBrowserCheckService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

import java.util.UUID;

@RestController
@RequestMapping("/api/projects/{projectId}/browser-checks")
public class ProjectBrowserCheckController {
    private final ProjectBrowserCheckService browserChecks;

    public ProjectBrowserCheckController(ProjectBrowserCheckService browserChecks) {
        this.browserChecks = browserChecks;
    }

    @GetMapping
    public Workspace workspace(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID projectId) {
        return browserChecks.workspace(owner(jwt), projectId);
    }

    @PostMapping("/contexts")
    @ResponseStatus(HttpStatus.CREATED)
    public Context capture(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID projectId) {
        return browserChecks.capture(owner(jwt), projectId);
    }

    @GetMapping("/contexts/{contextId}")
    public Context context(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID projectId, @PathVariable UUID contextId) {
        return browserChecks.context(owner(jwt), projectId, contextId);
    }

    @PostMapping("/revisions")
    @ResponseStatus(HttpStatus.CREATED)
    public Revision create(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID projectId,
                           @Valid @RequestBody CreateRevision input) {
        return browserChecks.create(owner(jwt), projectId, input);
    }

    @PostMapping("/revisions/{revisionId}/approve")
    public Revision approve(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID projectId, @PathVariable UUID revisionId) {
        return browserChecks.approve(owner(jwt), projectId, revisionId);
    }

    @GetMapping("/runs")
    public History history(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID projectId,
                           @RequestParam(defaultValue = "0") @Min(0) @Max(100000) int page) {
        return browserChecks.history(owner(jwt), projectId, page);
    }

    @PostMapping("/runs")
    @ResponseStatus(HttpStatus.CREATED)
    public Run run(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID projectId, @Valid @RequestBody StartRun input) {
        return browserChecks.run(owner(jwt), projectId, input);
    }

    private UUID owner(Jwt jwt) {
        return UUID.fromString(jwt.getSubject());
    }
}
