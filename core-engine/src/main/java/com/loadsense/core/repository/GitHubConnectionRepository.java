package com.loadsense.core.repository;

import com.loadsense.core.entity.GitHubConnection;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface GitHubConnectionRepository extends JpaRepository<GitHubConnection, UUID> {
    List<GitHubConnection> findByOwnerIdOrderByUpdatedAtDesc(UUID ownerId);
    Optional<GitHubConnection> findByIdAndOwnerId(UUID id, UUID ownerId);
    Optional<GitHubConnection> findFirstByOwnerIdAndProviderAndGithubLogin(UUID ownerId, String provider, String githubLogin);
}
