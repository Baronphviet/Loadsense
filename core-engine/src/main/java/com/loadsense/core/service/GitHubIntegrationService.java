package com.loadsense.core.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.entity.GitHubConnection;
import com.loadsense.core.entity.GitHubProjectBinding;
import com.loadsense.core.entity.TestProject;
import com.loadsense.core.repository.GitHubConnectionRepository;
import com.loadsense.core.repository.GitHubProjectBindingRepository;
import com.loadsense.core.repository.TestProjectRepository;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.util.UriUtils;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

@Service
public class GitHubIntegrationService {
    private static final String GITHUB_API = "https://api.github.com";
    private static final String GITHUB_OAUTH_AUTHORIZE = "https://github.com/login/oauth/authorize";
    private static final String GITHUB_OAUTH_TOKEN = "https://github.com/login/oauth/access_token";

    private final GitHubConnectionRepository connections;
    private final GitHubProjectBindingRepository bindings;
    private final TestProjectRepository projects;
    private final SecretVaultService vault;
    private final AiClient ai;
    private final ObjectMapper json;
    private final RestTemplate http = new RestTemplate();
    private final SecureRandom random = new SecureRandom();

    private final Map<String, OAuthState> pendingStates = new ConcurrentHashMap<>();

    @Value("${loadsense.github.client-id:}")
    private String clientId;

    @Value("${loadsense.github.client-secret:}")
    private String clientSecret;

    @Value("${loadsense.github.app-slug:}")
    private String appSlug;

    @Value("${loadsense.github.redirect-uri:http://localhost:8080/api/integrations/github/callback}")
    private String redirectUri;

    private record OAuthState(UUID ownerId, Instant expiresAt) {}

    public GitHubIntegrationService(
        GitHubConnectionRepository connections,
        GitHubProjectBindingRepository bindings,
        TestProjectRepository projects,
        SecretVaultService vault,
        AiClient ai,
        ObjectMapper json
    ) {
        this.connections = connections;
        this.bindings = bindings;
        this.projects = projects;
        this.vault = vault;
        this.ai = ai;
        this.json = json;
    }

    public Map<String, Object> publicConfig() {
        boolean oauthEnabled = hasText(clientId) && hasText(clientSecret);
        String installUrl = hasText(appSlug) ? "https://github.com/apps/" + appSlug.trim() + "/installations/new" : null;
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("oauthEnabled", oauthEnabled);
        out.put("appSlug", hasText(appSlug) ? appSlug.trim() : null);
        out.put("appInstallUrl", installUrl);
        out.put("redirectUri", redirectUri);
        return out;
    }

    public Map<String, Object> createAuthorizeUrl(UUID ownerId) {
        if (!hasText(clientId) || !hasText(clientSecret)) {
            throw ApiException.invalid("Máy chủ chưa cấu hình GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET. Hãy dùng Fine-Grained PAT cho local dev.");
        }
        cleanupExpiredStates();
        byte[] buf = new byte[24];
        random.nextBytes(buf);
        String state = Base64.getUrlEncoder().withoutPadding().encodeToString(buf);
        pendingStates.put(state, new OAuthState(ownerId, Instant.now().plusSeconds(600)));

        String url = GITHUB_OAUTH_AUTHORIZE
            + "?client_id=" + UriUtils.encodeQueryParam(clientId.trim(), StandardCharsets.UTF_8)
            + "&redirect_uri=" + UriUtils.encodeQueryParam(redirectUri.trim(), StandardCharsets.UTF_8)
            + "&scope=" + UriUtils.encodeQueryParam("read:user repo", StandardCharsets.UTF_8)
            + "&state=" + UriUtils.encodeQueryParam(state, StandardCharsets.UTF_8);

        return Map.of("authorizeUrl", url, "state", state);
    }

