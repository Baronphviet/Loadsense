package com.loadsense.core;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.client.AiClient;
import com.loadsense.core.entity.GitHubConnection;
import com.loadsense.core.entity.GitHubProjectBinding;
import com.loadsense.core.entity.TestProject;
import com.loadsense.core.repository.GitHubConnectionRepository;
import com.loadsense.core.repository.GitHubProjectBindingRepository;
import com.loadsense.core.repository.TestProjectRepository;
import com.loadsense.core.service.ApiException;
import com.loadsense.core.service.GitHubIntegrationService;
import com.loadsense.core.service.SecretVaultService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Transactional;

import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.mockito.Mockito.verify;
import org.mockito.ArgumentCaptor;

@SpringBootTest
@ActiveProfiles("test")
@Transactional
class GitHubIntegrationTest {
    @Autowired GitHubIntegrationService github;
    @Autowired GitHubConnectionRepository connRepo;
    @Autowired GitHubProjectBindingRepository bindingRepo;
    @Autowired TestProjectRepository projectRepo;
    @Autowired SecretVaultService vault;
    @Autowired ObjectMapper json;

    @MockBean AiClient ai;

    @Test
    void publicConfigAndInvalidOAuthStateAreRejected() {
        Map<String, Object> cfg = github.publicConfig();
        assertNotNull(cfg.get("oauthEnabled"));
        assertThrows(ApiException.class, () -> github.handleOAuthCallback("bad-code", "invalid-state", null));
        assertThrows(ApiException.class, () -> github.connectWithPat(UUID.randomUUID(), "short"));
    }

    @Test
    void syncProjectGitHubPersistsSummaryAndReportsHonestErrors() throws Exception {
        UUID ownerId = UUID.randomUUID();
        TestProject p = new TestProject();
        p.userId = ownerId;
        p.name = "Demo GH";
        p.baseUrl = "http://localhost:3000";
        p.githubRepoUrl = "https://github.com/acme/shop";
        p.githubTokenEnc = vault.encryptString("ghp_dummySecretToken123456");
        p = projectRepo.save(p);

        when(ai.call(eq("/agent/github/sync"), any())).thenReturn(json.readTree("""
            {
              "connected": true,
              "status": "OK",
              "repoFullName": "acme/shop",
              "defaultBranch": "main",
              "commitSha": "deadbeef01",
              "filesScanned": 42,
              "filesIndexed": 18,
              "frameworks": ["React", "Express"],
              "detectedApis": ["PATCH /api/products/:id"]
            }
            """));

        Map<String, Object> okRes = github.syncProjectGitHub(ownerId, p.id);
        assertEquals(true, okRes.get("connected"));
        assertEquals("CONNECTED", okRes.get("syncStatus"));
        assertEquals("deadbeef01", okRes.get("lastCommitSha"));

        var binding = bindingRepo.findByProjectId(p.id).orElseThrow();
        assertEquals("acme/shop", binding.repoFullName);
        assertEquals("CONNECTED", binding.syncStatus);
        assertNull(binding.syncError);

        // Now simulate RATE_LIMITED error -> stored honestly without swallowing
        when(ai.call(eq("/agent/github/sync"), any())).thenReturn(json.readTree("""
            {
              "connected": false,
              "status": "RATE_LIMITED",
              "repoFullName": "acme/shop",
              "error": "Đã chạm giới hạn GitHub API (rate limit)."
            }
            """));
        Map<String, Object> errRes = github.syncProjectGitHub(ownerId, p.id);
        assertEquals(false, errRes.get("connected"));
        assertEquals("RATE_LIMITED", errRes.get("syncStatus"));
        assertTrue(String.valueOf(errRes.get("syncError")).contains("rate limit"));

        // Ensure connection tokens remain encrypted and never returned in DTOs
        GitHubConnection conn = new GitHubConnection();
        conn.ownerId = ownerId;
        conn.provider = "PAT";
        conn.githubLogin = "octocat";
        conn.accessTokenEnc = vault.encryptString("ghp_shouldNotLeak987654321");
        connRepo.save(conn);

        var list = github.listConnections(ownerId);
        assertEquals(1, list.size());
        assertFalse(list.get(0).containsKey("accessTokenEnc"));
        assertFalse(json.writeValueAsString(list).contains("ghp_shouldNotLeak987654321"));
    }

