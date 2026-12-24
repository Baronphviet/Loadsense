package com.loadsense.core.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_browser_case_revisions")
public class ProjectBrowserCaseRevision {
    @Id public UUID id = UUID.randomUUID();
    @Column(nullable = false) public UUID projectId;
    @Column(nullable = false) public UUID caseId;
    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "context_id", nullable = false)
    public ProjectBrowserContext context;
    @Column(nullable = false, length = 150) public String name;
    @Column(nullable = false, length = 300) public String expectedText;
    @Column(nullable = false) public Instant createdAt = Instant.now();
    public Instant approvedAt;
}
