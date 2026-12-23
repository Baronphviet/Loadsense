-- V15: Loadsense V2 QA Requirements, Application State Graphs, Immutable Plan Snapshots & Traceability

CREATE TABLE IF NOT EXISTS project_requirements (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
  req_code VARCHAR(40) NOT NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT,
  source_citation VARCHAR(160),
  origin_type VARCHAR(24) NOT NULL DEFAULT 'SPECIFIED',
  roles_json TEXT,
  business_rules_json TEXT,
  acceptance_criteria_json TEXT,
  endpoints_json TEXT,
  priority VARCHAR(16) NOT NULL DEFAULT 'MEDIUM',
  confirmation_status VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
  open_questions_json TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_project_req_code UNIQUE (project_id, req_code)
);
CREATE INDEX IF NOT EXISTS idx_project_requirements_project ON project_requirements(project_id, origin_type);

CREATE TABLE IF NOT EXISTS project_state_graphs (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
  exploration_mode VARCHAR(40) NOT NULL DEFAULT 'DETERMINISTIC_MULTI_ROLE',
  base_url VARCHAR(2048) NOT NULL DEFAULT '',
  roles_explored_json TEXT,
  failed_roles_json TEXT,
  states_json TEXT,
  transitions_json TEXT,
  unreachable_json TEXT,
  discovered_features_json TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_project_state_graphs_project ON project_state_graphs(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS test_plan_versions (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  app_version_tag VARCHAR(120),
  plan_source VARCHAR(40) NOT NULL DEFAULT 'USER_APPROVED',
  test_plan_json TEXT,
  requirements_snapshot_json TEXT,
  cases_snapshot_json TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_project_plan_version UNIQUE (project_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_test_plan_versions_project ON test_plan_versions(project_id, version_number DESC);

ALTER TABLE test_suites
  ADD COLUMN IF NOT EXISTS plan_version_id UUID,
  ADD COLUMN IF NOT EXISTS requirements_snapshot_json TEXT,
  ADD COLUMN IF NOT EXISTS verdict_counts_json TEXT,
  ADD COLUMN IF NOT EXISTS trace_bundle_path VARCHAR(512);

ALTER TABLE project_bug_tickets
  ADD COLUMN IF NOT EXISTS requirement_code VARCHAR(40),
  ADD COLUMN IF NOT EXISTS origin_type VARCHAR(24),
  ADD COLUMN IF NOT EXISTS trace_path VARCHAR(512),
  ADD COLUMN IF NOT EXISTS repro_playwright_code TEXT;
