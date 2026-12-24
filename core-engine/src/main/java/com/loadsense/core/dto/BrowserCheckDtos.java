package com.loadsense.core.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

public final class BrowserCheckDtos {
    private BrowserCheckDtos() {}

    public record CreateRevision(
        @NotNull UUID contextId,
        UUID previousRevisionId,
        @NotBlank @Size(max = 150) String name,
        @NotBlank @Size(max = 300) String expectedText
    ) {}

    public record StartRun(@NotNull UUID revisionId, @NotNull UUID requestId) {}

    public record Context(UUID id, String url, String title, String observedText, int httpStatus,
                          String screenshotPath, Instant capturedAt) {}

    public record Revision(UUID id, UUID caseId, UUID contextId, String name, String expectedText,
                           Instant createdAt, Instant approvedAt) {}

    public record Run(UUID id, Revision revision, String url, String status, int httpStatus,
                      String observedText, String screenshotPath, String detail, long durationMs,
                      Instant startedAt, Instant finishedAt) {}

    public record Workspace(List<Context> contexts, List<Revision> revisions) {}

    public record History(List<Run> items, boolean hasMore) {}
}
