package com.loadsense.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.client.TargetHttpClient;
import com.loadsense.core.dto.ApiDtos.*;
import com.loadsense.core.entity.TestSuite;
import com.loadsense.core.entity.UserAccount;
import com.loadsense.core.repository.*;
import com.loadsense.core.service.*;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.test.context.ActiveProfiles;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
@ActiveProfiles("test")
class ProjectAndSecretVaultTest {
    @Autowired UserAccountRepository users;
    @Autowired TestProjectRepository projects;
    @Autowired ProjectAgentMessageRepository agentMessages;
    @Autowired TestSuiteRepository suites;
    @Autowired TargetPolicy policy;
    @Autowired TargetHttpClient http;
    @Autowired BottleneckProbeService bottleneckProbe;
    @Autowired SimpMessagingTemplate realtime;
    @Autowired SecretVaultService vault;
    @Autowired ObjectMapper json;

    @Test
    void secretVaultEncryptsAndMasksSecretsSafely() {
        String pat = "ghp_secretToken987654321";
        String encPat = vault.encryptString(pat);
        assertThat(encPat).isNotBlank().doesNotContain(pat);
        assertThat(vault.decryptString(encPat)).isEqualTo(pat);

        List<AuthRoleInput> roles = List.of(
            new AuthRoleInput("admin", "http://localhost:3000/login", "admin@example.com", "SuperSecret!99", null, null, null)
        );
        String encRoles = vault.encryptAuthRoles(roles);
        assertThat(encRoles).doesNotContain("SuperSecret!99").doesNotContain("admin@example.com");

        List<AuthRoleMasked> masked = vault.maskAuthRoles(encRoles);
        assertThat(masked).hasSize(1);
        assertThat(masked.get(0).roleName()).isEqualTo("admin");
        assertThat(masked.get(0).hasPassword()).isTrue();
        assertThat(masked.get(0).usernameHint()).startsWith("ad***@example.com");
    }

