package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "user_api_keys")
public class UserApiKey {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "user_id", nullable = false)
    public UUID userId;

    @Column(nullable = false, length = 120)
    public String name;

    @Column(name = "key_prefix", nullable = false, length = 24)
    public String keyPrefix;

    @Column(name = "key_hash", nullable = false, length = 128, unique = true)
    public String keyHash;

    @Column(nullable = false, length = 256)
    public String scopes = "project:read,project:write,run:execute";

    @Column(nullable = false)
    public boolean revoked = false;

    @Column(name = "last_used_at")
    public Instant lastUsedAt;

    @Column(name = "expires_at")
    public Instant expiresAt;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();
}
