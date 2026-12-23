package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "heal_proposals")
public class HealProposal {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(name = "suite_id")
    public UUID suiteId;

    @Column(name = "case_id", nullable = false, length = 64)
    public String caseId;

    @Column(name = "step_number", nullable = false)
    public int stepNumber;

    @Column(name = "old_step_json", nullable = false, columnDefinition = "TEXT")
    public String oldStepJson = "{}";

    @Column(name = "proposed_step_json", nullable = false, columnDefinition = "TEXT")
    public String proposedStepJson = "{}";

    @Column(columnDefinition = "TEXT")
    public String reason;

    @Column(nullable = false)
    public double confidence = 0.0;

    @Column(nullable = false, length = 24)
    public String status = "PENDING";

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();

    @Column(name = "resolved_at")
    public Instant resolvedAt;
}
