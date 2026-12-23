package com.loadsense.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.entity.HealProposal;
import com.loadsense.core.entity.TestSuite;
import com.loadsense.core.repository.ActionLocatorCacheRepository;
import com.loadsense.core.repository.HealProposalRepository;
import com.loadsense.core.repository.TestSuiteRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class Milestone2MemoryHealAndApiKeyTest {
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired TestSuiteRepository suiteRepo;
    @Autowired HealProposalRepository healRepo;
    @Autowired ActionLocatorCacheRepository cacheRepo;

    private String registerAndToken(String username) throws Exception {
        String body = json.writeValueAsString(Map.of("username", username, "password", "StrongPass123!"));
        String resp = mvc.perform(post("/api/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        return json.readTree(resp).path("token").asText();
    }

    @Test
    void knowledgeCrudHealApproveGateRunExclusionJUnitDigestAndApiKeys() throws Exception {
        String token = registerAndToken("m2user_" + UUID.randomUUID().toString().substring(0, 8));

        // 1. Create Project
        String projResp = mvc.perform(post("/api/projects")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of(
                    "name", "M2 Demo",
                    "baseUrl", "http://localhost:3000",
                    "authorizedTarget", true
                ))))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        UUID projectId = UUID.fromString(json.readTree(projResp).path("id").asText());

        // 2. Knowledge CRUD
        String kResp = mvc.perform(post("/api/projects/" + projectId + "/knowledge")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of(
                    "kind", "BUSINESS_RULE",
                    "scopePath", "/checkout",
                    "title", "Free shipping over $50",
                    "content", Map.of("summary", "Shipping fee must be 0 when total >= 50"),
                    "status", "CANDIDATE"
                ))))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        UUID knowledgeId = UUID.fromString(json.readTree(kResp).path("id").asText());

        mvc.perform(patch("/api/projects/" + projectId + "/knowledge/" + knowledgeId)
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("status", "ACTIVE"))))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.status").value("ACTIVE"));

        // 3. Seed committed case + Heal Proposal -> Approve patches committed cases & caches descriptor
        List<Map<String, Object>> committed = List.of(Map.of(
            "useCase", "UC-01",
            "slug", "UC01",
            "testCases", List.of(Map.of(
                "id", "TC-1",
                "name", "Checkout Click",
                "role", "guest",
                "targetUrl", "http://localhost:3000/checkout",
                "actionSteps", List.of(
                    Map.of("kind", "goto", "url", "http://localhost:3000/checkout", "label", "Open"),
                    Map.of("kind", "click", "selector", "#old-btn", "label", "Pay now")
                )
            ))
        ));
        mvc.perform(put("/api/projects/" + projectId + "/cases")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("useCases", committed))))
            .andExpect(status().isOk());

        HealProposal hp = new HealProposal();
        hp.projectId = projectId;
        hp.caseId = "TC-1";
        hp.stepNumber = 2;
        hp.oldStepJson = json.writeValueAsString(Map.of("kind", "click", "selector", "#old-btn", "label", "Pay now"));
        hp.proposedStepJson = json.writeValueAsString(Map.of(
            "kind", "click",
            "selector", "#new-pay-btn",
            "label", "Pay now",
            "intent", "Click pay button",
            "descriptor", Map.of("role", "button", "name", "Pay now")
        ));
        hp.reason = "Matched ARIA button";
        hp.confidence = 0.94;
        hp.status = "PENDING";
        hp = healRepo.save(hp);

        mvc.perform(post("/api/projects/" + projectId + "/heal-proposals/" + hp.id + "/approve")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.status").value("APPROVED"));

        String projAfter = mvc.perform(get("/api/projects/" + projectId)
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        assertTrue(projAfter.contains("#new-pay-btn"));
        assertFalse(cacheRepo.findByProjectId(projectId).isEmpty());

        // 4. Gate run excluded from project summary pass-rate + JUnit / Digest / Evidence endpoints
        UUID ownerId = UUID.fromString(json.readTree(
            mvc.perform(get("/api/projects/" + projectId).header("Authorization", "Bearer " + token))
                .andReturn().getResponse().getContentAsString()).path("id").asText());
        assertNotNull(ownerId);

        TestSuite realSuite = new TestSuite();
        realSuite.userId = suiteUserIdFromJwt(token);
        realSuite.projectId = projectId;
        realSuite.name = "Real Run";
        realSuite.targetUrl = "http://localhost:3000";
        realSuite.planYaml = "useCases: []";
        realSuite.runStatus = "COMPLETED";
        realSuite.isGateRun = false;
        realSuite.totalCases = 2;
        realSuite.passedCases = 2;
        realSuite.failedCases = 0;
        realSuite.casesJson = json.writeValueAsString(List.of(Map.of(
            "useCase", "UC-01",
            "slug", "UC01",
            "testCases", List.of(
                Map.of("id", "TC-1", "priority", "High", "name", "Home", "description", "", "targetUrl", "http://localhost:3000", "httpMethod", "GET", "steps", List.of(), "status", "PASSED", "latencyMs", 120),
                Map.of("id", "TC-2", "priority", "High", "name", "About", "description", "", "targetUrl", "http://localhost:3000/about", "httpMethod", "GET", "steps", List.of(), "status", "PASSED", "latencyMs", 90)
            )
        )));
        realSuite = suiteRepo.save(realSuite);

        TestSuite gateSuite = new TestSuite();
        gateSuite.userId = realSuite.userId;
        gateSuite.projectId = projectId;
        gateSuite.name = "Draft Gate Run";
        gateSuite.targetUrl = "http://localhost:3000";
        gateSuite.planYaml = "useCases: []";
        gateSuite.runStatus = "COMPLETED";
        gateSuite.isGateRun = true;
        gateSuite.totalCases = 1;
        gateSuite.passedCases = 0;
        gateSuite.failedCases = 1;
        gateSuite.casesJson = "[]";
        suiteRepo.save(gateSuite);

        String listJson = mvc.perform(get("/api/projects").header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        JsonNode pSum = json.readTree(listJson).get(0);
        assertEquals(1, pSum.path("totalRuns").asInt());
        assertEquals(100, pSum.path("latestPassRate").asInt());

        String junitXml = mvc.perform(get("/api/suites/" + realSuite.id + "/junit")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        assertTrue(junitXml.contains("<testsuite"));
        assertTrue(junitXml.contains("TC-1: Home"));

        mvc.perform(get("/api/suites/" + realSuite.id + "/digest")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.passRate").value(100.0));

        mvc.perform(get("/api/suites/" + realSuite.id + "/cases/TC-1/evidence")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.caseId").value("TC-1"));

        // 5. API Key creation, X-API-Key authentication, and revocation
        String keyResp = mvc.perform(post("/api/api-keys")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("name", "CLI Test", "expiresInDays", 30))))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        JsonNode keyNode = json.readTree(keyResp);
        UUID keyId = UUID.fromString(keyNode.path("id").asText());
        String rawApiKey = keyNode.path("apiKey").asText();
        assertTrue(rawApiKey.startsWith("ls_"));

        mvc.perform(get("/api/projects").header("X-API-Key", rawApiKey))
            .andExpect(status().isOk());

        // Bearer ls_... header must also authenticate cleanly without JwtDecoder 401
        mvc.perform(get("/api/projects").header("Authorization", "Bearer " + rawApiKey))
            .andExpect(status().isOk());

        // Invalid API key must return UTF-8 encoded Vietnamese error message
        var badKeyResp = mvc.perform(get("/api/projects").header("X-API-Key", "ls_invalid_000"))
            .andExpect(status().isUnauthorized())
            .andReturn().getResponse();
        assertTrue(badKeyResp.getContentType() != null && badKeyResp.getContentType().toLowerCase().contains("utf-8"));
        assertTrue(badKeyResp.getContentAsString(java.nio.charset.StandardCharsets.UTF_8).contains("API key không hợp lệ hoặc đã bị thu hồi"));

        mvc.perform(delete("/api/api-keys/" + keyId).header("Authorization", "Bearer " + token))
            .andExpect(status().isNoContent());

        mvc.perform(get("/api/projects").header("X-API-Key", rawApiKey))
            .andExpect(status().isUnauthorized());

        // 6. Gate Run must NOT wipe proposedPlan or mutate onboardingStatus/committedCases
        String gateProjResp = mvc.perform(post("/api/projects")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of(
                    "name", "Gate NonMutate",
                    "baseUrl", "http://localhost:3000",
                    "authorizedTarget", true
                ))))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        UUID gateProjectId = UUID.fromString(json.readTree(gateProjResp).path("id").asText());
        List<Map<String, Object>> draftPlan = List.of(Map.of(
            "useCase", "Draft UC",
            "slug", "DRAFT",
            "testCases", List.of(Map.of(
                "id", "TC-DRAFT-1",
                "name", "Draft Case",
                "role", "guest",
                "targetUrl", "http://localhost:3000",
                "actionSteps", List.of(Map.of("kind", "goto", "url", "http://localhost:3000"))
            ))
        ));
        mvc.perform(put("/api/projects/" + gateProjectId + "/plan")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("useCases", draftPlan))))
            .andExpect(status().isOk());

        mvc.perform(post("/api/projects/" + gateProjectId + "/runs")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("caseIds", List.of("TC-DRAFT-1"), "gateRun", true))))
            .andExpect(status().isAccepted())
            .andExpect(jsonPath("$.isGateRun").value(true));

        String gateProjAfter = mvc.perform(get("/api/projects/" + gateProjectId)
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        JsonNode gpNode = json.readTree(gateProjAfter);
        assertEquals("PLAN_PROPOSED", gpNode.path("onboardingStatus").asText());
        assertEquals(1, gpNode.path("proposedPlan").size());
        assertEquals(0, gpNode.path("committedCases").size());

        // Gate Run with unknown caseId must return 400 rather than falling back to crawl
        mvc.perform(post("/api/projects/" + gateProjectId + "/runs")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("caseIds", List.of("NO-SUCH-CASE"), "gateRun", true))))
            .andExpect(status().isBadRequest());

        // Cleanup knowledge delete
        mvc.perform(delete("/api/projects/" + projectId + "/knowledge/" + knowledgeId)
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isNoContent());
    }

    private UUID suiteUserIdFromJwt(String jwtToken) throws Exception {
        String[] parts = jwtToken.split("\\.");
        byte[] payload = java.util.Base64.getUrlDecoder().decode(parts[1]);
        return UUID.fromString(json.readTree(payload).path("sub").asText());
    }
}
