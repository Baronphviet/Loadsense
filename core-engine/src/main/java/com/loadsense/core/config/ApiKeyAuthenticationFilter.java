package com.loadsense.core.config;

import com.loadsense.core.entity.UserApiKey;
import com.loadsense.core.service.ApiKeyService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.MediaType;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Authenticates requests carrying ``X-API-Key: ls_...`` (or ``Authorization: Bearer ls_...``)
 * and binds a synthetic JwtAuthenticationToken so all controllers keep using
 * ``@AuthenticationPrincipal Jwt jwt`` without signature changes.
 */
public class ApiKeyAuthenticationFilter extends OncePerRequestFilter {
    private final ApiKeyService apiKeyService;

    public ApiKeyAuthenticationFilter(ApiKeyService apiKeyService) {
        this.apiKeyService = apiKeyService;
    }

    @Override
    protected void doFilterInternal(
        HttpServletRequest request,
        HttpServletResponse response,
        FilterChain filterChain
    ) throws ServletException, IOException {
        if (SecurityContextHolder.getContext().getAuthentication() == null) {
            String rawKey = extractApiKey(request);
            if (rawKey != null) {
                Optional<UserApiKey> authKey = apiKeyService.authenticate(rawKey);
                if (authKey.isEmpty()) {
                    response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
                    response.setCharacterEncoding(StandardCharsets.UTF_8.name());
                    response.setContentType("application/json;charset=UTF-8");
                    response.getWriter().write("{\"code\":\"INVALID_API_KEY\",\"message\":\"API key không hợp lệ hoặc đã bị thu hồi\"}");
                    return;
                }
                UserApiKey k = authKey.get();
                Instant now = Instant.now();
                Jwt jwt = new Jwt(
                    "api-key:" + k.keyPrefix,
                    now,
                    k.expiresAt != null ? k.expiresAt : now.plusSeconds(3600),
                    Map.of("alg", "HS256", "typ", "JWT"),
                    Map.of(
                        "iss", "loadsense",
                        "sub", k.userId.toString(),
                        "authType", "api_key",
                        "apiKeyId", k.id.toString(),
                        "scopes", k.scopes == null ? "" : k.scopes
                    )
                );
                SecurityContextHolder.getContext().setAuthentication(
                    new JwtAuthenticationToken(jwt, List.of())
                );
            }
        }
        filterChain.doFilter(request, response);
    }

    private String extractApiKey(HttpServletRequest request) {
        String headerKey = request.getHeader("X-API-Key");
        if (headerKey != null && !headerKey.isBlank()) {
            return headerKey.trim();
        }
        String auth = request.getHeader("Authorization");
        if (auth != null && auth.startsWith("Bearer ls_")) {
            return auth.substring("Bearer ".length()).trim();
        }
        if ("GET".equalsIgnoreCase(request.getMethod())
            && request.getRequestURI() != null && request.getRequestURI().contains("/media/")) {
            String qTok = request.getParameter("access_token");
            if (qTok != null && qTok.trim().startsWith("ls_")) {
                return qTok.trim();
            }
        }
        return null;
    }
}
