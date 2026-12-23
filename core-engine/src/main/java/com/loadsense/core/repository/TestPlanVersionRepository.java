package com.loadsense.core.repository;

import com.loadsense.core.entity.TestPlanVersion;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface TestPlanVersionRepository extends JpaRepository<TestPlanVersion, UUID> {
    List<TestPlanVersion> findByProjectIdOrderByVersionNumberDesc(UUID projectId);
    Optional<TestPlanVersion> findFirstByProjectIdOrderByVersionNumberDesc(UUID projectId);
}
