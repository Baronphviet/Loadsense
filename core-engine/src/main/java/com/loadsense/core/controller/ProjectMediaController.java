package com.loadsense.core.controller;

import com.loadsense.core.repository.TestProjectRepository;
import com.loadsense.core.service.ApiException;
import com.loadsense.core.service.ProjectMediaStorageService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

import java.nio.file.Path;
import java.time.Duration;
import java.util.UUID;

@RestController
public class ProjectMediaController {
    private final TestProjectRepository projects;
    private final ProjectMediaStorageService mediaStorage;

    public ProjectMediaController(TestProjectRepository projects, ProjectMediaStorageService mediaStorage) {
        this.projects = projects;
        this.mediaStorage = mediaStorage;
    }

    @GetMapping("/api/projects/{projectId}/media/**")
    public ResponseEntity<Resource> getMedia(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable UUID projectId,
        HttpServletRequest request
    ) {
        UUID owner = UUID.fromString(jwt.getSubject());
        projects.findByIdAndUserId(projectId, owner).orElseThrow(ApiException::missing);
        String prefix = "/api/projects/" + projectId + "/media/";
        String uri = request.getRequestURI();
        int idx = uri.indexOf(prefix);
        if (idx < 0) throw ApiException.missing();
        String relPath = uri.substring(idx + prefix.length());
        Path file = mediaStorage.resolveExistingMedia(projectId, relPath).orElseThrow(ApiException::missing);
        String lower = file.getFileName().toString().toLowerCase();
        MediaType type = lower.endsWith(".png") ? MediaType.IMAGE_PNG : MediaType.IMAGE_JPEG;
        return ResponseEntity.ok()
            .contentType(type)
            .cacheControl(CacheControl.maxAge(Duration.ofDays(1)).cachePrivate())
            .body(new FileSystemResource(file));
    }
}
