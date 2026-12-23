-- V14: Project Environments, Context Sources, Explorations, Bug Tickets & 3-State Verdict (BLOCKED)

CREATE TABLE project_environments (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL DEFAULT 'default',
  base_url VARCHAR(2048) NOT NULL DEFAULT '',
  environment_type VARCHAR(24) NOT NULL DEFAULT 'STAGING',
  auth_accounts_enc TEXT,
  variables_enc TEXT,
  last_blocked_signin_count INTEGER NOT NULL DEFAULT 0,
  is_default BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_project_environments_project ON project_environments(project_id);

CREATE TABLE project_context_sources (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
  environment_id UUID REFERENCES project_environments(id) ON DELETE SET NULL,
  source_type VARCHAR(32) NOT NULL,
  title VARCHAR(200) NOT NULL,
  repo_url VARCHAR(1024),
  repo_branch VARCHAR(120),
  secret_token_enc TEXT,
  content_text TEXT,
  metadata_json TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_project_context_sources_project ON project_context_sources(project_id);

CREATE TABLE project_explorations (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
  session_id VARCHAR(64) NOT NULL,
  environment_id UUID REFERENCES project_environments(id) ON DELETE SET NULL,
  target_url VARCHAR(2048) NOT NULL,
  landing_image_path VARCHAR(512),
  walkthrough_steps_json TEXT,
  ai_doc_markdown TEXT,
  structured_notes_json TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_project_explorations_project ON project_explorations(project_id, created_at DESC);

CREATE TABLE project_bug_tickets (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
  ticket_code VARCHAR(24) NOT NULL,
  suite_id UUID REFERENCES test_suites(id) ON DELETE SET NULL,
  case_id VARCHAR(80) NOT NULL,
  case_name VARCHAR(200),
  title VARCHAR(240) NOT NULL,
  severity VARCHAR(16) NOT NULL DEFAULT 'HIGH',
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  environment_name VARCHAR(80),
  target_url VARCHAR(2048),
  root_cause TEXT,
  proposed_fix TEXT,
  fix_prompt TEXT,
  steps_to_reproduce_json TEXT,
  expected_result TEXT,
  actual_result TEXT,
  evidence_frames_json TEXT,
  fingerprint VARCHAR(64),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_project_bug_tickets_project ON project_bug_tickets(project_id, created_at DESC);

ALTER TABLE test_suites ADD COLUMN blocked_cases INTEGER NOT NULL DEFAULT 0;
ALTER TABLE test_suites ADD COLUMN environment_id UUID;

-- Backfill default environment for existing projects
INSERT INTO project_environments (id, project_id, name, base_url, environment_type, auth_accounts_enc, is_default)
SELECT gen_random_uuid(), id, 'default', COALESCE(base_url, ''), COALESCE(environment_type, 'STAGING'), auth_profiles_enc, TRUE
FROM test_projects;

-- Backfill existing GitHub repos & PRD docs into project_context_sources
INSERT INTO project_context_sources (id, project_id, source_type, title, repo_url, repo_branch, secret_token_enc, metadata_json)
SELECT gen_random_uuid(), id, 'GITHUB_REPO',
       COALESCE(NULLIF(github_repo_url, ''), 'GitHub Repository'),
       github_repo_url, github_branch, github_token_enc, code_summary_json
FROM test_projects
WHERE github_repo_url IS NOT NULL AND github_repo_url <> '';

INSERT INTO project_context_sources (id, project_id, source_type, title, content_text)
SELECT gen_random_uuid(), id, 'PRD_DOC', 'Tài liệu PRD / Spec', docs_context
FROM test_projects
WHERE docs_context IS NOT NULL AND docs_context <> '';
