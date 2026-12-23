package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "github_project_bindings")
public class GitHubProjectBinding {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false, unique = true)
    public UUID projectId;

    @Column(name = "connection_id")
    public UUID connectionId;

    @Column(name = "repo_full_name", nullable = false, length = 255)
    public String repoFullName;

    @Column(name = "default_branch", nullable = false, length = 120)
    public String defaultBranch = "main";

    @Column(name = "last_commit_sha", length = 64)
    public String lastCommitSha;

    @Column(name = "sync_status", nullable = false, length = 32)
    public String syncStatus = "PENDING";

    @Column(name = "sync_error", columnDefinition = "TEXT")
    public String syncError;

    @Column(name = "last_synced_at")
    public Instant lastSyncedAt;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt = Instant.now();
}
