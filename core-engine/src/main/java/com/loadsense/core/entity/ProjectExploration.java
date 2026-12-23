package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_explorations")
public class ProjectExploration {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(name = "session_id", nullable = false, length = 64)
    public String sessionId = "session-1";

    @Column(name = "environment_id")
    public UUID environmentId;

    @Column(name = "target_url", nullable = false, length = 2048)
    public String targetUrl = "";

    @Column(name = "landing_image_path", length = 512)
    public String landingImagePath;

    @Column(name = "walkthrough_steps_json", columnDefinition = "TEXT")
    public String walkthroughStepsJson;

    @Column(name = "ai_doc_markdown", columnDefinition = "TEXT")
    public String aiDocMarkdown;

    @Column(name = "structured_notes_json", columnDefinition = "TEXT")
    public String structuredNotesJson;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();
}
