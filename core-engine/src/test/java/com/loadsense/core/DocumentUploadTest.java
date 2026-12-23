package com.loadsense.core;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.controller.DocumentUploadController;
import com.loadsense.core.entity.TestProject;
import com.loadsense.core.repository.TestProjectRepository;
import com.loadsense.core.service.ApiException;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

@SpringBootTest
@ActiveProfiles("test")
@Transactional
class DocumentUploadTest {
    @Autowired DocumentUploadController controller;
    @Autowired TestProjectRepository projectRepo;
    @Autowired ObjectMapper json;

    @MockBean AiClient ai;

    @Test
    void uploadPdfStoresExtractedTextAndRejectsOver10Mb() throws Exception {
        UUID ownerId = UUID.randomUUID();
        TestProject p = new TestProject();
        p.userId = ownerId;
        p.name = "PDF Project";
        p.baseUrl = "http://localhost:3000";
        p = projectRepo.save(p);

        when(ai.call(eq("/agent/docs/extract-base64"), any())).thenReturn(json.readTree("""
            {
              "ok": true,
              "filename": "prd.pdf",
              "mimeType": "application/pdf",
              "sizeBytes": 1200,
              "pageCount": 3,
              "charCount": 42,
              "truncated": false,
              "extractedText": "## Trang 1\\nREQ-001: Dang nhap an toan"
            }
            """));

        Jwt jwt = new Jwt("tok", Instant.now(), Instant.now().plusSeconds(3600),
            Map.of("alg", "HS256"), Map.of("sub", ownerId.toString()));
        MockMultipartFile file = new MockMultipartFile(
            "file", "prd.pdf", "application/pdf", "%PDF-1.4 sample".getBytes(StandardCharsets.UTF_8));

        Map<String, Object> res = controller.uploadProjectDoc(jwt, p.id, file);
        assertEquals(true, res.get("ok"));
        var saved = projectRepo.findById(p.id).orElseThrow();
        assertTrue(saved.docsContext.contains("REQ-001: Dang nhap an toan"));
        assertTrue(saved.docsContext.contains("prd.pdf"));

        // Over 10 MB rejected with 413
        byte[] huge = new byte[(int) DocumentUploadController.MAX_DOC_BYTES + 1];
        MockMultipartFile tooBig = new MockMultipartFile("file", "big.pdf", "application/pdf", huge);
        ApiException ex = assertThrows(ApiException.class, () -> controller.parseDocument(tooBig));
        assertEquals("FILE_TOO_LARGE", ex.code);
    }
}
