package com.loadsense.core.repository;

import com.loadsense.core.entity.TestSuite;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface TestSuiteRepository extends JpaRepository<TestSuite, UUID> {
    List<TestSuite> findByUserIdOrderByUpdatedAtDesc(UUID userId);
    List<TestSuite> findByProjectIdAndUserIdOrderByUpdatedAtDesc(UUID projectId, UUID userId);
    Optional<TestSuite> findByIdAndUserId(UUID id, UUID userId);

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("update TestSuite s set s.runStatus = 'FAILED', s.updatedAt = :now where s.id = :id and s.runStatus = 'RUNNING_BROWSER'")
    void markFunctionalStartFailed(UUID id, Instant now);
}
