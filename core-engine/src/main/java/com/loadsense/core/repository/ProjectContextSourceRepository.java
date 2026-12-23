package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectContextSource;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProjectContextSourceRepository extends JpaRepository<ProjectContextSource, UUID> {
    List<ProjectContextSource> findByProjectIdOrderByCreatedAtDesc(UUID projectId);
    Optional<ProjectContextSource> findByIdAndProjectId(UUID id, UUID projectId);
}
