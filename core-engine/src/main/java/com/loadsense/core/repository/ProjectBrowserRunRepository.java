package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectBrowserRun;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Slice;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface ProjectBrowserRunRepository extends JpaRepository<ProjectBrowserRun, UUID> {
    @EntityGraph(attributePaths = {"revision", "revision.context"})
    Slice<ProjectBrowserRun> findByProjectIdOrderByStartedAtDescIdDesc(UUID projectId, Pageable page);

    @EntityGraph(attributePaths = {"revision", "revision.context"})
    Optional<ProjectBrowserRun> findByProjectIdAndRequestId(UUID projectId, UUID requestId);
}
