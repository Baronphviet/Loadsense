package com.loadsense.core.controller;

import com.loadsense.core.service.GitHubIntegrationService;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
public class GitHubIntegrationController {
    private final GitHubIntegrationService github;

    public GitHubIntegrationController(GitHubIntegrationService github) {
        this.github = github;
    }

    @GetMapping("/api/integrations/github/config")
    public Map<String, Object> config() {
        return github.publicConfig();
    }

    @PostMapping("/api/integrations/github/connect/url")
    public Map<String, Object> connectUrl(@AuthenticationPrincipal Jwt jwt) {
        return github.createAuthorizeUrl(UUID.fromString(jwt.getSubject()));
    }

    @GetMapping(value = "/api/integrations/github/callback", produces = MediaType.TEXT_HTML_VALUE)
    public ResponseEntity<String> callback(
        @RequestParam(required = false) String code,
        @RequestParam(required = false) String state,
        @RequestParam(name = "installation_id", required = false) Long installationId,
        @RequestParam(required = false) String error
    ) {
        if (error != null && !error.isBlank()) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(callbackHtml(false, null, null, "Người dùng đã hủy hoặc GitHub trả lỗi: " + esc(error)));
        }
        try {
            Map<String, Object> conn = github.handleOAuthCallback(code, state, installationId);
            String connId = String.valueOf(conn.getOrDefault("id", ""));
            String login = String.valueOf(conn.getOrDefault("githubLogin", ""));
            return ResponseEntity.ok(callbackHtml(true, connId, login, ""));
        } catch (Exception ex) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(callbackHtml(false, null, null, ex.getMessage()));
        }
    }

    @PostMapping("/api/integrations/github/connect-pat")
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> connectPat(@AuthenticationPrincipal Jwt jwt, @RequestBody Map<String, String> body) {
        return github.connectWithPat(UUID.fromString(jwt.getSubject()), body.get("token"));
    }

    @GetMapping("/api/integrations/github/connections")
    public List<Map<String, Object>> listConnections(@AuthenticationPrincipal Jwt jwt) {
        return github.listConnections(UUID.fromString(jwt.getSubject()));
    }

    @DeleteMapping("/api/integrations/github/connections/{connectionId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteConnection(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID connectionId) {
        github.deleteConnection(UUID.fromString(jwt.getSubject()), connectionId);
    }

    @GetMapping("/api/integrations/github/connections/{connectionId}/repos")
    public List<Map<String, Object>> listRepos(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable UUID connectionId,
        @RequestParam(required = false, defaultValue = "") String q,
        @RequestParam(required = false, defaultValue = "1") int page
    ) {
        return github.listRepos(UUID.fromString(jwt.getSubject()), connectionId, q, page);
    }

    @GetMapping("/api/integrations/github/connections/{connectionId}/repos/{owner}/{repo}/branches")
    public List<Map<String, Object>> listBranches(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable UUID connectionId,
        @PathVariable String owner,
        @PathVariable String repo
    ) {
        return github.listBranches(UUID.fromString(jwt.getSubject()), connectionId, owner, repo);
    }

    @GetMapping("/api/integrations/github/connections/{connectionId}/repos/{owner}/{repo}/contents")
    public List<Map<String, Object>> listContents(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable UUID connectionId,
        @PathVariable String owner,
        @PathVariable String repo,
        @RequestParam(required = false, defaultValue = "") String path,
        @RequestParam(required = false, defaultValue = "") String ref
    ) {
        return github.listContents(UUID.fromString(jwt.getSubject()), connectionId, owner, repo, path, ref);
    }

    @PostMapping("/api/integrations/github/connections/{connectionId}/repos/{owner}/{repo}/read-files")
    @SuppressWarnings("unchecked")
    public Map<String, Object> readFiles(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable UUID connectionId,
        @PathVariable String owner,
        @PathVariable String repo,
        @RequestBody Map<String, Object> body
    ) {
        String ref = body.get("ref") == null ? "" : String.valueOf(body.get("ref"));
        List<String> paths = body.get("paths") instanceof List<?> raw
            ? raw.stream().map(String::valueOf).toList()
            : List.of();
        return github.readRepoFiles(UUID.fromString(jwt.getSubject()), connectionId, owner, repo, ref, paths);
    }

    @PostMapping("/api/projects/{projectId}/github/import-files")
    public Map<String, Object> importFiles(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable UUID projectId,
        @RequestBody Map<String, Object> body
    ) {
        UUID connId = UUID.fromString(String.valueOf(body.get("connectionId")).trim());
        String repoFullName = String.valueOf(body.getOrDefault("repoFullName", "")).trim();
        String ref = body.get("ref") == null ? "" : String.valueOf(body.get("ref")).trim();
        List<String> paths = body.get("paths") instanceof List<?> raw
            ? raw.stream().map(String::valueOf).toList()
            : List.of();
        return github.importFilesToProject(UUID.fromString(jwt.getSubject()), projectId, connId, repoFullName, ref, paths);
    }

    @GetMapping("/api/projects/{projectId}/github/binding")
    public Map<String, Object> getBinding(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID projectId) {
        return github.getProjectBinding(UUID.fromString(jwt.getSubject()), projectId);
    }

    @PostMapping("/api/projects/{projectId}/github/bind")
    public Map<String, Object> bindRepo(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable UUID projectId,
        @RequestBody Map<String, String> body
    ) {
        UUID connId = (body.get("connectionId") == null || body.get("connectionId").isBlank())
            ? null
            : UUID.fromString(body.get("connectionId").trim());
        return github.bindProjectRepo(
            UUID.fromString(jwt.getSubject()),
            projectId,
            connId,
            body.get("repoFullName"),
            body.get("branch")
        );
    }

    @PostMapping("/api/projects/{projectId}/github/sync")
    public Map<String, Object> syncRepo(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID projectId) {
        return github.syncProjectGitHub(UUID.fromString(jwt.getSubject()), projectId);
    }

    @PostMapping("/api/projects/{projectId}/github/search")
    public Map<String, Object> searchCode(
        @AuthenticationPrincipal Jwt jwt,
        @PathVariable UUID projectId,
        @RequestBody Map<String, String> body
    ) {
        return github.searchProjectCode(
            UUID.fromString(jwt.getSubject()),
            projectId,
            body.get("query"),
            body.get("pathPrefix")
        );
    }

    private static String esc(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
    }

    private static String callbackHtml(boolean ok, String connId, String login, String error) {
        String safeConn = esc(connId);
        String safeLogin = esc(login);
        String safeErr = esc(error);
        String payload = ok
            ? "{ type: 'loadsense:github-connected', connectionId: '" + safeConn + "', githubLogin: '" + safeLogin + "' }"
            : "{ type: 'loadsense:github-error', error: '" + safeErr + "' }";
        String msg = ok
            ? "Đã kết nối GitHub thành công (" + safeLogin + "). Bạn có thể đóng cửa sổ này."
            : "Kết nối GitHub thất bại: " + safeErr;
        return "<!doctype html><html lang='vi'><head><meta charset='utf-8'><title>LoadSense GitHub</title>"
            + "<style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#fafafa;color:#111;}"
            + ".box{padding:24px 28px;border:1px solid #e4e4e7;border-radius:10px;background:#fff;max-width:420px;text-align:center;}</style></head>"
            + "<body><div class='box'><h3>LoadSense · GitHub</h3><p>" + msg + "</p></div>"
            + "<script>try{if(window.opener){window.opener.postMessage(" + payload + ",'*');}}catch(e){}"
            + (ok ? "setTimeout(function(){window.close();},900);" : "")
            + "</script></body></html>";
    }
}
