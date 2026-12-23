package com.loadsense.core.client;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.InputStream;
import java.net.http.HttpClient;
import java.net.http.HttpResponse;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class AiStreamCancellationTest {
    private final HttpClient transport = mock(HttpClient.class);
    private final AiClient agent = new AiClient("http://agent.invalid", "test-token", new ObjectMapper(), transport);

    @Test
    void cancelledRequestNeverUsesTransport() {
        agent.streamNdjson("/stream", Map.of(), event -> fail("Unexpected event"), CompletableFuture.completedFuture(null));
        verifyNoInteractions(transport);
    }

    @Test
    void closingTransportBodyUnblocksReadBeforeFirstLine() throws Exception {
        var reading = new CountDownLatch(1);
        var closed = new CountDownLatch(1);
        InputStream body = new InputStream() {
            @Override public int read() throws IOException {
                reading.countDown();
                try {
                    if (!closed.await(5, TimeUnit.SECONDS)) throw new IOException("Read timed out");
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw new IOException(ex);
                }
                throw new IOException("Closed");
            }

            @Override public void close() { closed.countDown(); }
        };
        @SuppressWarnings("unchecked")
        HttpResponse<InputStream> response = mock(HttpResponse.class);
        when(response.body()).thenReturn(body);
        when(response.statusCode()).thenReturn(200);
        when(transport.<InputStream>sendAsync(any(), any())).thenReturn(CompletableFuture.completedFuture(response));
        var cancelled = new CompletableFuture<Void>();
        var executor = Executors.newSingleThreadExecutor();
        try {
            var run = executor.submit(() -> agent.streamNdjson("/stream", Map.of(), event -> fail("Unexpected event"), cancelled));
            assertThat(reading.await(1, TimeUnit.SECONDS)).isTrue();
            cancelled.complete(null);
            run.get(1, TimeUnit.SECONDS);
            assertThat(closed.getCount()).isZero();
        } finally {
            closed.countDown();
            executor.shutdownNow();
        }
    }
}