    @Transactional
    public Map<String, Object> handleOAuthCallback(String code, String state, Long installationId) {
        cleanupExpiredStates();
        if (!hasText(state)) {
            throw ApiException.invalid("Thiếu tham số state OAuth.");
        }
        OAuthState st = pendingStates.remove(state);
        if (st == null || st.expiresAt().isBefore(Instant.now())) {
            throw ApiException.invalid("Phiên xác thực GitHub (state) không hợp lệ hoặc đã hết hạn.");
        }
        if (!hasText(code)) {
            throw ApiException.invalid("GitHub không trả về authorization code.");
        }

        HttpHeaders headers = new HttpHeaders();
        headers.setAccept(List.of(MediaType.APPLICATION_JSON));
        headers.setContentType(MediaType.APPLICATION_JSON);
        Map<String, Object> tokenBody = Map.of(
            "client_id", clientId.trim(),
            "client_secret", clientSecret.trim(),
            "code", code.trim(),
            "redirect_uri", redirectUri.trim()
        );
        ResponseEntity<String> tokResp = http.exchange(
            GITHUB_OAUTH_TOKEN, HttpMethod.POST, new HttpEntity<>(tokenBody, headers), String.class
        );
        JsonNode tokJson;
        try {
            tokJson = json.readTree(tokResp.getBody() == null ? "{}" : tokResp.getBody());
        } catch (Exception e) {
            throw ApiException.invalid("Không thể đọc phản hồi OAuth token từ GitHub.");
        }
        String accessToken = tokJson.path("access_token").asText("");
        if (!hasText(accessToken)) {
            String errDesc = tokJson.path("error_description").asText(tokJson.path("error").asText("Lỗi đổi OAuth token"));
            throw ApiException.invalid("GitHub OAuth thất bại: " + errDesc);
        }
        String refreshToken = tokJson.path("refresh_token").asText(null);
        String scope = tokJson.path("scope").asText("");
        long expiresIn = tokJson.path("expires_in").asLong(0);

        JsonNode user = fetchGitHubUser(accessToken);
        String login = user.path("login").asText("github-user");
        String avatarUrl = user.path("avatar_url").asText(null);
        String provider = hasText(appSlug) ? "GITHUB_APP" : "OAUTH";

        GitHubConnection conn = connections.findFirstByOwnerIdAndProviderAndGithubLogin(st.ownerId(), provider, login)
            .orElseGet(GitHubConnection::new);
        conn.ownerId = st.ownerId();
        conn.provider = provider;
        conn.githubLogin = login;
        conn.githubAvatarUrl = avatarUrl;
        if (installationId != null) conn.installationId = installationId;
        conn.accessTokenEnc = vault.encryptString(accessToken);
        if (hasText(refreshToken)) conn.refreshTokenEnc = vault.encryptString(refreshToken);
        if (expiresIn > 0) conn.tokenExpiresAt = Instant.now().plusSeconds(expiresIn);
        conn.scopes = scope;
        conn.status = "ACTIVE";
        conn.updatedAt = Instant.now();
        GitHubConnection saved = connections.save(conn);
        return toConnectionDto(saved);
    }

    @Transactional
    public Map<String, Object> connectWithPat(UUID ownerId, String pat) {
        String cleanPat = pat == null ? "" : pat.trim();
        if (cleanPat.length() < 12) {
            throw ApiException.invalid("GitHub Personal Access Token không hợp lệ.");
        }
        JsonNode user = fetchGitHubUser(cleanPat);
        String login = user.path("login").asText("");
        if (!hasText(login)) {
            throw ApiException.invalid("Không xác thực được tài khoản GitHub bằng PAT này.");
        }
        String avatarUrl = user.path("avatar_url").asText(null);

        GitHubConnection conn = connections.findFirstByOwnerIdAndProviderAndGithubLogin(ownerId, "PAT", login)
            .orElseGet(GitHubConnection::new);
        conn.ownerId = ownerId;
        conn.provider = "PAT";
        conn.githubLogin = login;
        conn.githubAvatarUrl = avatarUrl;
        conn.accessTokenEnc = vault.encryptString(cleanPat);
        conn.scopes = "pat";
        conn.status = "ACTIVE";
        conn.updatedAt = Instant.now();
        return toConnectionDto(connections.save(conn));
    }

