package com.loadsense.core.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_browser_runs", uniqueConstraints = @UniqueConstraint(
    name = "uq_project_browser_run_request", columnNames = {"project_id", "request_id"}))
public class ProjectBrowserRun {
    @Id @GeneratedValue public UUID id;
    @Column(nullable = false) public UUID projectId;
    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "revision_id", nullable = false)
    public ProjectBrowserCaseRevision revision;
    @Column(nullable = false) public UUID requestId;
    @Column(nullable = false, length = 20) public String status = "RUNNING";
    @Column(nullable = false) public int httpStatus;
    @Column(nullable = false, columnDefinition = "TEXT") public String observedText = "";
    @Column(nullable = false, length = 512) public String screenshotPath = "";
    @Column(nullable = false, length = 300) public String detail = "";
    @Column(nullable = false) public long durationMs;
    @Column(nullable = false) public Instant startedAt = Instant.now();
    public Instant finishedAt;
}
