package com.loadsense.core.repository;

import com.loadsense.core.entity.GitHubProjectBinding;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface GitHubProjectBindingRepository extends JpaRepository<GitHubProjectBinding, UUID> {
    Optional<GitHubProjectBinding> findByProjectId(UUID projectId);
}
