package com.loadsense.core.repository;

import com.loadsense.core.entity.ProjectAgentMessage;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.UUID;

public interface ProjectAgentMessageRepository extends JpaRepository<ProjectAgentMessage, UUID> {
    List<ProjectAgentMessage> findByProjectIdOrderByCreatedAtAsc(UUID projectId);
    List<ProjectAgentMessage> findByProjectIdAndSessionIdOrderByCreatedAtAsc(UUID projectId, String sessionId);
}
