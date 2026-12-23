package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectRequirement;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProjectRequirementRepository extends JpaRepository<ProjectRequirement, UUID> {
    List<ProjectRequirement> findByProjectIdOrderByReqCodeAsc(UUID projectId);
    Optional<ProjectRequirement> findByProjectIdAndReqCode(UUID projectId, String reqCode);
}