    @Test
    void projectAgentChatVaultsSecretsAndExplainCaseSendsNameField() throws Exception {
        AtomicReference<String> capturedExplainBody = new AtomicReference<>("");
        HttpServer mockAiSrv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        mockAiSrv.createContext("/agent/projects/chat", ex -> {
            byte[] reqBytes = ex.getRequestBody().readAllBytes();
            JsonNode reqNode = json.readTree(reqBytes);
            String msg = reqNode.path("message").asText("");
            Map<String, Object> resp;
            if (msg.contains("Thêm")) {
                resp = Map.of(
                    "assistantMessage", "Đã thêm 1 test case phân quyền.",
                    "actionType", "MODIFY_PLAN_BY_CHAT",
                    "cardType", "PLAN_DIFF",
                    "cardPayload", Map.of("diff", Map.of("addedCount", 1, "totalCases", 2, "summaryText", "+1 mới")),
                    "updatedState", Map.of("onboardingStatus", "PLAN_PROPOSED")
                );
            } else if (msg.contains("http://127.0.0.1:8080/demo/echo")) {
                resp = Map.of(
                    "assistantMessage", "Đã đề xuất thiết lập cho http://127.0.0.1:8080/demo/echo.",
                    "actionType", "PROPOSE_SETUP",
                    "cardType", "SETUP_PROPOSAL",
                    "cardPayload", Map.of("baseUrl", "http://127.0.0.1:8080/demo/echo", "readyToExplore", true),
                    "updatedState", Map.of("baseUrl", "http://127.0.0.1:8080/demo/echo", "onboardingStatus", "DRAFT")
                );
            } else {
                resp = Map.of(
                    "assistantMessage", "Đã phân tích xong ứng dụng và bảo mật RBAC.",
                    "actionType", "SETUP_AND_RECON",
                    "cardType", "CLARIFICATION",
                    "cardPayload", Map.of("questions", List.of(), "detectedRoles", List.of("guest", "admin")),
                    "updatedState", Map.of("onboardingStatus", "ANALYZED")
                );
            }
            byte[] bytes = json.writeValueAsBytes(resp);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, bytes.length);
            try (var out = ex.getResponseBody()) { out.write(bytes); }
        });
        mockAiSrv.createContext("/explain-suite-case", ex -> {
            capturedExplainBody.set(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] bytes = json.writeValueAsBytes(Map.of(
                "previewSummary", "Trang đăng nhập chính",
                "errorExplanation", "Trả về HTTP 400 do thiếu email",
                "causeAnalysis", "Thiếu kiểm tra rỗng trên client",
                "fixSuggestions", "Thêm required attribute",
                "fixPrompt", "Add email validation",
                "analysisMode", "model"
            ));
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, bytes.length);
            try (var out = ex.getResponseBody()) { out.write(bytes); }
        });
        mockAiSrv.start();

        try {
            UserAccount user = new UserAccount();
            user.username = "proj_" + UUID.randomUUID().toString().substring(0, 8);
            user.passwordHash = "$2a$10$dummyhashdummyhashdummyhashdummyhashdummyhashdummy";
            user = users.save(user);

            AiClient mockAi = new AiClient("http://127.0.0.1:" + mockAiSrv.getAddress().getPort(), "test-tok", json);
            TestSuiteService suiteSvc = new TestSuiteService(suites, policy, http, mockAi, json, bottleneckProbe, realtime, agentMessages);
            TestProjectService projSvc = new TestProjectService(projects, agentMessages, suites, suiteSvc, vault, policy, mockAi, json);

            TestProjectDetail created = projSvc.create(user.id, new CreateProjectRequest(
                "Shop Demo", "E2E", "http://127.0.0.1:8080/demo/echo",
                "https://github.com/org/private-shop", "main", "ghp_topSecretPatValue",
                "# PRD", List.of(), true
            ));
            assertThat(created.hasGithubToken()).isTrue();
            assertThat(json.writeValueAsString(created)).doesNotContain("ghp_topSecretPatValue");

            ProjectAgentChatResponseDto chat1 = projSvc.agentChat(user.id, created.id(), new ProjectAgentChatRequestDto(
                "Kiểm tra giúp tôi",
                null,
                new ProjectAgentAttachmentsDto(
                    null, null, null, null, null,
                    List.of(new AuthRoleInput("admin", "http://127.0.0.1:8080/login", "admin@shop.local", "UltraSecretPwd99", null, null, null))
                )
            ));
            assertThat(chat1.assistantMessage().cardType()).isEqualTo("CLARIFICATION");
            assertThat(chat1.project().authRoles()).hasSize(1);
            assertThat(projects.findById(created.id()).orElseThrow().authProfilesEnc)
                .doesNotContain("UltraSecretPwd99");
            assertThat(vault.decryptAuthRoles(projects.findById(created.id()).orElseThrow().authProfilesEnc))
                .extracting(AuthRoleInput::username).containsExactly("admin@shop.local");
            String allMsgsJson = json.writeValueAsString(projSvc.getMessages(user.id, created.id()));
            assertThat(allMsgsJson).doesNotContain("UltraSecretPwd99").doesNotContain("ghp_topSecretPatValue");
            TestProjectDetail afterDelete = projSvc.deleteAuthRole(user.id, created.id(), "admin");
            assertThat(afterDelete.authRoles()).isEmpty();

            // Test explainCase sends "name" and NOT "caseName"
            TestSuite s = new TestSuite();
            s.userId = user.id;
            s.projectId = created.id();
            s.name = "Run 1";
            s.targetUrl = "http://127.0.0.1:8080/demo/echo";
            s.planYaml = "useCases: []";
            s.casesJson = json.writeValueAsString(List.of(new SuiteUseCaseGroup(
                "UC01", "UC01",
                List.of(new SuiteTestCase("UC01-TC01", "High", "Login Form", "Check login", s.targetUrl, "POST", List.of("Open"), "FAILED", null, 50L, "HTTP 400", List.of(), null, "", null))
            )));
            s.totalCases = 1;
            s = suites.save(s);

            TestSuiteView explained = suiteSvc.explainCase(user.id, s.id, "UC01-TC01");
            JsonNode sentJson = json.readTree(capturedExplainBody.get());
            assertThat(sentJson.has("name")).isTrue();
            assertThat(sentJson.has("caseName")).isFalse();
            assertThat(explained.useCases().get(0).testCases().get(0).diagnosis().aiGenerated()).isTrue();

            // Test TestSprite-style conversational creation, selective Apply/Reject plan diff, and Sessions
            TestProjectDetail conv = projSvc.createConversational(user.id, new ConversationalProjectRequest(
                "Hãy kiểm thử cổng web http://127.0.0.1:8080/demo/echo và đăng nhập",
                null, null, "UI", "STAGING", null, null, null, null, List.of(), true
            ));
            assertThat(conv.onboardingStatus()).isEqualTo("DRAFT");
            assertThat(conv.baseUrl()).isEqualTo("http://127.0.0.1:8080/demo/echo");
            assertThat(conv.messages()).hasSize(2);
            assertThat(conv.messages().get(1).cardType()).isEqualTo("SETUP_PROPOSAL");

            List<Map<String, Object>> proposed = List.of(Map.of(
                "useCase", "UC01", "slug", "UC01",
                "testCases", List.of(
                    Map.of("id", "TC-1", "name", "Home render", "targetUrl", "http://127.0.0.1:8080/demo/echo", "httpMethod", "GET"),
                    Map.of("id", "TC-2", "name", "Login invalid", "targetUrl", "http://127.0.0.1:8080/demo/echo", "httpMethod", "POST")
                )
            ));
            conv = projSvc.updatePlanDirect(user.id, conv.id(), new UpdateProjectPlanRequest(proposed));
            assertThat(conv.proposedPlan()).hasSize(1);

            ApplyPlanResponseDto applied = projSvc.applyProposedPlan(user.id, conv.id(), new ApplyPlanRequest(List.of("TC-1"), false, false, "STANDARD"));
            assertThat(applied.project().proposedPlan()).isEmpty();
            assertThat(applied.project().committedCases()).hasSize(1);
            List<?> committedTcs = (List<?>) applied.project().committedCases().get(0).get("testCases");
            assertThat(committedTcs).hasSize(1);

            // Reject removes pending proposal without wiping committedCases
            projSvc.updatePlanDirect(user.id, conv.id(), new UpdateProjectPlanRequest(proposed));
            TestProjectDetail afterReject = projSvc.rejectProposedPlan(user.id, conv.id(), "Thừa case");
            assertThat(afterReject.proposedPlan()).isEmpty();
            assertThat(afterReject.committedCases()).hasSize(1);

            // Sessions isolate chat threads while preserving committedCases
            TestProjectDetail newSess = projSvc.createSession(user.id, conv.id());
            assertThat(newSess.activeSessionId()).isNotEqualTo("session-1");
            assertThat(newSess.sessions()).hasSize(2);
            assertThat(newSess.committedCases()).hasSize(1);
            assertThat(newSess.messages()).hasSize(1);

            // URL-less Draft onboarding + safe URL binding via agentChat
            TestProjectDetail urlLessDraft = projSvc.createConversational(user.id, new ConversationalProjectRequest(
                "Xin chào, mình mới học test, bắt đầu như thế nào?",
                null, null, "UI", "STAGING", null, null, null, null, List.of(), false
            ));
            assertThat(urlLessDraft.onboardingStatus()).isEqualTo("DRAFT");
            assertThat(urlLessDraft.name()).isEqualTo("Dự án mới");
            assertThat(urlLessDraft.baseUrl()).isEmpty();
            assertThat(urlLessDraft.messages()).hasSize(2);
            assertThat(urlLessDraft.messages().get(1).cardType()).isEqualTo("ONBOARDING_GUIDE");

            ProjectAgentChatResponseDto boundUrl = projSvc.agentChat(user.id, urlLessDraft.id(), new ProjectAgentChatRequestDto(
                "Kiểm thử thử trang http://127.0.0.1:8080/demo/echo giúp mình",
                null,
                null
            ));
            assertThat(boundUrl.project().baseUrl()).isEqualTo("http://127.0.0.1:8080/demo/echo");
            assertThat(boundUrl.project().name()).isEqualTo("127.0.0.1:8080");

            // SPA hash-routed URLs (#/) are allowed while preserving host/SSRF policy
            assertThat(policy.validateEndpointForProbe("http://127.0.0.1:8080/demo/echo#/todos", "GET", Map.of(), null, user.id, true).toString())
                .isEqualTo("http://127.0.0.1:8080/demo/echo#/todos");
        } finally {
            mockAiSrv.stop(0);
        }
    }
}
