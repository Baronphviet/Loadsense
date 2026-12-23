package com.loadsense.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.entity.TestSuite;
import com.loadsense.core.repository.TestSuiteRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;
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
class ThesisMilestone2BugTicketAndInvestigateTest {
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired TestSuiteRepository suiteRepo;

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
    void investigateNeverAutoCreatesBugsAndManualBugTicketsCrudAndCancelWork() throws Exception {
        String token = registerAndToken("tm2_" + UUID.randomUUID().toString().substring(0, 8));
        String otherToken = registerAndToken("tm2o_" + UUID.randomUUID().toString().substring(0, 8));
        UUID ownerId = userIdFromJwt(token);

        String pResp = mvc.perform(post("/api/projects")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of(
                    "name", "ShopQA",
                    "baseUrl", "http://localhost:3000",
                    "authorizedTarget", true
                ))))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        UUID projectId = UUID.fromString(json.readTree(pResp).path("id").asText());

        // Seed a suite with 1 FAILED case
        TestSuite s = new TestSuite();
        s.userId = ownerId;
        s.projectId = projectId;
        s.name = "M2 Suite";
        s.targetUrl = "http://localhost:3000";
        s.planYaml = "name: M2 Suite\n";
        s.runStatus = "COMPLETED";
        s.totalCases = 1;
        s.failedCases = 1;
        s.lastRunAt = Instant.now();
        Map<String, Object> tcMap = new java.util.LinkedHashMap<>();
        tcMap.put("id", "CORE-002");
        tcMap.put("priority", "High");
        tcMap.put("name", "Thanh toán giỏ hàng");
        tcMap.put("description", "Trả HTTP 200 và hiển thị mã đơn hàng");
        tcMap.put("targetUrl", "http://localhost:3000/checkout");
        tcMap.put("httpMethod", "POST");
        tcMap.put("steps", List.of("Mở /checkout", "Bấm thanh toán"));
        tcMap.put("status", "FAILED");
        tcMap.put("latencyMs", 250);
        tcMap.put("failureSummary", "HTTP 500 Internal Server Error");
        tcMap.put("runLog", List.of(
            Map.of("stepNumber", 1, "action", "Mở /checkout", "status", "PASSED", "durationMs", 80, "detail", "OK", "screenshot", "/api/projects/" + projectId + "/media/runs/s1/CORE-002/step-1.jpg"),
            Map.of("stepNumber", 2, "action", "Bấm thanh toán", "status", "FAILED", "durationMs", 170, "detail", "HTTP 500", "screenshot", "/api/projects/" + projectId + "/media/runs/s1/CORE-002/step-2.jpg")
        ));
        tcMap.put("preview", Map.of("finalUrl", "http://localhost:3000/checkout", "httpStatus", 500, "latencyMs", 250, "contentType", "text/html", "contentBytes", 120, "pageTitle", "Error", "headings", List.of(), "excerpt", "Server Error"));

        s.casesJson = json.writeValueAsString(List.of(Map.of(
            "useCase", "UC-01 Checkout",
            "slug", "UC01",
            "testCases", List.of(tcMap)
        )));
        s = suiteRepo.save(s);

        // 1. Investigate CAUSE, FIX, TICKET_DRAFT -> zero auto-created Bug Tickets
        String invResp = mvc.perform(post("/api/suites/" + s.id + "/cases/CORE-002/investigate")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("mode", "TICKET_DRAFT"))))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.caseId").value("CORE-002"))
            .andExpect(jsonPath("$.causeCategory").value("HTTP_5XX"))
            .andExpect(jsonPath("$.ticketDraft.evidenceFrames[0]").value("/api/projects/" + projectId + "/media/runs/s1/CORE-002/step-2.jpg"))
            .andReturn().getResponse().getContentAsString();
        JsonNode invNode = json.readTree(invResp);
        String fp = invNode.path("ticketDraft").path("fingerprint").asText();
        assertFalse(fp.isBlank());

        mvc.perform(get("/api/projects/" + projectId + "/bugs")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(0));

        // 2. Manual Ticket Bug creation -> BUG-001
        Map<String, Object> createReq = new java.util.LinkedHashMap<>();
        createReq.put("suiteId", s.id.toString());
        createReq.put("caseId", "CORE-002");
        createReq.put("caseName", "Thanh toán giỏ hàng");
        createReq.put("title", "[CORE-002] HTTP 500 khi thanh toán");
        createReq.put("severity", "CRITICAL");
        createReq.put("targetUrl", "http://localhost:3000/checkout");
        createReq.put("rootCause", invNode.path("rootCause").asText());
        createReq.put("proposedFix", invNode.path("proposedFix").asText());
        createReq.put("fixPrompt", invNode.path("fixPrompt").asText());
        createReq.put("evidenceFrames", List.of("/api/projects/" + projectId + "/media/runs/s1/CORE-002/step-2.jpg"));
        createReq.put("fingerprint", fp);
        String bugResp = mvc.perform(post("/api/projects/" + projectId + "/bugs")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(createReq)))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.ticketCode").value("BUG-001"))
            .andExpect(jsonPath("$.status").value("OPEN"))
            .andReturn().getResponse().getContentAsString();
        UUID bugId = UUID.fromString(json.readTree(bugResp).path("id").asText());

        // 3. Duplicate fingerprint while OPEN updates instead of creating BUG-002
        mvc.perform(post("/api/projects/" + projectId + "/bugs")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(createReq)))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.ticketCode").value("BUG-001"));

        mvc.perform(get("/api/projects/" + projectId + "/bugs")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(1));

        // 4. PATCH status -> RESOLVED and filter check
        mvc.perform(patch("/api/projects/" + projectId + "/bugs/" + bugId)
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("status", "RESOLVED"))))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.status").value("RESOLVED"));

        mvc.perform(get("/api/projects/" + projectId + "/bugs?status=RESOLVED&severity=CRITICAL")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(1));

        mvc.perform(get("/api/projects/" + projectId + "/bugs?status=OPEN")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(0));

        // 5. Cancel chat endpoint & ownership isolation
        mvc.perform(post("/api/projects/" + projectId + "/agent/cancel")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.projectId").value(projectId.toString()));

        mvc.perform(post("/api/projects/" + projectId + "/agent/cancel")
                .header("Authorization", "Bearer " + otherToken))
            .andExpect(status().isNotFound());

        // 6. Delete bug ticket
        mvc.perform(delete("/api/projects/" + projectId + "/bugs/" + bugId)
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isNoContent());

        mvc.perform(get("/api/projects/" + projectId + "/bugs")
                .header("Authorization", "Bearer " + token))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(0));
    }
}
