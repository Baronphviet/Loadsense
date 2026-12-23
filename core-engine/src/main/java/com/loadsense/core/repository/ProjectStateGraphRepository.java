package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectStateGraph;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface ProjectStateGraphRepository extends JpaRepository<ProjectStateGraph, UUID> {
    Optional<ProjectStateGraph> findFirstByProjectIdOrderByCreatedAtDesc(UUID projectId);
}
