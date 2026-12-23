package com.loadsense.core.controller;

import com.fasterxml.jackson.databind.JsonNode;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.entity.ProjectContextSource;
import com.loadsense.core.entity.TestProject;
import com.loadsense.core.repository.ProjectContextSourceRepository;
import com.loadsense.core.repository.TestProjectRepository;
import com.loadsense.core.service.ApiException;
import org.springframework.http.MediaType;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.time.Instant;
import java.util.*;

@RestController
public class DocumentUploadController {
    public static final long MAX_DOC_BYTES = 10L * 1024L * 1024L; // 10 MB

    private final AiClient ai;
    private final TestProjectRepository projects;
    private final ProjectContextSourceRepository sources;

    public DocumentUploadController(
        AiClient ai,
        TestProjectRepository projects,
        ProjectContextSourceRepository sources
    ) {
        this.ai = ai;
        this.projects = projects;
        this.sources = sources;
    }

    @PostMapping(value = "/api/docs/parse", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public Map<String, Object> parseDocument(@RequestParam("file") MultipartFile file) {
        return extractViaAi(file);
    }

    @PostMapping(value = "/api/projects/{projectId}/docs/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional
    public Map<String, Object> uploadProjectDoc(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable UUID projectId,
        @RequestParam("file") MultipartFile file
    ) {
        UUID ownerId = UUID.fromString(jwt.getSubject());
        TestProject p = projects.findByIdAndUserId(projectId, ownerId).orElseThrow(ApiException::missing);
        Map<String, Object> parsed = extractViaAi(file);
        String text = String.valueOf(parsed.getOrDefault("extractedText", "")).trim();
        String filename = String.valueOf(parsed.getOrDefault("filename", "prd.pdf"));
        int pageCount = Integer.parseInt(String.valueOf(parsed.getOrDefault("pageCount", 1)));

        String section = "# [PRD: " + filename + " (" + pageCount + " trang)]\n" + text;
        String merged = (p.docsContext == null || p.docsContext.isBlank())
            ? section
            : (p.docsContext + "\n\n---\n" + section);
        if (merged.length() > 200_000) {
            merged = merged.substring(0, 200_000);
        }
        p.docsContext = merged;
        p.updatedAt = Instant.now();
        projects.save(p);

        ProjectContextSource src = new ProjectContextSource();
        src.projectId = projectId;
        src.sourceType = "PRD_DOC";
        src.title = filename + " (" + pageCount + " trang)";
        src.contentText = text.length() > 50_000 ? text.substring(0, 50_000) : text;
        src.updatedAt = Instant.now();
        ProjectContextSource saved = sources.save(src);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("sourceId", saved.id);
        out.put("docMeta", parsed);
        out.put("docsContextLength", p.docsContext.length());
        return out;
    }

    private Map<String, Object> extractViaAi(MultipartFile file) {
        if (file == null || file.isEmpty()) {
            throw ApiException.invalid("File tải lên đang rỗng.");
        }
        if (file.getSize() > MAX_DOC_BYTES) {
            throw new ApiException(org.springframework.http.HttpStatus.PAYLOAD_TOO_LARGE, "FILE_TOO_LARGE",
                "Tài liệu vượt quá giới hạn tối đa 10 MB.");
        }
        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (Exception e) {
            throw ApiException.invalid("Không thể đọc dữ liệu file tải lên.");
        }
        String filename = file.getOriginalFilename() == null ? "document.pdf" : file.getOriginalFilename();
        String contentType = file.getContentType() == null ? "" : file.getContentType();

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("filename", filename);
        payload.put("contentType", contentType);
        payload.put("contentBase64", Base64.getEncoder().encodeToString(bytes));

        JsonNode node = ai.call("/agent/docs/extract-base64", payload);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", node.path("ok").asBoolean(true));
        out.put("filename", node.path("filename").asText(filename));
        out.put("mimeType", node.path("mimeType").asText(contentType));
        out.put("sizeBytes", node.path("sizeBytes").asLong(bytes.length));
        out.put("pageCount", node.path("pageCount").asInt(1));
        out.put("charCount", node.path("charCount").asInt(0));
        out.put("truncated", node.path("truncated").asBoolean(false));
        out.put("extractedText", node.path("extractedText").asText(""));
        return out;
    }
}
