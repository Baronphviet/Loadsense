package com.loadsense.core.service;

import com.loadsense.core.client.TargetHttpClient;
import com.loadsense.core.dto.ApiDtos.*;
import org.apache.hc.client5.http.ConnectTimeoutException;
import org.springframework.stereotype.Service;

import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.http.HttpTimeoutException;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/**
 * Chạy đo tải bậc thang tự động trên các endpoint thực tế do Browser Agent khám phá,
 * xác định ngưỡng thông lượng ổn định, điểm gãy (Knee Point) và xếp hạng endpoint gây nghẽn.
 */
@Service
public class BottleneckProbeService {
    public record ProbeEndpoint(String method, String url, double browserBaselineMs) {}
    public record ProbeStage(int targetRps, int durationSeconds, int concurrency) {}

    private static final int REQUEST_TIMEOUT_MS = 4000;

    private final TargetPolicy policy;
    private final TargetHttpClient http;

    public BottleneckProbeService(TargetPolicy policy, TargetHttpClient http) {
        this.policy = policy;
        this.http = http;
    }

    public BottleneckReportDto runProbe(
        UUID owner,
        List<ProbeEndpoint> rawEndpoints,
        String level,
        BooleanSupplier cancelled,
        Consumer<BottleneckStageSampleDto> onSample
    ) {
        List<ProbeStage> stages = switch (level == null ? "STANDARD" : level.toUpperCase(Locale.ROOT)) {
            case "QUICK" -> List.of(
                new ProbeStage(10, 3, 6),
                new ProbeStage(25, 3, 12),
                new ProbeStage(50, 3, 16)
            );
            case "DEEP" -> List.of(
                new ProbeStage(20, 5, 12),
                new ProbeStage(60, 5, 24),
                new ProbeStage(130, 5, 36),
                new ProbeStage(220, 5, 48)
            );
            default -> List.of(
                new ProbeStage(15, 4, 8),
                new ProbeStage(45, 4, 16),
                new ProbeStage(95, 4, 24),
                new ProbeStage(160, 4, 36)
            );
        };
        return runProbeWithStages(owner, rawEndpoints, level == null ? "STANDARD" : level, stages, cancelled, onSample);
    }