    public List<Map<String, Object>> listConnections(UUID ownerId) {
        return connections.findByOwnerIdOrderByUpdatedAtDesc(ownerId).stream()
            .map(this::toConnectionDto)
            .toList();
    }

    @Transactional
    public void deleteConnection(UUID ownerId, UUID connectionId) {
        GitHubConnection conn = connections.findByIdAndOwnerId(connectionId, ownerId)
            .orElseThrow(ApiException::missing);
        connections.delete(conn);
    }

    public List<Map<String, Object>> listRepos(UUID ownerId, UUID connectionId, String query, int page) {
        GitHubConnection conn = connections.findByIdAndOwnerId(connectionId, ownerId)
            .orElseThrow(ApiException::missing);
        String token = vault.decryptString(conn.accessTokenEnc);
        if (!hasText(token)) {
            throw ApiException.invalid("Token kết nối GitHub đã bị thu hồi hoặc không đọc được.");
        }
        int safePage = Math.max(1, Math.min(20, page));
        String url = GITHUB_API + "/user/repos?sort=updated&per_page=100&page=" + safePage + "&affiliation=owner,collaborator,organization_member";
        JsonNode root = githubGetJson(url, token);
        String needle = query == null ? "" : query.trim().toLowerCase(Locale.ROOT);
        List<Map<String, Object>> out = new ArrayList<>();
        for (JsonNode r : root) {
            String fullName = r.path("full_name").asText("");
            String desc = r.path("description").asText("");
            if (!needle.isEmpty()
                && !fullName.toLowerCase(Locale.ROOT).contains(needle)
                && !desc.toLowerCase(Locale.ROOT).contains(needle)) {
                continue;
            }
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", r.path("id").asLong());
            item.put("fullName", fullName);
            item.put("name", r.path("name").asText(""));
            item.put("owner", r.path("owner").path("login").asText(""));
            item.put("htmlUrl", r.path("html_url").asText(""));
            item.put("defaultBranch", r.path("default_branch").asText("main"));
            item.put("private", r.path("private").asBoolean(false));
            item.put("language", r.path("language").asText(""));
            item.put("description", desc);
            item.put("updatedAt", r.path("updated_at").asText(""));
            out.add(item);
        }
        return out;
    }

    public List<Map<String, Object>> listBranches(UUID ownerId, UUID connectionId, String repoOwner, String repoName) {
        GitHubConnection conn = connections.findByIdAndOwnerId(connectionId, ownerId)
            .orElseThrow(ApiException::missing);
        String token = vault.decryptString(conn.accessTokenEnc);
        if (!hasText(token)) {
            throw ApiException.invalid("Token kết nối GitHub đã bị thu hồi.");
        }
        String encOwner = UriUtils.encodePathSegment(repoOwner, StandardCharsets.UTF_8);
        String encRepo = UriUtils.encodePathSegment(repoName, StandardCharsets.UTF_8);
        JsonNode root = githubGetJson(GITHUB_API + "/repos/" + encOwner + "/" + encRepo + "/branches?per_page=100", token);
        List<Map<String, Object>> out = new ArrayList<>();
        for (JsonNode b : root) {
            out.add(Map.of(
                "name", b.path("name").asText(""),
                "sha", b.path("commit").path("sha").asText("")
            ));
        }
        return out;
    }

