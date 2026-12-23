package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_bug_tickets")
public class ProjectBugTicket {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(name = "ticket_code", nullable = false, length = 24)
    public String ticketCode;

    @Column(name = "suite_id")
    public UUID suiteId;

    @Column(name = "case_id", nullable = false, length = 80)
    public String caseId;

    @Column(name = "case_name", length = 200)
    public String caseName;

    @Column(nullable = false, length = 240)
    public String title;

    @Column(nullable = false, length = 16)
    public String severity = "HIGH";

    @Column(nullable = false, length = 24)
    public String status = "OPEN";

    @Column(name = "environment_name", length = 80)
    public String environmentName;

    @Column(name = "target_url", length = 2048)
    public String targetUrl;

    @Column(name = "root_cause", columnDefinition = "TEXT")
    public String rootCause;

    @Column(name = "proposed_fix", columnDefinition = "TEXT")
    public String proposedFix;

    @Column(name = "fix_prompt", columnDefinition = "TEXT")
    public String fixPrompt;

    @Column(name = "steps_to_reproduce_json", columnDefinition = "TEXT")
    public String stepsToReproduceJson;

    @Column(name = "expected_result", columnDefinition = "TEXT")
    public String expectedResult;

    @Column(name = "actual_result", columnDefinition = "TEXT")
    public String actualResult;

    @Column(name = "evidence_frames_json", columnDefinition = "TEXT")
    public String evidenceFramesJson;

    @Column(length = 64)
    public String fingerprint;

    @Column(name = "requirement_code", length = 40)
    public String requirementCode;

    @Column(name = "origin_type", length = 24)
    public String originType;

    @Column(name = "trace_path", length = 512)
    public String tracePath;

    @Column(name = "repro_playwright_code", columnDefinition = "TEXT")
    public String reproPlaywrightCode;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt = Instant.now();
}
