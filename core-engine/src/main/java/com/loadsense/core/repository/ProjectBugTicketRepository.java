package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectBugTicket;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProjectBugTicketRepository extends JpaRepository<ProjectBugTicket, UUID> {
    List<ProjectBugTicket> findByProjectIdOrderByCreatedAtDesc(UUID projectId);
    Optional<ProjectBugTicket> findByIdAndProjectId(UUID id, UUID projectId);
    long countByProjectId(UUID projectId);
    Optional<ProjectBugTicket> findFirstByProjectIdAndFingerprint(UUID projectId, String fingerprint);
}
