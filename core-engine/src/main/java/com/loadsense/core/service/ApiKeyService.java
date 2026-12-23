package com.loadsense.core.service;

import com.loadsense.core.dto.ApiDtos.ApiKeyCreatedDto;
import com.loadsense.core.dto.ApiDtos.ApiKeySummaryDto;
import com.loadsense.core.dto.ApiDtos.CreateApiKeyRequest;
import com.loadsense.core.entity.UserApiKey;
import com.loadsense.core.repository.UserApiKeyRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Service
public class ApiKeyService {
    private static final String KEY_PREFIX_TAG = "ls_";
    private final UserApiKeyRepository keys;
    private final SecureRandom random = new SecureRandom();

    public ApiKeyService(UserApiKeyRepository keys) {
        this.keys = keys;
    }

    public List<ApiKeySummaryDto> list(UUID userId) {
        return keys.findByUserIdOrderByCreatedAtDesc(userId).stream()
            .map(this::toSummary)
            .toList();
    }

    @Transactional
    public ApiKeyCreatedDto create(UUID userId, CreateApiKeyRequest req) {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String rawSecret = KEY_PREFIX_TAG + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        String prefix = rawSecret.substring(0, Math.min(11, rawSecret.length()));

        UserApiKey entity = new UserApiKey();
        entity.userId = userId;
        entity.name = req.name().trim();
        entity.keyPrefix = prefix;
        entity.keyHash = sha256Hex(rawSecret);
        entity.scopes = (req.scopes() == null || req.scopes().isBlank())
            ? "project:read,project:write,run:execute"
            : req.scopes().trim();
        if (req.expiresInDays() != null && req.expiresInDays() > 0) {
            entity.expiresAt = Instant.now().plus(req.expiresInDays(), ChronoUnit.DAYS);
        }
        entity.createdAt = Instant.now();
        UserApiKey saved = keys.save(entity);
        return new ApiKeyCreatedDto(
            saved.id,
            saved.name,
            saved.keyPrefix,
            rawSecret,
            saved.scopes,
            saved.expiresAt,
            saved.createdAt
        );
    }

    @Transactional
    public void revoke(UUID userId, UUID keyId) {
        UserApiKey entity = keys.findByIdAndUserId(keyId, userId).orElseThrow(ApiException::missing);
        entity.revoked = true;
        keys.save(entity);
    }

    @Transactional
    public Optional<UserApiKey> authenticate(String rawKey) {
        if (rawKey == null || !rawKey.startsWith(KEY_PREFIX_TAG) || rawKey.length() < 16) {
            return Optional.empty();
        }
        String hash = sha256Hex(rawKey.trim());
        Optional<UserApiKey> found = keys.findByKeyHash(hash);
        if (found.isEmpty()) return Optional.empty();
        UserApiKey k = found.get();
        if (k.revoked) return Optional.empty();
        if (k.expiresAt != null && k.expiresAt.isBefore(Instant.now())) return Optional.empty();
        k.lastUsedAt = Instant.now();
        keys.save(k);
        return Optional.of(k);
    }

    private ApiKeySummaryDto toSummary(UserApiKey k) {
        return new ApiKeySummaryDto(
            k.id, k.name, k.keyPrefix, k.scopes, k.revoked, k.lastUsedAt, k.expiresAt, k.createdAt
        );
    }

    static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
