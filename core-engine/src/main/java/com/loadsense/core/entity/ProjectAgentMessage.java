package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_agent_messages")
public class ProjectAgentMessage {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(nullable = false, length = 16)
    public String role;

    @Column(nullable = false, columnDefinition = "TEXT")
    public String content;

    @Column(name = "action_type", length = 48)
    public String actionType;

    @Column(name = "card_type", length = 48)
    public String cardType;

    @Column(name = "card_payload_json", columnDefinition = "TEXT")
    public String cardPayloadJson;

    @Column(name = "session_id", nullable = false, length = 64)
    public String sessionId = "session-1";

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();
}
