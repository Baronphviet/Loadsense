package com.loadsense.core.repository;

import com.loadsense.core.entity.TestProject;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface TestProjectRepository extends JpaRepository<TestProject, UUID> {
    List<TestProject> findByUserIdOrderByUpdatedAtDesc(UUID userId);
    Optional<TestProject> findByIdAndUserId(UUID id, UUID userId);
}
