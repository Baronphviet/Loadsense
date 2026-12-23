package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_knowledge_items")
public class ProjectKnowledgeItem {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(nullable = false, length = 32)
    public String kind = "PRODUCT_FACT";

    @Column(name = "scope_path", nullable = false, length = 512)
    public String scopePath = "/";

    @Column(nullable = false, length = 200)
    public String title;

    @Column(name = "content_json", nullable = false, columnDefinition = "TEXT")
    public String contentJson = "{}";

    @Column(nullable = false, length = 24)
    public String status = "CANDIDATE";

    @Column(name = "trust_score", nullable = false)
    public double trustScore = 0.6;

    @Column(name = "verified_count", nullable = false)
    public int verifiedCount = 1;

    @Column(name = "contradiction_count", nullable = false)
    public int contradictionCount = 0;

    @Column(name = "source_run_id")
    public UUID sourceRunId;

    @Column(name = "last_verified_at")
    public Instant lastVerifiedAt;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt = Instant.now();
}