    public BottleneckReportDto runProbeWithStages(
        UUID owner,
        List<ProbeEndpoint> rawEndpoints,
        String level,
        List<ProbeStage> stages,
        BooleanSupplier cancelled,
        Consumer<BottleneckStageSampleDto> onSample
    ) {
        List<ProbeEndpoint> targets = sanitizeTargets(owner, rawEndpoints);
        if (targets.isEmpty()) {
            return new BottleneckReportDto(
                level, 0.0, null, "N/A", "STABLE_WITHIN_TESTED_LOAD",
                "Không có endpoint hợp lệ để đo thông lượng.",
                "Danh sách endpoint thu thập từ trình duyệt trống hoặc chưa được cấp quyền.",
                List.of(), List.of()
            );
        }

        Map<String, EndpointTracker> trackers = new LinkedHashMap<>();
        for (ProbeEndpoint ep : targets) {
            trackers.put(ep.method() + " " + ep.url(), new EndpointTracker(ep));
        }
        List<EndpointTracker> trackerList = new ArrayList<>(trackers.values());
        List<BottleneckStageSampleDto> timeline = new ArrayList<>();
        List<StageSummary> stageSummaries = new ArrayList<>();

        long runStartNanos = System.nanoTime();
        int consecutiveCircuitAnomalies = 0;

        for (int sIdx = 0; sIdx < stages.size(); sIdx++) {
            if (cancelled.getAsBoolean()) break;
            ProbeStage stage = stages.get(sIdx);
            MetricAccumulator stageAcc = new MetricAccumulator();
            for (EndpointTracker t : trackerList) t.startStage();

            long stageDurationNanos = Math.max(1, stage.durationSeconds()) * 1_000_000_000L;
            long stageStart = System.nanoTime();
            long stageDeadline = stageStart + stageDurationNanos;
            PacedRateLimiter limiter = new PacedRateLimiter(stage.targetRps());
            AtomicInteger rr = new AtomicInteger();
            ExecutorService pool = Executors.newFixedThreadPool(Math.max(1, Math.min(48, stage.concurrency())));

            for (int w = 0; w < Math.max(1, Math.min(48, stage.concurrency())); w++) {
                pool.submit(() -> {
                    while (!cancelled.getAsBoolean() && limiter.acquire(stageDeadline, cancelled)) {
                        if (cancelled.getAsBoolean()) break;
                        int idx = Math.floorMod(rr.getAndIncrement(), trackerList.size());
                        EndpointTracker tracker = trackerList.get(idx);
                        long before = System.nanoTime();
                        long remaining = stageDeadline - before;
                        if (remaining <= 0) break;
                        try {
                            int status = http.sendWithResult(
                                tracker.endpoint.method(), tracker.endpoint.url(),
                                Map.of("User-Agent", "LoadSense-BottleneckProbe/2.0"),
                                null, REQUEST_TIMEOUT_MS, remaining, false
                            ).status();
                            long nanos = System.nanoTime() - before;
                            String cat = classifyStatus(status);
                            stageAcc.record(nanos, cat);
                            tracker.record(nanos, cat);
                        } catch (InterruptedException ex) {
                            Thread.currentThread().interrupt();
                            break;
                        } catch (Exception ex) {
                            long nanos = System.nanoTime() - before;
                            String cat = classifyException(ex);
                            stageAcc.record(nanos, cat);
                            tracker.record(nanos, cat);
                        }
                    }
                });
            }
            pool.shutdown();

            while (!cancelled.getAsBoolean() && System.nanoTime() < stageDeadline) {
                long sleepMs = Math.min(1000L, Math.max(50L, TimeUnit.NANOSECONDS.toMillis(stageDeadline - System.nanoTime())));
                try {
                    Thread.sleep(sleepMs);
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    break;
                }
                double totalElapsed = (System.nanoTime() - runStartNanos) / 1_000_000_000.0;
                double stageElapsed = (System.nanoTime() - stageStart) / 1_000_000_000.0;
                var metric = stageAcc.sample(null, Math.max(0.1, stageElapsed), stage.concurrency());
                var sampleDto = new BottleneckStageSampleDto(
                    sIdx + 1, stage.targetRps(), round2(totalElapsed),
                    round2(metric.throughput), round2(metric.p50LatencyMs),
                    round2(metric.p95LatencyMs), round2(metric.p99LatencyMs),
                    round2(metric.intervalErrorRate)
                );
                timeline.add(sampleDto);
                if (onSample != null) onSample.accept(sampleDto);

                if (metric.totalRequests >= 5 && (metric.intervalErrorRate >= 25.0 || metric.intervalP95Ms >= 5000.0)) {
                    consecutiveCircuitAnomalies++;
                } else {
                    consecutiveCircuitAnomalies = 0;
                }
                if (consecutiveCircuitAnomalies >= 2) break;
            }

            pool.shutdownNow();
            try { pool.awaitTermination(2, TimeUnit.SECONDS); } catch (InterruptedException ex) { Thread.currentThread().interrupt(); }

            double stageElapsed = Math.max(0.1, (System.nanoTime() - stageStart) / 1_000_000_000.0);
            var finalStageMetric = stageAcc.sample(null, stageElapsed, 0);
            double overallStageThroughput = finalStageMetric.totalRequests / stageElapsed;
            stageSummaries.add(new StageSummary(
                sIdx + 1, stage.targetRps(), overallStageThroughput,
                finalStageMetric.p95LatencyMs, finalStageMetric.errorRate, stageAcc.errorBreakdown()
            ));
            for (EndpointTracker t : trackerList) t.finishStage(sIdx == 0, stageElapsed);

            if (consecutiveCircuitAnomalies >= 2) break;
        }

        return buildReport(level, stageSummaries, trackerList, timeline);
    }

