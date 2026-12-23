package com.loadsense.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.entity.TestSuite;
import com.loadsense.core.repository.TestSuiteRepository;
import com.loadsense.core.service.ProjectMediaStorageService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class ThesisMilestone1MediaEnvAndVerdictTest {
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired TestSuiteRepository suiteRepo;
    @Autowired ProjectMediaStorageService mediaStorage;

    private String registerAndToken(String username) throws Exception {
        String body = json.writeValueAsString(Map.of("username", username, "password", "StrongPass123!"));
        String resp = mvc.perform(post("/api/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        return json.readTree(resp).path("token").asText();
    }

    private UUID userIdFromJwt(String token) throws Exception {
        byte[] payload = Base64.getUrlDecoder().decode(token.split("\\.")[1]);
        return UUID.fromString(json.readTree(payload).path("sub").asText());
    }

    @Test
    void mediaPersistsAcrossSuiteDeleteAndDeletesOnlyOnProjectDeleteAndThreeStateVerdictsWork() throws Exception {
        String token = registerAndToken("tm1_" + UUID.randomUUID().toString().substring(0, 8));
        UUID ownerId = userIdFromJwt(token);

        // 1. Create Project (auto-creates default environment)
        String pResp = mvc.perform(post("/api/projects")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of(
                    "name", "KMAgram",
                    "baseUrl", "http://localhost:3000",
                    "authorizedTarget", true
                ))))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        UUID projectId = UUID.fromString(json.readTree(pResp).path("id").asText());

        // 2. Verify Environments & Context Sources & Explorations endpoints
        mvc.perform(get("/api/projects/" + projectId + "/environments")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[0].name").value("default"));

        mvc.perform(post("/api/projects/" + projectId + "/sources")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of(
                    "sourceType", "PRD_DOC",
                    "title", "PRD Auth Flow",
                    "contentText", "User logs in and creates posts"
                ))))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.title").value("PRD Auth Flow"));

        mvc.perform(get("/api/projects/" + projectId + "/explorations")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk());

        // 3. Persist a JPEG frame under project media & verify access_token GET streaming
        byte[] sampleBytes = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0x00, 0x10};
        String dataUrl = "data:image/jpeg;base64," + Base64.getEncoder().encodeToString(sampleBytes);
        String mediaUrl = mediaStorage.persistDataUrlIfPresent(projectId, "runs/test/TC-1/step-1.jpg", dataUrl);
        assertEquals("/api/projects/" + projectId + "/media/runs/test/TC-1/step-1.jpg", mediaUrl);

        mvc.perform(get(mediaUrl + "?access_token=" + token))
            .andExpect(status().isOk())
            .andExpect(content().contentTypeCompatibleWith(MediaType.IMAGE_JPEG));

        // 4. Create suite with PASSED, BLOCKED, FAILED cases -> check caseStats & JUnit <skipped>
        TestSuite s = new TestSuite();
        s.userId = ownerId;
        s.projectId = projectId;
        s.name = "Run 3-state";
        s.targetUrl = "http://localhost:3000";
        s.planYaml = "useCases: []";
        s.runStatus = "COMPLETED";
        s.totalCases = 3;
        s.passedCases = 1;
        s.blockedCases = 1;
        s.failedCases = 1;
        s.casesJson = json.writeValueAsString(List.of(Map.of(
            "useCase", "UC-01",
            "slug", "UC01",
            "testCases", List.of(
                Map.of("id", "TC-P", "priority", "High", "name", "Pass Case", "description", "", "targetUrl", "http://localhost:3000", "httpMethod", "GET", "steps", List.of(), "status", "PASSED"),
                Map.of("id", "TC-B", "priority", "High", "name", "Blocked Sign-in", "description", "", "targetUrl", "http://localhost:3000/posts", "httpMethod", "GET", "steps", List.of(), "status", "BLOCKED", "failureSummary", "Blocked at login"),
                Map.of("id", "TC-F", "priority", "High", "name", "Fail Case", "description", "", "targetUrl", "http://localhost:3000/api", "httpMethod", "POST", "steps", List.of(), "status", "FAILED", "failureSummary", "HTTP 500")
            )
        )));
        s = suiteRepo.save(s);

        String pDetail = mvc.perform(get("/api/projects/" + projectId)
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        JsonNode stats = json.readTree(pDetail).path("caseStats");
        assertEquals(1, stats.path("passed").asInt());
        assertEquals(1, stats.path("blocked").asInt());
        assertEquals(1, stats.path("failed").asInt());
        assertEquals(3, stats.path("totalExecuted").asInt());

        String junitXml = mvc.perform(get("/api/suites/" + s.id + "/junit")
                .header("Authorization", "Bearer " + token)
                .accept(MediaType.APPLICATION_XML))
            .andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        assertTrue(junitXml.contains("<skipped message=\"Blocked at login\"/>"));
        assertTrue(junitXml.contains("<failure message=\"HTTP 500\">"));

        // 5. Deleting suite must NOT delete project media!
        mvc.perform(delete("/api/suites/" + s.id).header("Authorization", "Bearer " + token))
            .andExpect(status().isNoContent());
        assertTrue(mediaStorage.resolveExistingMedia(projectId, "runs/test/TC-1/step-1.jpg").isPresent());

        // 6. Deleting project MUST delete project media!
        mvc.perform(delete("/api/projects/" + projectId).header("Authorization", "Bearer " + token))
            .andExpect(status().isNoContent());
        assertTrue(mediaStorage.resolveExistingMedia(projectId, "runs/test/TC-1/step-1.jpg").isEmpty());
    }
}
