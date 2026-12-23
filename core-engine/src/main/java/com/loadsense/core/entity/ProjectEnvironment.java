package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_environments")
public class ProjectEnvironment {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(nullable = false, length = 80)
    public String name = "default";

    @Column(name = "base_url", nullable = false, length = 2048)
    public String baseUrl = "";

    @Column(name = "environment_type", nullable = false, length = 24)
    public String environmentType = "STAGING";

    @Column(name = "auth_accounts_enc", columnDefinition = "TEXT")
    public String authAccountsEnc;

    @Column(name = "variables_enc", columnDefinition = "TEXT")
    public String variablesEnc;

    @Column(name = "last_blocked_signin_count", nullable = false)
    public int lastBlockedSigninCount = 0;

    @Column(name = "is_default", nullable = false)
    public boolean isDefault = true;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt = Instant.now();
}
