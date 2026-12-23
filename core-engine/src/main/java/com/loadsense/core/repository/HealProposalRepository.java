package com.loadsense.core.repository;

import com.loadsense.core.entity.HealProposal;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface HealProposalRepository extends JpaRepository<HealProposal, UUID> {
    List<HealProposal> findByProjectIdOrderByCreatedAtDesc(UUID projectId);
    List<HealProposal> findByProjectIdAndStatusOrderByCreatedAtDesc(UUID projectId, String status);
    List<HealProposal> findBySuiteIdOrderByCreatedAtDesc(UUID suiteId);
    Optional<HealProposal> findByIdAndProjectId(UUID id, UUID projectId);
    long countBySuiteIdAndStatus(UUID suiteId, String status);
}
