package com.loadsense.core;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.client.TargetHttpClient;
import com.loadsense.core.dto.ApiDtos.ConfigRequest;
import com.loadsense.core.dto.ApiDtos.ExecutionEvent;
import com.loadsense.core.dto.ApiDtos.StartRequest;
import com.loadsense.core.entity.UserAccount;
import com.loadsense.core.repository.UserAccountRepository;
import com.loadsense.core.service.AuthService;
import com.loadsense.core.service.ExecutionStore;
import com.loadsense.core.service.LoadEngine;
import com.loadsense.core.service.TargetPolicy;
import com.loadsense.core.service.TestConfigService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.test.context.ActiveProfiles;

import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@SpringBootTest
@ActiveProfiles("test")
class AutomaticReportTest {
    @Autowired UserAccountRepository users;
    @Autowired TestConfigService configs;
    @Autowired ExecutionStore store;
    @Autowired TargetPolicy targets;
    @Autowired AuthService auth;
    @Autowired ObjectMapper json;

    @Test
    void terminalExecutionPublishesWithPendingAiReportAlreadyPersisted() throws Exception {
        var user = new UserAccount();
        user.username = "reports_" + UUID.randomUUID().toString().substring(0, 8);
        user.passwordHash = "unused-test-hash";
        UUID owner = users.save(user).id;
        var config = configs.create(owner, new ConfigRequest(
            "Simulated execution", "http://127.0.0.1/simulated", "GET", Map.of(), null, 1, 1, 1, 100
        ));
        var realtime = mock(SimpMessagingTemplate.class);
        var agent = mock(AiClient.class);
        var firstTerminalReport = new CompletableFuture<String>();
        var finalReport = new CompletableFuture<String>();
        var allowAiResult = new CountDownLatch(1);
        when(agent.configured()).thenReturn(true);
        when(agent.available()).thenReturn(true);
        when(agent.call(eq("/analyze-log"), any())).thenAnswer(invocation -> {
            allowAiResult.await(5, TimeUnit.SECONDS);
            return json.readTree("{\"analysisMode\":\"model\"}");
        });
        doAnswer(call -> {
            ExecutionEvent event = call.getArgument(2);
            if (event.execution().status().terminal()) {
                var status = store.report(event.execution().id(), owner).aiStatus;
                if (!firstTerminalReport.complete(status)) finalReport.complete(status);
            }
            return null;
        }).when(realtime).convertAndSendToUser(eq(owner.toString()), anyString(), any(ExecutionEvent.class));

        var engine = new LoadEngine(configs, store, targets, mock(TargetHttpClient.class), realtime, auth, agent, json, 1);
        try {
            var execution = engine.start(config.id(), owner, new StartRequest(true, null, true));
            engine.stop(execution.id(), owner);
            assertThat(firstTerminalReport.get(5, TimeUnit.SECONDS)).isEqualTo("PENDING");
            allowAiResult.countDown();
            assertThat(finalReport.get(5, TimeUnit.SECONDS)).isEqualTo("COMPLETED");
        } finally {
            allowAiResult.countDown();
            engine.close();
        }
    }
}
