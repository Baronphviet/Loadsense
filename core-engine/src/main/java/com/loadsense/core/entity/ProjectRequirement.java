package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_requirements", uniqueConstraints = {
    @UniqueConstraint(name = "uq_project_req_code", columnNames = {"project_id", "req_code"})
})
public class ProjectRequirement {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(name = "req_code", nullable = false, length = 40)
    public String reqCode;

    @Column(nullable = false, length = 200)
    public String title;

    @Column(columnDefinition = "TEXT")
    public String description;

    @Column(name = "source_citation", length = 160)
    public String sourceCitation;

    @Column(name = "origin_type", nullable = false, length = 24)
    public String originType = "SPECIFIED";

    @Column(name = "roles_json", columnDefinition = "TEXT")
    public String rolesJson = "[]";

    @Column(name = "business_rules_json", columnDefinition = "TEXT")
    public String businessRulesJson = "[]";

    @Column(name = "acceptance_criteria_json", columnDefinition = "TEXT")
    public String acceptanceCriteriaJson = "[]";

    @Column(name = "endpoints_json", columnDefinition = "TEXT")
    public String endpointsJson = "[]";

    @Column(nullable = false, length = 16)
    public String priority = "MEDIUM";

    @Column(name = "confirmation_status", nullable = false, length = 32)
    public String confirmationStatus = "DRAFT";

    @Column(name = "open_questions_json", columnDefinition = "TEXT")
    public String openQuestionsJson = "[]";

    @Column(nullable = false)
    public int version = 1;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt = Instant.now();
}
