package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_state_graphs")
public class ProjectStateGraph {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(name = "exploration_mode", nullable = false, length = 40)
    public String explorationMode = "DETERMINISTIC_MULTI_ROLE";

    @Column(name = "base_url", nullable = false, length = 2048)
    public String baseUrl = "";

    @Column(name = "roles_explored_json", columnDefinition = "TEXT")
    public String rolesExploredJson = "[]";

    @Column(name = "failed_roles_json", columnDefinition = "TEXT")
    public String failedRolesJson = "[]";

    @Column(name = "states_json", columnDefinition = "TEXT")
    public String statesJson = "[]";

    @Column(name = "transitions_json", columnDefinition = "TEXT")
    public String transitionsJson = "[]";

    @Column(name = "unreachable_json", columnDefinition = "TEXT")
    public String unreachableJson = "[]";

    @Column(name = "discovered_features_json", columnDefinition = "TEXT")
    public String discoveredFeaturesJson = "[]";

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();
}
