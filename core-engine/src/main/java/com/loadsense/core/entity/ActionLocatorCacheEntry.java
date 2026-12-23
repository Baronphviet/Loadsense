package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(
    name = "action_locator_cache",
    uniqueConstraints = @UniqueConstraint(
        name = "uq_action_locator_cache",
        columnNames = {"project_id", "route_key", "role_name", "intent_hash"}
    )
)
public class ActionLocatorCacheEntry {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(name = "route_key", nullable = false, length = 512)
    public String routeKey;

    @Column(name = "role_name", nullable = false, length = 64)
    public String roleName = "guest";

    @Column(name = "intent_hash", nullable = false, length = 64)
    public String intentHash;

    @Column(name = "intent_text", length = 512)
    public String intentText;

    @Column(name = "descriptor_json", nullable = false, columnDefinition = "TEXT")
    public String descriptorJson = "{}";

    @Column(name = "hit_count", nullable = false)
    public int hitCount = 0;

    @Column(name = "miss_count", nullable = false)
    public int missCount = 0;

    @Column(name = "last_verified_at", nullable = false)
    public Instant lastVerifiedAt = Instant.now();
}