    @Transactional
    public Map<String, Object> bindProjectRepo(UUID ownerId, UUID projectId, UUID connectionId, String repoFullName, String branch) {
        TestProject p = ownedProject(ownerId, projectId);
        if (repoFullName == null || !repoFullName.matches("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")) {
            throw ApiException.invalid("Tên repository không hợp lệ (định dạng owner/repo).");
        }
        String token = null;
        if (connectionId != null) {
            GitHubConnection conn = connections.findByIdAndOwnerId(connectionId, ownerId)
                .orElseThrow(ApiException::missing);
            token = vault.decryptString(conn.accessTokenEnc);
        }
        String cleanBranch = hasText(branch) ? branch.trim() : "main";
        p.githubRepoUrl = "https://github.com/" + repoFullName.trim();
        p.githubBranch = cleanBranch;
        if (hasText(token)) {
            p.githubTokenEnc = vault.encryptString(token);
        }
        p.updatedAt = Instant.now();
        projects.save(p);

        GitHubProjectBinding binding = bindings.findByProjectId(projectId).orElseGet(GitHubProjectBinding::new);
        binding.projectId = projectId;
        binding.connectionId = connectionId;
        binding.repoFullName = repoFullName.trim();
        binding.defaultBranch = cleanBranch;
        binding.syncStatus = "SYNCING";
        binding.syncError = null;
        binding.updatedAt = Instant.now();
        bindings.save(binding);

        return syncProjectGitHub(ownerId, projectId);
    }

    public Map<String, Object> getProjectBinding(UUID ownerId, UUID projectId) {
        TestProject p = ownedProject(ownerId, projectId);
        GitHubProjectBinding binding = bindings.findByProjectId(projectId).orElse(null);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("repoUrl", p.githubRepoUrl);
        out.put("branch", p.githubBranch);
        out.put("hasToken", hasText(p.githubTokenEnc));
        if (binding != null) {
            out.put("connectionId", binding.connectionId);
            out.put("repoFullName", binding.repoFullName);
            out.put("defaultBranch", binding.defaultBranch);
            out.put("lastCommitSha", binding.lastCommitSha);
            out.put("syncStatus", binding.syncStatus);
            out.put("syncError", binding.syncError);
            out.put("lastSyncedAt", binding.lastSyncedAt);
        }
        out.put("codeSummary", decodeMap(p.codeSummaryJson));
        return out;
    }

    @Transactional
    public Map<String, Object> syncProjectGitHub(UUID ownerId, UUID projectId) {
        TestProject p = ownedProject(ownerId, projectId);
        if (!hasText(p.githubRepoUrl)) {
            throw ApiException.invalid("Dự án chưa gắn URL repository GitHub.");
        }
        String pat = vault.decryptString(p.githubTokenEnc);
        GitHubProjectBinding binding = bindings.findByProjectId(projectId).orElse(null);
        if (!hasText(pat) && binding != null && binding.connectionId != null) {
            pat = connections.findByIdAndOwnerId(binding.connectionId, ownerId)
                .map(c -> vault.decryptString(c.accessTokenEnc))
                .orElse(null);
        }

        Map<String, Object> reqBody = new LinkedHashMap<>();
        reqBody.put("githubRepoUrl", p.githubRepoUrl.trim());
        if (hasText(p.githubBranch)) reqBody.put("githubBranch", p.githubBranch.trim());
        if (hasText(pat)) reqBody.put("githubToken", pat);

        JsonNode summaryNode = ai.call("/agent/github/sync", reqBody);
        p.codeSummaryJson = summaryNode.toString();
        p.updatedAt = Instant.now();
        projects.save(p);

        boolean ok = summaryNode.path("connected").asBoolean(false);
        String repoFullName = summaryNode.path("repoFullName").asText("");
        if (!hasText(repoFullName)) {
            repoFullName = p.githubRepoUrl.replaceFirst("^https?://github\\.com/", "").replaceFirst("\\.git$", "");
        }
        if (binding == null) {
            binding = new GitHubProjectBinding();
            binding.projectId = projectId;
        }
        binding.repoFullName = repoFullName;
        if (hasText(summaryNode.path("defaultBranch").asText(""))) {
            binding.defaultBranch = summaryNode.path("defaultBranch").asText("main");
            p.githubBranch = binding.defaultBranch;
            projects.save(p);
        }
        binding.lastCommitSha = hasText(summaryNode.path("commitSha").asText("")) ? summaryNode.path("commitSha").asText() : binding.lastCommitSha;
        binding.syncStatus = ok ? "CONNECTED" : summaryNode.path("status").asText("ERROR");
        binding.syncError = ok ? null : summaryNode.path("error").asText("Không thể đồng bộ repository.");
        binding.lastSyncedAt = Instant.now();
        binding.updatedAt = Instant.now();
        bindings.save(binding);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("connected", ok);
        result.put("codeSummary", decodeMap(summaryNode.toString()));
        result.put("syncStatus", binding.syncStatus);
        result.put("syncError", binding.syncError);
        result.put("lastCommitSha", binding.lastCommitSha);
        result.put("lastSyncedAt", binding.lastSyncedAt);
        return result;
    }

