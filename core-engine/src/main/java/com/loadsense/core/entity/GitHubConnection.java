package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "github_connections")
public class GitHubConnection {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "owner_id", nullable = false)
    public UUID ownerId;

    @Column(nullable = false, length = 32)
    public String provider = "OAUTH"; // GITHUB_APP | OAUTH | PAT

    @Column(name = "github_login", nullable = false, length = 160)
    public String githubLogin;

    @Column(name = "github_avatar_url", length = 512)
    public String githubAvatarUrl;

    @Column(name = "installation_id")
    public Long installationId;

    @Column(name = "access_token_enc", columnDefinition = "TEXT")
    public String accessTokenEnc;

    @Column(name = "refresh_token_enc", columnDefinition = "TEXT")
    public String refreshTokenEnc;

    @Column(name = "token_expires_at")
    public Instant tokenExpiresAt;

    @Column(length = 512)
    public String scopes;

    @Column(nullable = false, length = 32)
    public String status = "ACTIVE";

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt = Instant.now();
}
