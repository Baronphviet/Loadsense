package com.loadsense.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.dto.ApiDtos.ApplyPlanRequest;
import com.loadsense.core.dto.ApiDtos.ApplyPlanResponseDto;
import com.loadsense.core.dto.ApiDtos.StartAutonomousSuiteRequest;
import com.loadsense.core.dto.ApiDtos.StartProjectRunRequest;
import com.loadsense.core.entity.TestProject;
import com.loadsense.core.entity.UserAccount;
import com.loadsense.core.repository.TestProjectRepository;
import com.loadsense.core.repository.TestSuiteRepository;
import com.loadsense.core.repository.UserAccountRepository;
import com.loadsense.core.service.TestProjectService;
import com.loadsense.core.service.TestSuiteService;
import com.loadsense.core.service.ApiException;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.verifyNoInteractions;

@SpringBootTest
@ActiveProfiles("test")
class ProjectApplyFunctionalRunTest {
    @Autowired TestProjectService projectService;
    @Autowired TestSuiteService suiteService;
    @Autowired TestProjectRepository projects;
    @Autowired TestSuiteRepository suites;
    @Autowired UserAccountRepository users;
    @Autowired PlatformTransactionManager transactions;
    @Autowired ObjectMapper json;
    @MockBean AiClient agent;

    @Test
    void applyAndRunStartsFunctionalAgentAfterCommit() throws Exception {
        TestProject project = projectWithProposal();
        var started = new CompletableFuture<AgentCall>();
        doAnswer(call -> {
            var persistedProject = projects.findById(project.id).orElseThrow();
            started.complete(new AgentCall(
                call.getArgument(0), json.valueToTree(call.getArgument(1)),
                persistedProject.committedCasesJson,
                suites.findByProjectIdAndUserIdOrderByUpdatedAtDesc(project.id, project.userId).size()
            ));
            Consumer<JsonNode> emit = call.getArgument(2);
            emit.accept(json.readTree("""
                {"type":"RUN_SUMMARY","useCases":[{"useCase":"Shop","slug":"SHOP","testCases":[{
                  "id":"TC-1","name":"Open shop","priority":"Medium","targetUrl":"http://127.0.0.1/shop",
                  "httpMethod":"GET","steps":["Open shop"],"status":"PASSED"
                }]}],"findings":[],"capturedEndpoints":[],"scopeSummary":{
                  "mode":"FUNCTIONAL","promptScope":"","strictBoundary":true,
                  "requestedUseCases":[{"ucId":"SHOP","title":"Shop"}]
                 }}
                """));
            return null;
        }).when(agent).streamNdjson(anyString(), any(), any(), any());

        ApplyPlanResponseDto response = new TransactionTemplate(transactions).execute(tx -> {
            var applied = projectService.applyProposedPlan(project.userId, project.id, request());
            assertThat(applied.startedRun()).isNotNull();
            assertThatThrownBy(() -> started.get(500, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            return applied;
        });

        AgentCall call = started.get(5, TimeUnit.SECONDS);
        assertThat(call.path()).isEqualTo("/browser-agent/run-functional-stream");
        assertThat(call.body().path("plannedCases").get(0).path("testCases").get(0).path("id").asText()).isEqualTo("TC-1");
        assertThat(call.body().has("authProfiles")).isFalse();
        assertThat(call.committedCases()).contains("TC-1");
        assertThat(call.visibleRuns()).isEqualTo(1);

        UUID suiteId = response.startedRun().id();
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        String status = suites.findById(suiteId).orElseThrow().runStatus;
        while (status.startsWith("RUNNING") && System.nanoTime() < deadline) {
            Thread.sleep(20);
            status = suites.findById(suiteId).orElseThrow().runStatus;
        }
        assertThat(status).isEqualTo("COMPLETED");
        assertThat(suites.findById(suiteId).orElseThrow().passedCases).isEqualTo(1);
    }

    @Test
    void rolledBackPlanDoesNotStartAgentOrPersistRun() throws Exception {
        TestProject project = projectWithProposal();
        var invoked = new CountDownLatch(1);
        doAnswer(call -> {
            invoked.countDown();
            return null;
        }).when(agent).streamNdjson(anyString(), any(), any(), any());

        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            projectService.applyProposedPlan(project.userId, project.id, request());
            tx.setRollbackOnly();
        });

        assertThat(invoked.await(500, TimeUnit.MILLISECONDS)).isFalse();
        assertThat(suites.findByProjectIdAndUserIdOrderByUpdatedAtDesc(project.id, project.userId)).isEmpty();
        assertThat(projects.findById(project.id).orElseThrow().proposedPlanJson).contains("TC-1");
    }

