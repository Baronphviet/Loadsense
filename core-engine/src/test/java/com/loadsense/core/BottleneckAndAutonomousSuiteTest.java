package com.loadsense.core;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.client.TargetHttpClient;
import com.loadsense.core.dto.ApiDtos.BottleneckReportDto;
import com.loadsense.core.dto.ApiDtos.FindingDto;
import com.loadsense.core.dto.ApiDtos.StartAutonomousSuiteRequest;
import com.loadsense.core.dto.ApiDtos.TestSuiteView;
import com.loadsense.core.repository.ApprovedTargetHostRepository;
import com.loadsense.core.repository.TestSuiteRepository;
import com.loadsense.core.repository.UserAccountRepository;
import com.loadsense.core.entity.UserAccount;
import com.loadsense.core.service.BottleneckProbeService;
import com.loadsense.core.service.TargetPolicy;
import com.loadsense.core.service.TestSuiteService;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.test.context.ActiveProfiles;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
@ActiveProfiles("test")
class BottleneckAndAutonomousSuiteTest {

    @Autowired TargetPolicy policy;
    @Autowired TargetHttpClient http;
    @Autowired BottleneckProbeService bottleneckProbe;
    @Autowired TestSuiteRepository suites;
    @Autowired UserAccountRepository users;
    @Autowired ObjectMapper json;
    @Autowired SimpMessagingTemplate realtime;

    @Test
    void identifiesBottleneckEndpointAndSafeThroughput() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(Executors.newFixedThreadPool(16));
        AtomicInteger slowActive = new AtomicInteger();

        server.createContext("/api/fast-home", ex -> {
            byte[] b = "ok".getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(200, b.length);
            try (var out = ex.getResponseBody()) { out.write(b); }
        });
        server.createContext("/api/slow-search", ex -> {
            int conc = slowActive.incrementAndGet();
            try {
                Thread.sleep(conc >= 2 ? 180 : 75);
                int status = conc >= 3 ? 503 : 200;
                byte[] b = (status == 200 ? "ok" : "overloaded").getBytes(StandardCharsets.UTF_8);
                ex.sendResponseHeaders(status, b.length);
                try (var out = ex.getResponseBody()) { out.write(b); }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                slowActive.decrementAndGet();
            }
        });
        server.start();

