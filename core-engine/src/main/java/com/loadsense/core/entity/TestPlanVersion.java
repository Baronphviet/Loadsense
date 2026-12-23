package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "test_plan_versions", uniqueConstraints = {
    @UniqueConstraint(name = "uq_project_plan_version", columnNames = {"project_id", "version_number"})
})
public class TestPlanVersion {
    @Id
    public UUID id = UUID.randomUUID();

    @Column(name = "project_id", nullable = false)
    public UUID projectId;

    @Column(name = "version_number", nullable = false)
    public int versionNumber = 1;

    @Column(name = "app_version_tag", length = 120)
    public String appVersionTag;

    @Column(name = "plan_source", nullable = false, length = 40)
    public String planSource = "USER_APPROVED";

    @Column(name = "test_plan_json", columnDefinition = "TEXT")
    public String testPlanJson;

    @Column(name = "requirements_snapshot_json", columnDefinition = "TEXT")
    public String requirementsSnapshotJson;

    @Column(name = "cases_snapshot_json", nullable = false, columnDefinition = "TEXT")
    public String casesSnapshotJson = "[]";

    @Column(name = "created_at", nullable = false)
    public Instant createdAt = Instant.now();
}
