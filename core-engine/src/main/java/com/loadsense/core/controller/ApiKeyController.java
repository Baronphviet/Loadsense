package com.loadsense.core.controller;

import com.loadsense.core.dto.ApiDtos.ApiKeyCreatedDto;
import com.loadsense.core.dto.ApiDtos.ApiKeySummaryDto;
import com.loadsense.core.dto.ApiDtos.CreateApiKeyRequest;
import com.loadsense.core.service.ApiKeyService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/api-keys")
public class ApiKeyController {
    private final ApiKeyService apiKeys;

    public ApiKeyController(ApiKeyService apiKeys) {
        this.apiKeys = apiKeys;
    }

    @GetMapping
    public List<ApiKeySummaryDto> list(@AuthenticationPrincipal Jwt jwt) {
        return apiKeys.list(UUID.fromString(jwt.getSubject()));
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public ApiKeyCreatedDto create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody CreateApiKeyRequest req) {
        return apiKeys.create(UUID.fromString(jwt.getSubject()), req);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void revoke(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        apiKeys.revoke(UUID.fromString(jwt.getSubject()), id);
    }
}
