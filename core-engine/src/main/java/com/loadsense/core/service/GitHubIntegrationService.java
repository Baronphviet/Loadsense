package com.loadsense.core.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.entity.GitHubConnection;
import com.loadsense.core.entity.GitHubProjectBinding;
import com.loadsense.core.entity.ProjectContextSource;
import com.loadsense.core.entity.TestProject;
import com.loadsense.core.repository.GitHubConnectionRepository;
import com.loadsense.core.repository.GitHubProjectBindingRepository;
import com.loadsense.core.repository.ProjectContextSourceRepository;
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
    private final ProjectContextSourceRepository sources;
    private final SecretVaultService vault;
    private final AiClient ai;
    private final ObjectMapper json;
    private final RestTemplate http = new RestTemplate();
    private final SecureRandom random = new SecureRandom();
    private static final long MAX_REST_FILE_BYTES = 10L * 1024L * 1024L;
    private static final Set<String> SUPPORTED_DOC_EXTS = Set.of(
        ".pdf", ".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".csv",
        ".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".java", ".kt",
        ".go", ".cs", ".rb", ".php", ".rs", ".vue", ".svelte", ".html", ".sql",
        ".prisma", ".xml", ".toml", ".graphql", ".gql"
    );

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
        ProjectContextSourceRepository sources,
        SecretVaultService vault,
        AiClient ai,
        ObjectMapper json
    ) {
        this.connections = connections;
        this.bindings = bindings;
        this.projects = projects;
        this.sources = sources;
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

        String url;
        if (hasText(appSlug)) {
            // True GitHub App flow: user picks specific repositories (Read-only) and authorizes OAuth in 1 step
            url = "https://github.com/apps/" + UriUtils.encodePathSegment(appSlug.trim(), StandardCharsets.UTF_8)
                + "/installations/new?state=" + UriUtils.encodeQueryParam(state, StandardCharsets.UTF_8);
        } else {
            // Legacy OAuth App fallback when GITHUB_APP_SLUG is not set
            url = GITHUB_OAUTH_AUTHORIZE
                + "?client_id=" + UriUtils.encodeQueryParam(clientId.trim(), StandardCharsets.UTF_8)
                + "&redirect_uri=" + UriUtils.encodeQueryParam(redirectUri.trim(), StandardCharsets.UTF_8)
                + "&scope=" + UriUtils.encodeQueryParam("read:user repo", StandardCharsets.UTF_8)
                + "&state=" + UriUtils.encodeQueryParam(state, StandardCharsets.UTF_8);
        }

        return Map.of("authorizeUrl", url, "state", state, "mode", hasText(appSlug) ? "GITHUB_APP" : "OAUTH");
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

        JsonNode tokJson = exchangeOAuthToken(Map.of(
            "client_id", clientId.trim(),
            "client_secret", clientSecret.trim(),
            "code", code.trim(),
            "redirect_uri", redirectUri.trim()
        ));
        String accessToken = tokJson.path("access_token").asText("");
        if (!hasText(accessToken)) {
            String errDesc = tokJson.path("error_description").asText(tokJson.path("error").asText("Lỗi đổi OAuth token"));
            throw ApiException.invalid("GitHub App xác thực thất bại: " + errDesc);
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

    public String tokenForProject(UUID ownerId, TestProject project) {
        GitHubProjectBinding binding = bindings.findByProjectId(project.id).orElse(null);
        if (binding != null && binding.connectionId != null) {
            GitHubConnection conn = connections.findByIdAndOwnerId(binding.connectionId, ownerId)
                .orElseThrow(() -> ApiException.invalid("Tài khoản GitHub đã bị ngắt kết nối. Hãy kết nối lại GitHub App hoặc PAT."));
            return validAccessToken(conn);
        }
        return vault.decryptString(project.githubTokenEnc);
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
        String token = validAccessToken(conn);
        int safePage = Math.max(1, Math.min(20, page));
        String needle = query == null ? "" : query.trim().toLowerCase(Locale.ROOT);
        List<Map<String, Object>> out = new ArrayList<>();
        Set<Long> seenRepoIds = new HashSet<>();

        if ("GITHUB_APP".equalsIgnoreCase(conn.provider)) {
            // Only list repositories explicitly granted by the user to this GitHub App installation(s)
            List<Long> instIds = new ArrayList<>();
            try {
                JsonNode instRoot = githubGetJson(GITHUB_API + "/user/installations?per_page=100", token);
                for (JsonNode inst : instRoot.path("installations")) {
                    String slug = inst.path("app_slug").asText("");
                    if (hasText(appSlug) && hasText(slug) && !appSlug.trim().equalsIgnoreCase(slug)) {
                        continue;
                    }
                    long id = inst.path("id").asLong(0);
                    if (id > 0 && !instIds.contains(id)) instIds.add(id);
                }
            } catch (Exception ignored) {
                // Fallback to stored installationId below
            }
            if (conn.installationId != null && !instIds.contains(conn.installationId)) {
                instIds.add(conn.installationId);
            }
            for (Long instId : instIds) {
                String url = GITHUB_API + "/user/installations/" + instId + "/repositories?per_page=100&page=" + safePage;
                JsonNode repoPage = githubGetJson(url, token);
                JsonNode reposArr = repoPage.has("repositories") ? repoPage.path("repositories") : repoPage;
                for (JsonNode r : reposArr) {
                    long repoId = r.path("id").asLong(0);
                    if (repoId > 0 && !seenRepoIds.add(repoId)) continue;
                    Map<String, Object> item = mapRepoItem(r, needle);
                    if (item != null) out.add(item);
                }
            }
            return out;
        }

        String url = GITHUB_API + "/user/repos?sort=updated&per_page=100&page=" + safePage + "&affiliation=owner,collaborator,organization_member";
        JsonNode root = githubGetJson(url, token);
        for (JsonNode r : root) {
            Map<String, Object> item = mapRepoItem(r, needle);
            if (item != null) out.add(item);
        }
        return out;
    }

    private Map<String, Object> mapRepoItem(JsonNode r, String needle) {
        String fullName = r.path("full_name").asText("");
        String desc = r.path("description").asText("");
        if (!needle.isEmpty()
            && !fullName.toLowerCase(Locale.ROOT).contains(needle)
            && !desc.toLowerCase(Locale.ROOT).contains(needle)) {
            return null;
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
        return item;
    }

    private JsonNode exchangeOAuthToken(Map<String, Object> tokenBody) {
        HttpHeaders headers = new HttpHeaders();
        headers.setAccept(List.of(MediaType.APPLICATION_JSON));
        headers.setContentType(MediaType.APPLICATION_JSON);
        ResponseEntity<String> tokResp = http.exchange(
            GITHUB_OAUTH_TOKEN, HttpMethod.POST, new HttpEntity<>(tokenBody, headers), String.class
        );
        try {
            return json.readTree(tokResp.getBody() == null ? "{}" : tokResp.getBody());
        } catch (Exception e) {
            throw ApiException.invalid("Không thể đọc phản hồi OAuth token từ GitHub.");
        }
    }

    @Transactional
    protected String validAccessToken(GitHubConnection conn) {
        String token = vault.decryptString(conn.accessTokenEnc);
        if (!hasText(token)) {
            throw ApiException.invalid("Token kết nối GitHub đã bị thu hồi hoặc không đọc được.");
        }
        if (conn.tokenExpiresAt != null
            && conn.tokenExpiresAt.isBefore(Instant.now().plusSeconds(60))) {
            if (!hasText(conn.refreshTokenEnc) || !hasText(clientId) || !hasText(clientSecret)) {
                throw ApiException.invalid("Phiên GitHub App đã hết hạn hoặc máy chủ thiếu cấu hình App. Hãy kết nối lại GitHub App.");
            }
            String refresh = vault.decryptString(conn.refreshTokenEnc);
            if (hasText(refresh)) {
                JsonNode tokJson = exchangeOAuthToken(Map.of(
                    "client_id", clientId.trim(),
                    "client_secret", clientSecret.trim(),
                    "grant_type", "refresh_token",
                    "refresh_token", refresh
                ));
                String newAccess = tokJson.path("access_token").asText("");
                if (hasText(newAccess)) {
                    conn.accessTokenEnc = vault.encryptString(newAccess);
                    String newRefresh = tokJson.path("refresh_token").asText("");
                    if (hasText(newRefresh)) conn.refreshTokenEnc = vault.encryptString(newRefresh);
                    long expiresIn = tokJson.path("expires_in").asLong(0);
                    if (expiresIn > 0) conn.tokenExpiresAt = Instant.now().plusSeconds(expiresIn);
                    conn.updatedAt = Instant.now();
                    connections.save(conn);
                    return newAccess;
                }
                throw ApiException.invalid("Không thể gia hạn phiên GitHub App. Hãy kết nối lại tài khoản GitHub.");
            }
        }
        return token;
    }

    public List<Map<String, Object>> listBranches(UUID ownerId, UUID connectionId, String repoOwner, String repoName) {
        GitHubConnection conn = connections.findByIdAndOwnerId(connectionId, ownerId)
            .orElseThrow(ApiException::missing);
        String token = validAccessToken(conn);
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

    public List<Map<String, Object>> listContents(UUID ownerId, UUID connectionId, String repoOwner, String repoName, String path, String ref) {
        GitHubConnection conn = connections.findByIdAndOwnerId(connectionId, ownerId)
            .orElseThrow(ApiException::missing);
        String token = validAccessToken(conn);
        String safePath = sanitizeRepoPath(path);
        String encOwner = UriUtils.encodePathSegment(repoOwner, StandardCharsets.UTF_8);
        String encRepo = UriUtils.encodePathSegment(repoName, StandardCharsets.UTF_8);
        StringBuilder url = new StringBuilder(GITHUB_API)
            .append("/repos/").append(encOwner).append("/").append(encRepo).append("/contents");
        if (!safePath.isEmpty()) {
            for (String seg : safePath.split("/")) {
                if (!seg.isEmpty()) {
                    url.append("/").append(UriUtils.encodePathSegment(seg, StandardCharsets.UTF_8));
                }
            }
        }
        if (hasText(ref)) {
            url.append("?ref=").append(UriUtils.encodeQueryParam(ref.trim(), StandardCharsets.UTF_8));
        }

        JsonNode root = githubGetJson(url.toString(), token);
        List<Map<String, Object>> items = new ArrayList<>();
        Iterable<JsonNode> nodes = root.isArray() ? root : List.of(root);
        for (JsonNode n : nodes) {
            String name = n.path("name").asText("");
            String itemPath = n.path("path").asText("");
            String type = n.path("type").asText("file");
            long size = n.path("size").asLong(0);
            if (!hasText(name) || isSecretFilePath(itemPath)) continue;
            String ext = fileExtension(name);
            boolean supported = "dir".equals(type) || (SUPPORTED_DOC_EXTS.contains(ext) && size <= MAX_REST_FILE_BYTES);
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("name", name);
            m.put("path", itemPath);
            m.put("type", type);
            m.put("size", size);
            m.put("sha", n.path("sha").asText(""));
            m.put("extension", ext);
            m.put("supported", supported);
            items.add(m);
        }
        items.sort((a, b) -> {
            boolean ad = "dir".equals(a.get("type"));
            boolean bd = "dir".equals(b.get("type"));
            if (ad != bd) return ad ? -1 : 1;
            return String.valueOf(a.get("name")).compareToIgnoreCase(String.valueOf(b.get("name")));
        });
        return items;
    }

    public Map<String, Object> readRepoFiles(UUID ownerId, UUID connectionId, String repoOwner, String repoName, String ref, List<String> paths) {
        GitHubConnection conn = connections.findByIdAndOwnerId(connectionId, ownerId)
            .orElseThrow(ApiException::missing);
        String token = validAccessToken(conn);
        if (paths == null || paths.isEmpty()) {
            throw ApiException.invalid("Hãy chọn ít nhất 1 file trên GitHub.");
        }
        if (paths.size() > 10) {
            throw ApiException.invalid("Mỗi lần chỉ nhập tối đa 10 file từ GitHub.");
        }

        String encOwner = UriUtils.encodePathSegment(repoOwner, StandardCharsets.UTF_8);
        String encRepo = UriUtils.encodePathSegment(repoName, StandardCharsets.UTF_8);
        List<Map<String, Object>> fileResults = new ArrayList<>();
        StringBuilder combined = new StringBuilder();
        long totalBytes = 0L;

        for (String rawPath : paths) {
            String safePath = sanitizeRepoPath(rawPath);
            if (safePath.isEmpty() || isSecretFilePath(safePath)) {
                fileResults.add(Map.of("path", String.valueOf(rawPath), "ok", false, "error", "Đường dẫn bị chặn bảo mật."));
                continue;
            }
            StringBuilder url = new StringBuilder(GITHUB_API)
                .append("/repos/").append(encOwner).append("/").append(encRepo).append("/contents");
            for (String seg : safePath.split("/")) {
                if (!seg.isEmpty()) {
                    url.append("/").append(UriUtils.encodePathSegment(seg, StandardCharsets.UTF_8));
                }
            }
            if (hasText(ref)) {
                url.append("?ref=").append(UriUtils.encodeQueryParam(ref.trim(), StandardCharsets.UTF_8));
            }
            try {
                byte[] rawBytes = githubGetRawBytes(url.toString(), token);
                if (rawBytes.length > MAX_REST_FILE_BYTES) {
                    fileResults.add(Map.of("path", safePath, "ok", false, "error", "File vượt quá 10 MB."));
                    continue;
                }
                totalBytes += rawBytes.length;
                if (totalBytes > MAX_REST_FILE_BYTES) {
                    fileResults.add(Map.of("path", safePath, "ok", false, "error", "Tổng dung lượng các file vượt quá 10 MB."));
                    break;
                }
                String ext = fileExtension(safePath);
                String mime = ".pdf".equals(ext) ? "application/pdf" : "text/plain";
                String extracted;
                int pageCount = 1;
                if (".pdf".equals(ext)) {
                    Map<String, Object> aiReq = new LinkedHashMap<>();
                    aiReq.put("filename", safePath.contains("/") ? safePath.substring(safePath.lastIndexOf('/') + 1) : safePath);
                    aiReq.put("contentType", mime);
                    aiReq.put("contentBase64", Base64.getEncoder().encodeToString(rawBytes));
                    JsonNode exNode = ai.call("/agent/docs/extract-base64", aiReq);
                    extracted = exNode.path("extractedText").asText("");
                    pageCount = exNode.path("pageCount").asInt(1);
                } else {
                    extracted = new String(rawBytes, StandardCharsets.UTF_8);
                }
                if (combined.length() > 0) combined.append("\n\n");
                combined.append("---\n# [GitHub: ").append(repoOwner).append("/").append(repoName).append("] ").append(safePath).append("\n")
                    .append(extracted);
                Map<String, Object> fr = new LinkedHashMap<>();
                fr.put("path", safePath);
                fr.put("ok", true);
                fr.put("sizeBytes", rawBytes.length);
                fr.put("charCount", extracted.length());
                fr.put("pageCount", pageCount);
                fileResults.add(fr);
            } catch (Exception ex) {
                fileResults.add(Map.of("path", safePath, "ok", false, "error", ex.getMessage() == null ? "Lỗi đọc file" : ex.getMessage()));
            }
        }
        String text = combined.toString();
        if (text.length() > 200_000) text = text.substring(0, 200_000);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", fileResults.stream().anyMatch(m -> Boolean.TRUE.equals(m.get("ok"))));
        out.put("files", fileResults);
        out.put("combinedText", text);
        out.put("charCount", text.length());
        return out;
    }

    @Transactional
    public Map<String, Object> importFilesToProject(UUID ownerId, UUID projectId, UUID connectionId, String repoFullName, String ref, List<String> paths) {
        TestProject p = ownedProject(ownerId, projectId);
        if (repoFullName == null || !repoFullName.matches("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")) {
            throw ApiException.invalid("Tên repository không hợp lệ.");
        }
        String[] parts = repoFullName.split("/");
        Map<String, Object> res = readRepoFiles(ownerId, connectionId, parts[0], parts[1], ref, paths);
        String text = String.valueOf(res.getOrDefault("combinedText", "")).trim();
        if (!text.isEmpty()) {
            String merged = (!hasText(p.docsContext)) ? text : (p.docsContext + "\n\n" + text);
            if (merged.length() > 200_000) merged = merged.substring(0, 200_000);
            p.docsContext = merged;
            p.githubRepoUrl = "https://github.com/" + repoFullName;
            if (hasText(ref)) p.githubBranch = ref.trim();
            p.updatedAt = Instant.now();
            projects.save(p);

            if (sources != null) {
                ProjectContextSource s = new ProjectContextSource();
                s.projectId = projectId;
                s.sourceType = "PRD_DOC";
                s.title = "GitHub: " + repoFullName + " (" + paths.size() + " file)";
                s.repoUrl = p.githubRepoUrl;
                s.repoBranch = p.githubBranch;
                s.contentText = text.length() > 50_000 ? text.substring(0, 50_000) : text;
                s.updatedAt = Instant.now();
                sources.save(s);
            }
        }
        return res;
    }

    private byte[] githubGetRawBytes(String url, String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setAccept(List.of(MediaType.valueOf("application/vnd.github.raw")));
        headers.set("X-GitHub-Api-Version", "2022-11-28");
        headers.set("User-Agent", "LoadSense-GitHubIntegration/4.0");
        headers.setBearerAuth(token);
        try {
            ResponseEntity<byte[]> resp = http.exchange(url, HttpMethod.GET, new HttpEntity<>(headers), byte[].class);
            return resp.getBody() == null ? new byte[0] : resp.getBody();
        } catch (HttpStatusCodeException ex) {
            throw ApiException.invalid("GitHub trả lỗi HTTP " + ex.getStatusCode().value() + " khi đọc file.");
        }
    }

    private static String sanitizeRepoPath(String raw) {
        if (raw == null) return "";
        String norm = raw.replace("\\", "/").trim().replaceAll("^/+", "").replaceAll("/+$", "");
        if (norm.contains("..")) {
            throw ApiException.invalid("Đường dẫn repository không hợp lệ.");
        }
        return norm;
    }

    private static boolean isSecretFilePath(String path) {
        String low = (path == null ? "" : path).toLowerCase(Locale.ROOT);
        String name = low.contains("/") ? low.substring(low.lastIndexOf('/') + 1) : low;
        return name.equals(".env") || name.startsWith(".env.")
            || name.endsWith(".pem") || name.endsWith(".key") || name.endsWith(".p12")
            || name.equals("id_rsa") || name.equals("id_ed25519") || name.startsWith("credentials.");
    }

    private static String fileExtension(String name) {
        if (name == null) return "";
        int dot = name.lastIndexOf('.');
        return dot >= 0 ? name.substring(dot).toLowerCase(Locale.ROOT) : "";
    }

    public Map<String, Object> bindProjectRepo(UUID ownerId, UUID projectId, UUID connectionId, String repoFullName, String branch) {
        TestProject p = ownedProject(ownerId, projectId);
        if (repoFullName == null || !repoFullName.matches("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")) {
            throw ApiException.invalid("Tên repository không hợp lệ (định dạng owner/repo).");
        }
        String token = null;
        if (connectionId != null) {
            GitHubConnection conn = connections.findByIdAndOwnerId(connectionId, ownerId)
                .orElseThrow(ApiException::missing);
            token = validAccessToken(conn);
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
        GitHubProjectBinding binding = bindings.findByProjectId(projectId).orElse(null);
        String pat = tokenForProject(ownerId, p);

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
        String pat = tokenForProject(ownerId, p);
        if (hasText(pat)) reqBody.put("githubToken", pat);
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
        if ("GITHUB_APP".equalsIgnoreCase(c.provider)) {
            String manageUrl = c.installationId != null
                ? "https://github.com/settings/installations/" + c.installationId
                : (hasText(appSlug) ? "https://github.com/apps/" + appSlug.trim() + "/installations/new" : null);
            m.put("manageReposUrl", manageUrl);
        }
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
