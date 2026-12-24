package com.loadsense.core.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.service.ApiException;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;

@Component
public class AiClient {
    private final String url, token;
    private final ObjectMapper json;
    private final HttpClient client;
    @Autowired
    public AiClient(@Value("${loadsense.ai-service-url:}") String url, @Value("${loadsense.ai-service-token:}") String token, ObjectMapper json) {
        this(url, token, json, HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(5)).build());
    }
    AiClient(String url, String token, ObjectMapper json, HttpClient client) {
        this.url=url.replaceAll("/$", ""); this.token=token; this.json=json;
        this.client=client;
    }
    public boolean configured() { return !url.isBlank() && !token.isBlank(); }
    public boolean serviceReachable() {
        if (!configured()) return false;
        try {
            var request=HttpRequest.newBuilder(URI.create(url+"/health")).timeout(Duration.ofSeconds(2)).GET().build();
            var response=client.send(request,HttpResponse.BodyHandlers.ofString());
            return response.statusCode()==200;
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); return false; }
        catch (Exception e) { return false; }
    }
    public boolean available() {
        if (!configured()) return false;
        try {
            var request=HttpRequest.newBuilder(URI.create(url+"/health")).timeout(Duration.ofSeconds(2)).GET().build();
            var response=client.send(request,HttpResponse.BodyHandlers.ofString());
            return response.statusCode()==200 && json.readTree(response.body()).path("aiEnabled").asBoolean(false);
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); return false; }
        catch (Exception e) { return false; }
    }
    public JsonNode get(String path) {
        if (!configured()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_UNAVAILABLE","Browser & AI Service chưa được cấu hình");
        try {
            var request=HttpRequest.newBuilder(URI.create(url+path)).timeout(Duration.ofSeconds(30))
                .header("X-AI-Service-Token",token).GET().build();
            var response=client.send(request,HttpResponse.BodyHandlers.ofString());
            if (response.statusCode()==401 || response.statusCode()==403) {
                throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_AUTH_ERROR","AI Service authentication failed");
            }
            var result=json.readTree(response.body());
            if (response.statusCode()>=400) {
                var detail=result.path("detail");
                var status=HttpStatus.resolve(response.statusCode());
                throw new ApiException(status==null?HttpStatus.BAD_GATEWAY:status,detail.path("code").asText("AI_ERROR"),detail.path("message").asText("AI Service không thể xử lý yêu cầu"));
            }
            return result;
        } catch (ApiException e) { throw e; }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_UNAVAILABLE","AI Service bị gián đoạn"); }
        catch (Exception e) { throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_UNAVAILABLE","Không thể kết nối Browser & AI Service"); }
    }
    public JsonNode call(String path, Object body) {
        return call(path, body, Duration.ofSeconds(180));
    }
    public JsonNode call(String path, Object body, Duration timeout) {
        if (!configured()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_UNAVAILABLE","AI Service chưa được cấu hình");
        try {
            var request=HttpRequest.newBuilder(URI.create(url+path)).timeout(timeout)
                .header("Content-Type","application/json").header("X-AI-Service-Token",token)
                .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body))).build();
            var response=client.send(request,HttpResponse.BodyHandlers.ofString());
            if (response.statusCode()==401 || response.statusCode()==403) {
                String msg="AI Service authentication failed";
                try {
                    var detail=json.readTree(response.body()).path("detail");
                    msg=detail.path("message").asText(msg);
                } catch (Exception ignored) {}
                throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_AUTH_ERROR",msg);
            }
            var result=json.readTree(response.body());
            if (response.statusCode()>=400) {
                var detail=result.path("detail");
                var status=HttpStatus.resolve(response.statusCode());
                throw new ApiException(status==null?HttpStatus.BAD_GATEWAY:status,detail.path("code").asText("AI_ERROR"),detail.path("message").asText("AI Service không thể xử lý yêu cầu"));
            }
            return result;
        } catch (ApiException e) { throw e; }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_UNAVAILABLE","AI Service bị gián đoạn"); }
        catch (Exception e) { throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_UNAVAILABLE","Không thể kết nối AI Service"); }
    }
    public void streamNdjson(String path, Object body, Consumer<JsonNode> onLine, CompletableFuture<Void> cancelled) {
        if (cancelled.isDone()) return;
        if (!configured()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_UNAVAILABLE","Browser & AI Service chưa được cấu hình");
        try {
            var request=HttpRequest.newBuilder(URI.create(url+path)).timeout(Duration.ofSeconds(300))
                .header("Content-Type","application/json").header("X-AI-Service-Token",token)
                .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body))).build();
            var pending=client.sendAsync(request,HttpResponse.BodyHandlers.ofInputStream());
            cancelled.thenRun(() -> pending.cancel(true));
            var response=pending.get();
            try (var bodyStream = response.body()) {
                // Close the underlying body so a read on the buffered reader can unblock.
                cancelled.thenRun(() -> {
                    try { bodyStream.close(); }
                    catch (IOException ignored) {}
                });
                if (cancelled.isDone()) return;
                if (response.statusCode()==401 || response.statusCode()==403) {
                    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_AUTH_ERROR","AI Service authentication failed");
                }
                if (response.statusCode()>=400) {
                    throw new ApiException(HttpStatus.BAD_GATEWAY,"AI_ERROR","Browser Agent trả về lỗi HTTP "+response.statusCode());
                }
                var reader = new BufferedReader(new InputStreamReader(bodyStream, StandardCharsets.UTF_8));
                String line;
                while (!cancelled.isDone() && (line = reader.readLine()) != null) {
                    if (cancelled.isDone()) break;
                    if (line.isBlank()) continue;
                    onLine.accept(json.readTree(line));
                }
            }
        } catch (ApiException e) { throw e; }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_UNAVAILABLE","Browser Agent bị gián đoạn"); }
        catch (Exception e) {
            if (!cancelled.isDone()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,"AI_UNAVAILABLE","Lỗi luồng Browser Agent: "+e.getMessage());
        }
    }
}