    public Map<String, Object> searchProjectCode(UUID ownerId, UUID projectId, String query, String pathPrefix) {
        TestProject p = ownedProject(ownerId, projectId);
        Map<String, Object> cs = decodeMap(p.codeSummaryJson);
        String repoFullName = String.valueOf(cs.getOrDefault("repoFullName", "")).trim();
        if (repoFullName.isBlank()) {
            throw ApiException.invalid("Hãy đồng bộ GitHub repository trước khi tìm kiếm code.");
        }
        String ref = String.valueOf(cs.getOrDefault("commitSha", cs.getOrDefault("defaultBranch", "")));
        Map<String, Object> reqBody = new LinkedHashMap<>();
        reqBody.put("repoFullName", repoFullName);
        reqBody.put("ref", ref);
        reqBody.put("query", query == null ? "" : query.trim());
        reqBody.put("pathPrefix", pathPrefix == null ? "" : pathPrefix.trim());
        reqBody.put("limit", 10);
        JsonNode res = ai.call("/agent/github/search", reqBody);
        return decodeMap(res.toString());
    }

    private JsonNode fetchGitHubUser(String token) {
        return githubGetJson(GITHUB_API + "/user", token);
    }

    private JsonNode githubGetJson(String url, String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setAccept(List.of(MediaType.valueOf("application/vnd.github+json")));
        headers.set("X-GitHub-Api-Version", "2022-11-28");
        headers.set("User-Agent", "LoadSense-GitHubIntegration/4.0");
        headers.setBearerAuth(token);
        try {
            ResponseEntity<String> resp = http.exchange(url, HttpMethod.GET, new HttpEntity<>(headers), String.class);
            return json.readTree(resp.getBody() == null ? "{}" : resp.getBody());
        } catch (HttpStatusCodeException ex) {
            int code = ex.getStatusCode().value();
            if (code == 401) throw ApiException.invalid("GitHub Token không hợp lệ hoặc đã hết hạn (401).");
            if (code == 403 || code == 429) throw ApiException.invalid("GitHub từ chối truy cập hoặc đã hết hạn mức API (" + code + ").");
            if (code == 404) throw ApiException.invalid("Không tìm thấy repository/branch trên GitHub (404).");
            throw ApiException.invalid("GitHub API lỗi HTTP " + code);
        } catch (Exception e) {
            throw ApiException.invalid("Không thể kết nối GitHub API: " + e.getMessage());
        }
    }

    private TestProject ownedProject(UUID ownerId, UUID projectId) {
        return projects.findByIdAndUserId(projectId, ownerId).orElseThrow(ApiException::missing);
    }

    private Map<String, Object> toConnectionDto(GitHubConnection c) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", c.id);
        m.put("provider", c.provider);
        m.put("githubLogin", c.githubLogin);
        m.put("githubAvatarUrl", c.githubAvatarUrl);
        m.put("installationId", c.installationId);
        m.put("scopes", c.scopes);
        m.put("status", c.status);
        m.put("updatedAt", c.updatedAt);
        return m;
    }

    private Map<String, Object> decodeMap(String raw) {
        if (!hasText(raw)) return Map.of();
        try {
            return json.readValue(raw, new com.fasterxml.jackson.core.type.TypeReference<Map<String, Object>>() {});
        } catch (Exception e) {
            return Map.of();
        }
    }

    private void cleanupExpiredStates() {
        Instant now = Instant.now();
        pendingStates.entrySet().removeIf(e -> e.getValue().expiresAt().isBefore(now));
    }

    private static boolean hasText(String s) {
        return s != null && !s.isBlank();
    }
}