    private BottleneckReportDto buildReport(
        String level,
        List<StageSummary> stageSummaries,
        List<EndpointTracker> trackers,
        List<BottleneckStageSampleDto> timeline
    ) {
        if (stageSummaries.isEmpty()) {
            return new BottleneckReportDto(
                level, 0.0, null, "N/A", "STABLE_WITHIN_TESTED_LOAD",
                "Phiên đo thông lượng đã dừng trước khi thu thập đủ mẫu.",
                "Chưa ghi nhận đủ request để đánh giá ngưỡng chịu tải.",
                List.of(), timeline
            );
        }

        double baselineP95 = Math.max(1.0, stageSummaries.get(0).p95LatencyMs());
        double kneeLatencyThreshold = Math.max(2.5 * baselineP95, baselineP95 + 250.0);

        Double breakingPointRps = null;
        double safeThroughputRps = 0.0;
        for (StageSummary s : stageSummaries) {
            boolean degraded = s.errorRate() >= 2.0 || (s.stageIndex() > 1 && s.p95LatencyMs() > kneeLatencyThreshold);
            if (degraded && breakingPointRps == null) {
                breakingPointRps = (double) s.targetRps();
            }
            if (!degraded && s.errorRate() < 1.5) {
                safeThroughputRps = Math.max(safeThroughputRps, s.throughputRps());
            }
        }
        if (safeThroughputRps == 0.0 && stageSummaries.get(0).errorRate() < 5.0) {
            safeThroughputRps = stageSummaries.get(0).throughputRps();
        }

        List<BottleneckEndpointRankDto> rawRankings = new ArrayList<>();
        for (EndpointTracker t : trackers) {
            var m = t.overallAcc.sample(null, Math.max(0.1, t.totalElapsedSeconds), 0);
            double baseP95 = Math.max(1.0, t.baselineP95Ms);
            double peakP95 = Math.max(baseP95, t.peakP95Ms);
            double amp = round2(peakP95 / Math.max(baseP95, 10.0));
            String path = safePath(t.endpoint.url());
            rawRankings.add(new BottleneckEndpointRankDto(
                0, t.endpoint.method(), t.endpoint.url(), path,
                round2(baseP95), round2(peakP95), amp,
                round2(m.totalRequests / Math.max(0.1, t.totalElapsedSeconds)),
                m.totalRequests, m.failedRequests, round2(m.errorRate),
                t.overallAcc.errorBreakdown()
            ));
        }

        rawRankings.sort((a, b) -> {
            double scoreA = a.errorRate() * 50.0 + (a.errorRate() >= 2.0 ? 1000.0 : 0.0) + a.amplificationFactor() * 12.0 + a.peakP95Ms() * 0.15;
            double scoreB = b.errorRate() * 50.0 + (b.errorRate() >= 2.0 ? 1000.0 : 0.0) + b.amplificationFactor() * 12.0 + b.peakP95Ms() * 0.15;
            return Double.compare(scoreB, scoreA);
        });

        List<BottleneckEndpointRankDto> rankings = new ArrayList<>();
        for (int i = 0; i < rawRankings.size(); i++) {
            var r = rawRankings.get(i);
            rankings.add(new BottleneckEndpointRankDto(
                i + 1, r.method(), r.url(), r.path(),
                r.baselineP95Ms(), r.peakP95Ms(), r.amplificationFactor(),
                r.avgThroughputRps(), r.totalRequests(), r.failedRequests(),
                r.errorRate(), r.errorBreakdown()
            ));
        }

        BottleneckEndpointRankDto top = rankings.get(0);
        String primaryLabel = top.method() + " " + top.path();

        Map<String, Long> totalBreakdown = new LinkedHashMap<>();
        for (StageSummary s : stageSummaries) {
            s.errorBreakdown().forEach((k, v) -> totalBreakdown.merge(k, v, Long::sum));
        }

        String bType;
        if (totalBreakdown.getOrDefault("http429", 0L) > 0) {
            bType = "RATE_LIMIT_THROTTLING_429";
        } else if (totalBreakdown.getOrDefault("http5xx", 0L) > 0) {
            bType = "SERVER_ERROR_EXHAUSTION_5XX";
        } else if (totalBreakdown.getOrDefault("timeout", 0L) + totalBreakdown.getOrDefault("network", 0L) > 0) {
            bType = "NETWORK_TIMEOUT_BOTTLENECK";
        } else if (breakingPointRps != null) {
            bType = "BACKEND_PROCESSING_SATURATION";
        } else {
            bType = "STABLE_WITHIN_TESTED_LOAD";
        }

        String verdict;
        String evidence;
        if (breakingPointRps != null) {
            verdict = String.format(Locale.ROOT,
                "Ngưỡng ổn định tối đa: %.1f req/s · Bắt đầu nghẽn từ %.0f req/s tại %s",
                safeThroughputRps, breakingPointRps, primaryLabel);
            evidence = String.format(Locale.ROOT,
                "Endpoint nghẽn số #1 là %s: độ trễ p95 tăng từ %.0f ms lên %.0f ms (gấp %.1fx), tỷ lệ lỗi %.2f%% (%d/%d request).",
                primaryLabel, top.baselineP95Ms(), top.peakP95Ms(), top.amplificationFactor(),
                top.errorRate(), top.failedRequests(), top.totalRequests());
        } else {
            verdict = String.format(Locale.ROOT,
                "Hệ thống chịu tải ổn định tới %.1f req/s (chưa chạm điểm gãy ở mức %s)",
                safeThroughputRps, level);
            evidence = String.format(Locale.ROOT,
                "Endpoint có độ trễ cao nhất là %s (p95 từ %.0f ms lên %.0f ms, tỷ lệ lỗi %.2f%%).",
                primaryLabel, top.baselineP95Ms(), top.peakP95Ms(), top.errorRate());
        }

        return new BottleneckReportDto(
            level, round2(safeThroughputRps), breakingPointRps, primaryLabel,
            bType, verdict, evidence, rankings, timeline
        );
    }

