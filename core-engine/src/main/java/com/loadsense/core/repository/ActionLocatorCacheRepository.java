package com.loadsense.core.repository;

import com.loadsense.core.entity.ActionLocatorCacheEntry;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ActionLocatorCacheRepository extends JpaRepository<ActionLocatorCacheEntry, UUID> {
    List<ActionLocatorCacheEntry> findByProjectId(UUID projectId);
    Optional<ActionLocatorCacheEntry> findByProjectIdAndRouteKeyAndRoleNameAndIntentHash(
        UUID projectId, String routeKey, String roleName, String intentHash
    );
}
