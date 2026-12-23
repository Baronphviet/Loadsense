package com.loadsense.core.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "project_browser_contexts")
public class ProjectBrowserContext {
    @Id public UUID id = UUID.randomUUID();
    @Column(nullable = false) public UUID projectId;
    @Column(nullable = false, length = 2048) public String url;
    @Column(nullable = false, length = 300) public String title;
    @Column(nullable = false, columnDefinition = "TEXT") public String observedText;
    @Column(nullable = false) public int httpStatus;
    @Column(nullable = false, length = 512) public String screenshotPath;
    @Column(nullable = false) public Instant capturedAt = Instant.now();
}
