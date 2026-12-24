package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectBrowserContext;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProjectBrowserContextRepository extends JpaRepository<ProjectBrowserContext, UUID> {
    List<ProjectBrowserContext> findTop20ByProjectIdOrderByCapturedAtDescIdDesc(UUID projectId);
    Optional<ProjectBrowserContext> findByIdAndProjectId(UUID id, UUID projectId);
}
