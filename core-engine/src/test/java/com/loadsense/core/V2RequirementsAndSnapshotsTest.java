package com.loadsense.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.entity.TestPlanVersion;
import com.loadsense.core.repository.TestPlanVersionRepository;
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
class V2RequirementsAndSnapshotsTest {
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired TestPlanVersionRepository planVersionRepo;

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
    void requirementsCrudAndImmutablePlanSnapshotsWork() throws Exception {
        String token = registerAndToken("v2_" + UUID.randomUUID().toString().substring(0, 8));
        String pResp = mvc.perform(post("/api/projects")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of(
                    "name", "ShopBench V2",
                    "baseUrl", "http://127.0.0.1:4199",
                    "authorizedTarget", true
                ))))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        UUID projectId = UUID.fromString(json.readTree(pResp).path("id").asText());

        // 1. Upsert a SPECIFIED requirement
        mvc.perform(put("/api/projects/" + projectId + "/requirements/REQ-001")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of(
                    "title", "Admin only pricing",
                    "description", "Only admin can update product prices",
                    "sourceCitation", "PRD §2",
                    "originType", "SPECIFIED",
                    "roles", List.of("user", "admin"),
                    "acceptanceCriteria", List.of("User receives HTTP 403"),
                    "priority", "CRITICAL",
                    "confirmationStatus", "CONFIRMED"
                ))))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.reqCode").value("REQ-001"))
            .andExpect(jsonPath("$.originType").value("SPECIFIED"))
            .andExpect(jsonPath("$.confirmationStatus").value("CONFIRMED"));

        // 2. List requirements
        mvc.perform(get("/api/projects/" + projectId + "/requirements")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(1));

        // 3. Save a proposed plan and apply it -> creates immutable TestPlanVersion snapshot v1
        Map<String, Object> planGroup = Map.of(
            "useCase", "REQ-001 · RBAC",
            "slug", "REQ-001",
            "testCases", List.of(Map.of(
                "id", "REQ-001-RBAC-01",
                "requirementCode", "REQ-001",
                "name", "Block user PATCH admin price",
                "targetUrl", "http://127.0.0.1:4199/admin/products",
                "selected", true
            ))
        );
        mvc.perform(put("/api/projects/" + projectId + "/plan")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("useCases", List.of(planGroup)))))
            .andExpect(status().isOk());

        mvc.perform(post("/api/projects/" + projectId + "/plan/apply")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("runImmediately", false))))
            .andExpect(status().isOk());

        // 4. Verify plan-versions endpoint returns v1 containing snapshot of REQ-001
        String pvResp = mvc.perform(get("/api/projects/" + projectId + "/plan-versions")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(1))
            .andExpect(jsonPath("$[0].versionNumber").value(1))
            .andReturn().getResponse().getContentAsString();
        JsonNode pvArr = json.readTree(pvResp);
        assertEquals("REQ-001", pvArr.get(0).path("requirementsSnapshot").get(0).path("reqCode").asText());

        // 5. Updating requirement later does NOT mutate historical snapshot v1
        mvc.perform(put("/api/projects/" + projectId + "/requirements/REQ-001")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of(
                    "title", "Admin only pricing (UPDATED v2)"
                ))))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.title").value("Admin only pricing (UPDATED v2)"));

        List<TestPlanVersion> versions = planVersionRepo.findByProjectIdOrderByVersionNumberDesc(projectId);
        assertEquals(1, versions.size());
        assertTrue(versions.get(0).requirementsSnapshotJson.contains("Admin only pricing"));
        assertFalse(versions.get(0).requirementsSnapshotJson.contains("UPDATED v2"));
    }
}