    @Test
    void stoppedQueuedRunNeverCallsBrowserAgent() throws Exception {
        TestProject project = projectWithProposal();
        var workersBusy = new CountDownLatch(2);
        var releaseWorkers = new CountDownLatch(1);
        var sentinelStarted = new CountDownLatch(1);
        var cancelledStarted = new CountDownLatch(1);
        doAnswer(call -> {
            Map<String, Object> body = call.getArgument(1);
            String scope = (String) body.get("promptScope");
            if ("blocking".equals(scope)) {
                workersBusy.countDown();
                releaseWorkers.await(5, TimeUnit.SECONDS);
            } else if ("sentinel".equals(scope)) {
                sentinelStarted.countDown();
            } else if ("cancelled".equals(scope)) {
                cancelledStarted.countDown();
            }
            return null;
        }).when(agent).streamNdjson(anyString(), any(), any(), any());

        suiteService.startFunctionalSuite(project.userId, suiteRequest("blocking"));
        suiteService.startFunctionalSuite(project.userId, suiteRequest("blocking"));
        try {
            assertThat(workersBusy.await(5, TimeUnit.SECONDS)).isTrue();
            var queued = suiteService.startFunctionalSuite(project.userId, suiteRequest("cancelled"));
            assertThat(suiteService.stopAutonomousSuite(project.userId, queued.id()).runStatus()).isEqualTo("STOPPED");
            suiteService.startFunctionalSuite(project.userId, suiteRequest("sentinel"));
            releaseWorkers.countDown();
            assertThat(sentinelStarted.await(5, TimeUnit.SECONDS)).isTrue();
            assertThat(cancelledStarted.await(300, TimeUnit.MILLISECONDS)).isFalse();
            assertThat(suiteService.get(project.userId, queued.id()).runStatus()).isEqualTo("STOPPED");
        } finally {
            releaseWorkers.countDown();
        }
    }

    @Test
    void stoppingActiveRunCancelsItsStreamAndDiscardsLateEvents() throws Exception {
        TestProject project = projectWithProposal();
        var stream = new CompletableFuture<CompletableFuture<Void>>();
        var lateEventDelivered = new CountDownLatch(1);
        doAnswer(call -> {
            CompletableFuture<Void> cancellation = call.getArgument(3);
            stream.complete(cancellation);
            cancellation.get(5, TimeUnit.SECONDS);
            Consumer<JsonNode> emit = call.getArgument(2);
            emit.accept(json.readTree("""
                {"type":"RUN_SUMMARY","useCases":[],"findings":[],"capturedEndpoints":[],"scopeSummary":{
                  "mode":"FUNCTIONAL","strictBoundary":true,"requestedUseCases":[]
                }}
                """));
            lateEventDelivered.countDown();
            return null;
        }).when(agent).streamNdjson(anyString(), any(), any(), any());

        var running = suiteService.startFunctionalSuite(project.userId, suiteRequest("active"));
        var cancellation = stream.get(5, TimeUnit.SECONDS);
        assertThat(suiteService.stopAutonomousSuite(project.userId, running.id()).runStatus()).isEqualTo("STOPPED");
        assertThat(cancellation).isCompleted();
        assertThat(lateEventDelivered.await(5, TimeUnit.SECONDS)).isTrue();
        var stopped = suiteService.get(project.userId, running.id());
        assertThat(stopped.runStatus()).isEqualTo("STOPPED");
        assertThat(stopped.scopeSummary()).isNull();
    }

    @Test
    void unknownSelectedCaseDoesNotStartAnUnscopedRun() {
        TestProject project = projectWithProposal();
        assertThatThrownBy(() -> projectService.startProjectRun(project.userId, project.id,
            new StartProjectRunRequest(null, List.of("removed-case"), false, "STANDARD")))
            .isInstanceOf(ApiException.class);
        verifyNoInteractions(agent);
        assertThat(suites.findByProjectIdAndUserIdOrderByUpdatedAtDesc(project.id, project.userId)).isEmpty();
        assertThat(projects.findById(project.id).orElseThrow().proposedPlanJson).contains("TC-1");
    }

    private StartAutonomousSuiteRequest suiteRequest(String scope) {
        return new StartAutonomousSuiteRequest("http://127.0.0.1/shop", "Shop", scope, true, 1, false, "STANDARD");
    }

    private TestProject projectWithProposal() {
        UserAccount user = new UserAccount();
        user.username = "apply_" + UUID.randomUUID().toString().substring(0, 8);
        user.passwordHash = "unused-test-hash";
        TestProject project = new TestProject();
        project.userId = users.save(user).id;
        project.name = "Test shop";
        project.baseUrl = "http://127.0.0.1/shop";
        project.onboardingStatus = "PLAN_PROPOSED";
        project.proposedPlanJson = """
            [{"useCase":"Shop","slug":"SHOP","testCases":[{"id":"TC-1","name":"Open shop"}]}]
            """;
        return projects.save(project);
    }

    private ApplyPlanRequest request() {
        return new ApplyPlanRequest(List.of("TC-1"), true, false, "STANDARD");
    }

    private record AgentCall(String path, JsonNode body, String committedCases, int visibleRuns) {}
}
