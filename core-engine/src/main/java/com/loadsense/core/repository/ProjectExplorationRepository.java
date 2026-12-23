package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectExploration;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.UUID;

public interface ProjectExplorationRepository extends JpaRepository<ProjectExploration, UUID> {
    List<ProjectExploration> findByProjectIdOrderByCreatedAtDesc(UUID projectId);
}
