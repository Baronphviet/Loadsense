package com.loadsense.core.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.*;
import java.util.Base64;
import java.util.Comparator;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;

/**
 * Persistent project-scoped frame storage on disk/volume.
 * Frames are NEVER deleted when individual suites/runs are deleted — ONLY when the owning Project is deleted.
 */
@Service
public class ProjectMediaStorageService {
    private static final Logger log = LoggerFactory.getLogger(ProjectMediaStorageService.class);
    private final Path rootDir;

    public ProjectMediaStorageService(@Value("${loadsense.media-storage-dir:/tmp/loadsense-media}") String rootDir) {
        this.rootDir = Path.of(rootDir).toAbsolutePath().normalize();
    }

    public String persistDataUrlIfPresent(UUID projectId, String relativePath, String dataUrlOrUrl) {
        if (projectId == null || dataUrlOrUrl == null || dataUrlOrUrl.isBlank()) {
            return dataUrlOrUrl;
        }
        String trimmed = dataUrlOrUrl.trim();
        if (!trimmed.startsWith("data:image/")) {
            return trimmed;
        }
        int commaIdx = trimmed.indexOf(',');
        if (commaIdx < 0) return "";
        String meta = trimmed.substring(0, commaIdx).toLowerCase();
        String b64 = trimmed.substring(commaIdx + 1).trim();
        String ext = meta.contains("image/png") ? ".png" : ".jpg";
        String safeRel = relativePath.replace("\\", "/").replaceAll("^/+", "");
        if (!safeRel.endsWith(".jpg") && !safeRel.endsWith(".jpeg") && !safeRel.endsWith(".png")) {
            safeRel = safeRel + ext;
        }
        try {
            byte[] bytes = Base64.getDecoder().decode(b64);
            Path projectRoot = rootDir.resolve(projectId.toString()).normalize();
            Path target = projectRoot.resolve(safeRel).normalize();
            if (!target.startsWith(projectRoot)) {
                log.warn("Rejected unsafe media path {}", safeRel);
                return "";
            }
            Files.createDirectories(target.getParent());
            Files.write(target, bytes, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING);
            return "/api/projects/" + projectId + "/media/" + safeRel;
        } catch (Exception ex) {
            log.warn("Failed to persist frame {} for project {}: {}", safeRel, projectId, ex.getMessage());
            return "";
        }
    }

    public Optional<Path> resolveExistingMedia(UUID projectId, String relativePath) {
        if (projectId == null || relativePath == null || relativePath.isBlank()) {
            return Optional.empty();
        }
        String safeRel = relativePath.replace("\\", "/").replaceAll("^/+", "");
        Path projectRoot = rootDir.resolve(projectId.toString()).normalize();
        Path target = projectRoot.resolve(safeRel).normalize();
        if (!target.startsWith(projectRoot) || !Files.isRegularFile(target)) {
            return Optional.empty();
        }
        return Optional.of(target);
    }

    public void deleteProjectMedia(UUID projectId) {
        if (projectId == null) return;
        Path projectRoot = rootDir.resolve(projectId.toString()).normalize();
        if (!projectRoot.startsWith(rootDir) || !Files.exists(projectRoot)) return;
        try (Stream<Path> walk = Files.walk(projectRoot)) {
            walk.sorted(Comparator.reverseOrder()).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException ex) {
                    log.warn("Could not delete media file {}: {}", p, ex.getMessage());
                }
            });
        } catch (IOException ex) {
            log.warn("Could not clean media directory for project {}: {}", projectId, ex.getMessage());
        }
    }
}
