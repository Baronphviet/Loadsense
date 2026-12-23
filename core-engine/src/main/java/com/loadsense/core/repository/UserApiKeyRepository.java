package com.loadsense.core.repository;

import com.loadsense.core.entity.UserApiKey;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface UserApiKeyRepository extends JpaRepository<UserApiKey, UUID> {
    List<UserApiKey> findByUserIdAndRevokedFalseOrderByCreatedAtDesc(UUID userId);
    List<UserApiKey> findByUserIdOrderByCreatedAtDesc(UUID userId);
    Optional<UserApiKey> findByKeyHash(String keyHash);
    Optional<UserApiKey> findByIdAndUserId(UUID id, UUID userId);
}
