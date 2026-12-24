package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectBrowserCaseRevision;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProjectBrowserCaseRevisionRepository extends JpaRepository<ProjectBrowserCaseRevision, UUID> {
    @EntityGraph(attributePaths = "context")
    List<ProjectBrowserCaseRevision> findTop30ByProjectIdOrderByCreatedAtDescIdDesc(UUID projectId);

    @EntityGraph(attributePaths = "context")
    Optional<ProjectBrowserCaseRevision> findByIdAndProjectId(UUID id, UUID projectId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select r from ProjectBrowserCaseRevision r join fetch r.context where r.id = :id and r.projectId = :projectId")
    Optional<ProjectBrowserCaseRevision> lockRevision(UUID id, UUID projectId);
}
