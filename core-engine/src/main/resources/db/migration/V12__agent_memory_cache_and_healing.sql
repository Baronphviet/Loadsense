CREATE TABLE IF NOT EXISTS project_knowledge_items (
    id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
    kind VARCHAR(32) NOT NULL,
    scope_path VARCHAR(512) NOT NULL DEFAULT '/',
    title VARCHAR(200) NOT NULL,
    content_json TEXT NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'CANDIDATE',
    trust_score DOUBLE PRECISION NOT NULL DEFAULT 0.6,
    verified_count INTEGER NOT NULL DEFAULT 1,
    contradiction_count INTEGER NOT NULL DEFAULT 0,
    source_run_id UUID,
    last_verified_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_project_knowledge_project_status
    ON project_knowledge_items(project_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS action_locator_cache (
    id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
    route_key VARCHAR(512) NOT NULL,
    role_name VARCHAR(64) NOT NULL DEFAULT 'guest',
    intent_hash VARCHAR(64) NOT NULL,
    intent_text VARCHAR(512),
    descriptor_json TEXT NOT NULL,
    hit_count INTEGER NOT NULL DEFAULT 0,
    miss_count INTEGER NOT NULL DEFAULT 0,
    last_verified_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    CONSTRAINT uq_action_locator_cache UNIQUE (project_id, route_key, role_name, intent_hash)
);

CREATE INDEX IF NOT EXISTS idx_action_locator_cache_project
    ON action_locator_cache(project_id);

CREATE TABLE IF NOT EXISTS heal_proposals (
    id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
    suite_id UUID REFERENCES test_suites(id) ON DELETE CASCADE,
    case_id VARCHAR(64) NOT NULL,
    step_number INTEGER NOT NULL,
    old_step_json TEXT NOT NULL,
    proposed_step_json TEXT NOT NULL,
    reason TEXT,
    confidence DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    resolved_at TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_heal_proposals_project_status
    ON heal_proposals(project_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_heal_proposals_suite
    ON heal_proposals(suite_id);

ALTER TABLE test_suites
    ADD COLUMN IF NOT EXISTS is_gate_run BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS telemetry_json TEXT,
    ADD COLUMN IF NOT EXISTS regression_diff_json TEXT;
