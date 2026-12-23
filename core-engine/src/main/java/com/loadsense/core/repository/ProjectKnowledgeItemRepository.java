package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectKnowledgeItem;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProjectKnowledgeItemRepository extends JpaRepository<ProjectKnowledgeItem, UUID> {
    List<ProjectKnowledgeItem> findByProjectIdOrderByUpdatedAtDesc(UUID projectId);
    List<ProjectKnowledgeItem> findByProjectIdAndStatusOrderByTrustScoreDesc(UUID projectId, String status);
    Optional<ProjectKnowledgeItem> findByIdAndProjectId(UUID id, UUID projectId);
}
