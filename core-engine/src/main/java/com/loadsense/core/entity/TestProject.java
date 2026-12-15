package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "test_projects")
public class TestProject {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "user_id", nullable = false)
    public UUID userId;

    @Column(nullable = false, length = 160)
    public String name;

    @Column(columnDefinition = "TEXT")
    public String description;

    @Column(name = "base_url", nullable = false, length = 2048)
    public String baseUrl;

    @Column(name = "github_repo_url", length = 1024)
    public String githubRepoUrl;

    @Column(name = "github_branch", length = 120)
    public String githubBranch;

    @Column(name = "github_token_enc", columnDefinition = "TEXT")
    public String githubTokenEnc;

    @Column(name = "code_summary_json", columnDefinition = "TEXT")
    public String codeSummaryJson;

    @Column(name = "docs_context", columnDefinition = "TEXT")
    public String docsContext;

    @Column(name = "auth_profiles_enc", columnDefinition = "TEXT")
    public String authProfilesEnc;

    @Column(name = "exploration_notes_json", columnDefinition = "TEXT")
    public String explorationNotesJson;

    @Column(name = "normalized_spec_json", columnDefinition = "TEXT")
    public String normalizedSpecJson;

    @Column(name = "clarification_qa_json", columnDefinition = "TEXT")
    public String clarificationQaJson;

    @Column(name = "proposed_plan_json", columnDefinition = "TEXT")
    public String proposedPlanJson;

    @Column(name = "committed_cases_json", columnDefinition = "TEXT")
    public String committedCasesJson;

    @Column(name = "project_type", nullable = false, length = 16)
    public String projectType = "UI";

    @Column(name = "environment_type", nullable = false, length = 24)
    public String environmentType = "STAGING";

    @Column(name = "active_session_id", nullable = false, length = 64)
    public String activeSessionId = "session-1";

    @Column(name = "onboarding_status", nullable = false, length = 32)
    public String onboardingStatus = "DRAFT";

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt = Instant.now();
}