    @Test
    void sourceSearchForwardsDecryptedRepoTokenToAiOnDemandRead() throws Exception {
        UUID ownerId = UUID.randomUUID();
        TestProject p = new TestProject();
        p.userId = ownerId;
        p.name = "Private GH";
        p.baseUrl = "http://localhost:3000";
        p.githubRepoUrl = "https://github.com/acme/private-shop";
        p.githubTokenEnc = vault.encryptString("ghp_privateReadToken123456");
        p.codeSummaryJson = "{\"repoFullName\":\"acme/private-shop\",\"commitSha\":\"sha123\"}";
        p = projectRepo.save(p);
        when(ai.call(eq("/agent/github/search"), any())).thenReturn(json.readTree("{\"ok\":true,\"hits\":[]}"));

        github.searchProjectCode(ownerId, p.id, "auth login", "backend");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> request = ArgumentCaptor.forClass(Map.class);
        verify(ai).call(eq("/agent/github/search"), request.capture());
        assertEquals("sha123", request.getValue().get("ref"));
        assertEquals("ghp_privateReadToken123456", request.getValue().get("githubToken"));
    }

    @Test
    void appBindingUsesCurrentConnectionTokenInsteadOfStaleProjectCopy() throws Exception {
        UUID ownerId = UUID.randomUUID();
        TestProject p = new TestProject();
        p.userId = ownerId;
        p.name = "App GH";
        p.baseUrl = "http://localhost:3000";
        p.githubRepoUrl = "https://github.com/acme/private-shop";
        p.githubTokenEnc = vault.encryptString("stale-app-token");
        p.codeSummaryJson = "{\"repoFullName\":\"acme/private-shop\",\"commitSha\":\"sha123\"}";
        p = projectRepo.save(p);

        GitHubConnection conn = new GitHubConnection();
        conn.ownerId = ownerId;
        conn.provider = "GITHUB_APP";
        conn.githubLogin = "octocat";
        conn.installationId = 123L;
        conn.accessTokenEnc = vault.encryptString("current-app-token");
        conn = connRepo.save(conn);
        GitHubProjectBinding binding = new GitHubProjectBinding();
        binding.projectId = p.id;
        binding.connectionId = conn.id;
        binding.repoFullName = "acme/private-shop";
        bindingRepo.save(binding);
        when(ai.call(eq("/agent/github/search"), any())).thenReturn(json.readTree("{\"ok\":true,\"hits\":[]}"));

        github.searchProjectCode(ownerId, p.id, "auth login", "backend");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> request = ArgumentCaptor.forClass(Map.class);
        verify(ai).call(eq("/agent/github/search"), request.capture());
        assertEquals("current-app-token", request.getValue().get("githubToken"));
    }

    @Test
    void githubAppModeUsesInstallUrlWithoutBroadRepoScopeAndExposesManageUrl() {
        ReflectionTestUtils.setField(github, "clientId", "Iv1.testclientid");
        ReflectionTestUtils.setField(github, "clientSecret", "test-secret");
        ReflectionTestUtils.setField(github, "appSlug", "loadsenseqa");
        Map<String, Object> configured = github.publicConfig();
        assertEquals(true, configured.get("oauthEnabled"));
        assertEquals("https://github.com/apps/loadsenseqa/installations/new", configured.get("appInstallUrl"));

        UUID ownerId = UUID.randomUUID();
        Map<String, Object> auth = github.createAuthorizeUrl(ownerId);
        String url = String.valueOf(auth.get("authorizeUrl"));
        assertEquals("GITHUB_APP", auth.get("mode"));
        assertTrue(url.startsWith("https://github.com/apps/loadsenseqa/installations/new?state="));
        assertFalse(url.contains("scope="));

        GitHubConnection conn = new GitHubConnection();
        conn.ownerId = ownerId;
        conn.provider = "GITHUB_APP";
        conn.githubLogin = "vietpq";
        conn.installationId = 987654L;
        conn.accessTokenEnc = vault.encryptString("ghu_testUserToken");
        connRepo.save(conn);

        var list = github.listConnections(ownerId);
        assertEquals(1, list.size());
        assertEquals("https://github.com/settings/installations/987654", list.get(0).get("manageReposUrl"));
    }
}