        try {
            UserAccount user = new UserAccount();
            user.username = "probe_" + UUID.randomUUID().toString().substring(0, 8);
            user.passwordHash = "$2a$10$dummyhashdummyhashdummyhashdummyhashdummyhashdummy";
            user = users.save(user);

            String base = "http://127.0.0.1:" + server.getAddress().getPort();
            List<BottleneckProbeService.ProbeEndpoint> eps = List.of(
                new BottleneckProbeService.ProbeEndpoint("GET", base + "/api/fast-home", 5.0),
                new BottleneckProbeService.ProbeEndpoint("GET", base + "/api/slow-search", 15.0)
            );
            List<BottleneckProbeService.ProbeStage> stages = List.of(
                new BottleneckProbeService.ProbeStage(6, 1, 2),
                new BottleneckProbeService.ProbeStage(45, 2, 12),
                new BottleneckProbeService.ProbeStage(90, 2, 16)
            );

            BottleneckReportDto report = bottleneckProbe.runProbeWithStages(
                user.id, eps, "QUICK", stages, () -> false, sample -> {}
            );
            assertThat(report.endpointRankings()).hasSize(2);
            assertThat(report.primaryBottleneckEndpoint()).contains("/api/slow-search");
            assertThat(report.safeThroughputRps()).isGreaterThan(0);
            assertThat(report.verdictHeadline()).contains("/api/slow-search");
        } finally {
            server.stop(0);
        }
    }

    @Test
    void streamsAutonomousBrowserRunAndChainsToBottleneckProbe() throws Exception {
        var targetSrv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        targetSrv.createContext("/shop", ex -> {
            byte[] b = "<html><title>Shop</title><body>OK</body></html>".getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(200, b.length);
            try (var out = ex.getResponseBody()) { out.write(b); }
        });
        targetSrv.start();
        String targetUrl = "http://127.0.0.1:" + targetSrv.getAddress().getPort() + "/shop";

        var mockAgentSrv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        mockAgentSrv.createContext("/browser-agent/run-stream", ex -> {
            FindingDto sampleFinding = new FindingDto(
                "FND-001", "UC01-TC01", "HTTP_400_BAD_REQUEST", "HTTP_CONTRACT", "HIGH",
                "HTTP 400 Bad Request test", "POST " + targetUrl, 400,
                List.of("1. Open"), "HTTP 400", "Breaks submit", "Fix schema", "Fix it"
            );
            String ndjson = String.join("\n",
                json.writeValueAsString(java.util.Map.of(
                    "type", "PLAN_CREATED",
                    "scopeSummary", java.util.Map.of("mode", "SCOPED", "promptScope", "Test shop", "strictBoundary", true, "requestedUseCases", List.of()),
                    "useCases", List.of(java.util.Map.of(
                        "useCase", "UC-01 · Shop", "slug", "UC01",
                        "testCases", List.of(java.util.Map.of(
                            "id", "UC01-TC01", "priority", "High", "name", "Open shop", "description", "Open",
                            "targetUrl", targetUrl, "httpMethod", "GET", "steps", List.of("Open"), "status", "PLANNED"
                        ))
                    ))
                )),
                json.writeValueAsString(java.util.Map.of(
                    "type", "FINDING_DETECTED",
                    "finding", sampleFinding
                )),
                json.writeValueAsString(java.util.Map.of(
                    "type", "RUN_SUMMARY",
                    "useCases", List.of(java.util.Map.of(
                        "useCase", "UC-01 · Shop", "slug", "UC01",
                        "testCases", List.of(java.util.Map.ofEntries(
                            java.util.Map.entry("id", "UC01-TC01"),
                            java.util.Map.entry("priority", "High"),
                            java.util.Map.entry("name", "Open shop"),
                            java.util.Map.entry("description", "Open"),
                            java.util.Map.entry("targetUrl", targetUrl),
                            java.util.Map.entry("httpMethod", "GET"),
                            java.util.Map.entry("steps", List.of("Open")),
                            java.util.Map.entry("status", "FAILED"),
                            java.util.Map.entry("latencyMs", 25)
                        ))
                    )),
                    "findings", List.of(sampleFinding),
                    "capturedEndpoints", List.of(java.util.Map.of("method", "GET", "url", targetUrl, "baselineLatencyMs", 15)),
                    "scopeSummary", java.util.Map.of("mode", "SCOPED", "promptScope", "Test shop", "strictBoundary", true, "requestedUseCases", List.of())
                ))
            ) + "\n";
            byte[] bytes = ndjson.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/x-ndjson");
            ex.sendResponseHeaders(200, bytes.length);
            try (var out = ex.getResponseBody()) { out.write(bytes); }
        });
        mockAgentSrv.start();

        try {
            UserAccount user = new UserAccount();
            user.username = "auto_" + UUID.randomUUID().toString().substring(0, 8);
            user.passwordHash = "$2a$10$dummyhashdummyhashdummyhashdummyhashdummyhashdummy";
            user = users.save(user);

            AiClient mockAi = new AiClient("http://127.0.0.1:" + mockAgentSrv.getAddress().getPort(), "test-tok", json);
            TestSuiteService svc = new TestSuiteService(suites, policy, http, mockAi, json, bottleneckProbe, realtime);

            TestSuiteView created = svc.startAutonomousSuite(user.id, new StartAutonomousSuiteRequest(
                targetUrl, "Auto Shop", "Test shop", true, 5, true, "QUICK"
            ));
            assertThat(created.runStatus()).isEqualTo("RUNNING_BROWSER");

            TestSuiteView current = created;
            long deadline = System.currentTimeMillis() + 20000;
            while (System.currentTimeMillis() < deadline && current.runStatus().startsWith("RUNNING")) {
                Thread.sleep(250);
                current = svc.get(user.id, created.id());
            }

            assertThat(current.runStatus()).isEqualTo("COMPLETED");
            assertThat(current.findings()).hasSize(1);
            assertThat(current.findings().get(0).ruleId()).isEqualTo("HTTP_400_BAD_REQUEST");
            assertThat(current.bottleneckReport()).isNotNull();
            assertThat(current.bottleneckReport().safeThroughputRps()).isGreaterThan(0);
        } finally {
            mockAgentSrv.stop(0);
            targetSrv.stop(0);
        }
    }
}
