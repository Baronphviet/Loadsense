package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_context_sources")
public class ProjectContextSource {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(name = "environment_id")
    public UUID environmentId;

    @Column(name = "source_type", nullable = false, length = 32)
    public String sourceType = "PRD_DOC";

    @Column(nullable = false, length = 200)
    public String title;

    @Column(name = "repo_url", length = 1024)
    public String repoUrl;

    @Column(name = "repo_branch", length = 120)
    public String repoBranch;

    @Column(name = "secret_token_enc", columnDefinition = "TEXT")
    public String secretTokenEnc;

    @Column(name = "content_text", columnDefinition = "TEXT")
    public String contentText;

    @Column(name = "metadata_json", columnDefinition = "TEXT")
    public String metadataJson;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt = Instant.now();
}
