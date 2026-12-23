package com.loadsense.core.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name="test_suites")
public class TestSuite {
    @Id public UUID id = UUID.randomUUID();
    @Column(name="user_id", nullable=false) public UUID userId;
    @Column(name="project_id") public UUID projectId;
    @Column(nullable=false, length=160) public String name;
    @Column(name="target_url", nullable=false, length=2048) public String targetUrl;
    @Column(name="plan_yaml", nullable=false, columnDefinition="TEXT") public String planYaml;
    @Column(name="cases_json", nullable=false, columnDefinition="TEXT") public String casesJson;
    @Column(name="total_cases", nullable=false) public int totalCases;
    @Column(name="passed_cases", nullable=false) public int passedCases;
    @Column(name="blocked_cases", nullable=false) public int blockedCases;
    @Column(name="failed_cases", nullable=false) public int failedCases;
    @Column(name="running_cases", nullable=false) public int runningCases;
    @Column(name="environment_id") public UUID environmentId;
    @Column(name="prompt_scope", columnDefinition="TEXT") public String promptScope;
    @Column(name="run_status", nullable=false, length=32) public String runStatus = "IDLE";
    @Column(name="load_probe_enabled", nullable=false) public boolean loadProbeEnabled;
    @Column(name="load_probe_level", nullable=false, length=24) public String loadProbeLevel = "STANDARD";
    @Column(name="findings_json", nullable=false, columnDefinition="TEXT") public String findingsJson = "[]";
    @Column(name="bottleneck_json", columnDefinition="TEXT") public String bottleneckJson;
    @Column(name="scope_summary_json", columnDefinition="TEXT") public String scopeSummaryJson;
    @Column(name="ai_report_json", columnDefinition="TEXT") public String aiReportJson;
    @Column(name="critical_findings", nullable=false) public int criticalFindings;
    @Column(name="high_findings", nullable=false) public int highFindings;
    @Column(name="is_gate_run", nullable=false) public boolean isGateRun = false;
    @Column(name="telemetry_json", columnDefinition="TEXT") public String telemetryJson;
    @Column(name="regression_diff_json", columnDefinition="TEXT") public String regressionDiffJson;
    @Column(name="plan_version_id") public UUID planVersionId;
    @Column(name="requirements_snapshot_json", columnDefinition="TEXT") public String requirementsSnapshotJson;
    @Column(name="verdict_counts_json", columnDefinition="TEXT") public String verdictCountsJson;
    @Column(name="trace_bundle_path", length=512) public String traceBundlePath;
    @Column(name="last_run_at") public Instant lastRunAt;
    @Column(name="created_at", nullable=false) public Instant createdAt = Instant.now();
    @Column(name="updated_at", nullable=false) public Instant updatedAt = Instant.now();
}