    private List<ProbeEndpoint> sanitizeTargets(UUID owner, List<ProbeEndpoint> rawEndpoints) {
        List<ProbeEndpoint> result = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (ProbeEndpoint ep : rawEndpoints) {
            if (result.size() >= 4) break;
            if (ep == null || ep.url() == null || ep.url().isBlank()) continue;
            String method = (ep.method() == null || ep.method().isBlank()) ? "GET" : ep.method().toUpperCase(Locale.ROOT);
            if (!Set.of("GET", "HEAD").contains(method)) continue;
            try {
                URI valid = policy.validateEndpointForProbe(ep.url(), method, Map.of(), null, owner, true);
                String key = method + ":" + valid.toString();
                if (seen.add(key)) {
                    result.add(new ProbeEndpoint(method, valid.toString(), ep.browserBaselineMs()));
                }
            } catch (Exception ignored) {
                // Skip invalid or disallowed URL
            }
        }
        return result;
    }

    private static String classifyStatus(int status) {
        if (status >= 200 && status < 400) return null;
        if (status == 429) return "http429";
        if (status >= 400 && status < 500) return "http4xx";
        return "http5xx";
    }

    private static String classifyException(Exception ex) {
        if (ex instanceof HttpTimeoutException || ex instanceof SocketTimeoutException || ex instanceof ConnectTimeoutException) {
            return "timeout";
        }
        return "network";
    }

    private static String safePath(String url) {
        try {
            URI u = URI.create(url);
            String p = (u.getPath() == null || u.getPath().isBlank()) ? "/" : u.getPath();
            return (u.getRawQuery() != null && !u.getRawQuery().isBlank()) ? p + "?" + u.getRawQuery() : p;
        } catch (Exception e) {
            return url;
        }
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    private record StageSummary(
        int stageIndex, int targetRps, double throughputRps,
        double p95LatencyMs, double errorRate, Map<String, Long> errorBreakdown) {}

    private static final class EndpointTracker {
        final ProbeEndpoint endpoint;
        final MetricAccumulator overallAcc = new MetricAccumulator();
        MetricAccumulator stageAcc = new MetricAccumulator();
        double baselineP95Ms;
        double peakP95Ms;
        double totalElapsedSeconds;

        EndpointTracker(ProbeEndpoint endpoint) {
            this.endpoint = endpoint;
            this.baselineP95Ms = endpoint.browserBaselineMs();
        }

        void startStage() {
            this.stageAcc = new MetricAccumulator();
        }

        void record(long nanos, String errCat) {
            overallAcc.record(nanos, errCat);
            stageAcc.record(nanos, errCat);
        }

        void finishStage(boolean isBaseline, double elapsedSeconds) {
            this.totalElapsedSeconds += elapsedSeconds;
            var m = stageAcc.sample(null, Math.max(0.1, elapsedSeconds), 0);
            if (m.totalRequests > 0) {
                if (isBaseline || baselineP95Ms <= 0) baselineP95Ms = m.p95LatencyMs;
                if (m.p95LatencyMs > peakP95Ms) peakP95Ms = m.p95LatencyMs;
            }
        }
    }
}
