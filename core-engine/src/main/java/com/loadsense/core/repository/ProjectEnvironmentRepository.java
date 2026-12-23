package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectEnvironment;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProjectEnvironmentRepository extends JpaRepository<ProjectEnvironment, UUID> {
    List<ProjectEnvironment> findByProjectIdOrderByIsDefaultDescCreatedAtAsc(UUID projectId);
    Optional<ProjectEnvironment> findByIdAndProjectId(UUID id, UUID projectId);
    Optional<ProjectEnvironment> findFirstByProjectIdAndIsDefaultTrue(UUID projectId);
}
