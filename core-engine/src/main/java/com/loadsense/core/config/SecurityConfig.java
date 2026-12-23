package com.loadsense.core.config;

import java.nio.charset.StandardCharsets;
import java.util.List;
import javax.crypto.spec.SecretKeySpec;
import com.loadsense.core.service.ApiKeyService;
import com.nimbusds.jose.jwk.source.ImmutableSecret;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.*;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.oauth2.server.resource.web.BearerTokenResolver;
import org.springframework.security.oauth2.server.resource.web.DefaultBearerTokenResolver;
import org.springframework.security.oauth2.server.resource.web.authentication.BearerTokenAuthenticationFilter;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.cors.*;

@Configuration
public class SecurityConfig {
    @Bean PasswordEncoder passwordEncoder() { return new BCryptPasswordEncoder(); }
    @Bean JwtDecoder jwtDecoder(@Value("${loadsense.jwt.secret}") String secret) {
        if (secret.getBytes(StandardCharsets.UTF_8).length<32) throw new IllegalStateException("JWT_SECRET cần ít nhất 32 byte");
        var decoder=NimbusJwtDecoder.withSecretKey(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8),"HmacSHA256"))
            .macAlgorithm(MacAlgorithm.HS256).build();
        decoder.setJwtValidator(JwtValidators.createDefaultWithIssuer("loadsense"));
        return decoder;
    }
    @Bean JwtEncoder jwtEncoder(@Value("${loadsense.jwt.secret}") String secret) {
        return new NimbusJwtEncoder(new ImmutableSecret<>(secret.getBytes(StandardCharsets.UTF_8)));
    }
    @Bean SecurityFilterChain security(HttpSecurity http, ApiKeyService apiKeyService) throws Exception {
        return http.csrf(c -> c.disable()).cors(c -> {})
            .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(a -> a.requestMatchers("/api/auth/**","/api/health","/api/integrations/github/callback","/ws","/demo/echo","/error").permitAll()
                .anyRequest().authenticated())
            .addFilterBefore(new ApiKeyAuthenticationFilter(apiKeyService), BearerTokenAuthenticationFilter.class)
            .oauth2ResourceServer(o -> o.bearerTokenResolver(apiKeyAwareBearerTokenResolver()).jwt(j -> {})).build();
    }
    private BearerTokenResolver apiKeyAwareBearerTokenResolver() {
        DefaultBearerTokenResolver delegate = new DefaultBearerTokenResolver();
        return request -> {
            String token = delegate.resolve(request);
            if (token == null && "GET".equalsIgnoreCase(request.getMethod())
                && request.getRequestURI() != null && request.getRequestURI().contains("/media/")) {
                String qTok = request.getParameter("access_token");
                if (qTok != null && !qTok.isBlank()) {
                    token = qTok.trim();
                }
            }
            return (token != null && token.startsWith("ls_")) ? null : token;
        };
    }
    @Bean CorsConfigurationSource cors(@Value("${loadsense.allowed-origins}") List<String> origins) {
        var config=new CorsConfiguration(); config.setAllowedOriginPatterns(origins);
        config.setAllowedMethods(List.of("GET","POST","PUT","PATCH","DELETE","OPTIONS"));
        config.setAllowedHeaders(List.of("Authorization","Content-Type","X-API-Key"));
        var source=new UrlBasedCorsConfigurationSource(); source.registerCorsConfiguration("/**",config); return source;
    }
}
