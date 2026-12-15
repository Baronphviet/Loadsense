CREATE TABLE IF NOT EXISTS test_projects (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(160) NOT NULL,
    description TEXT,
    base_url VARCHAR(2048) NOT NULL,
    github_repo_url VARCHAR(1024),
    github_branch VARCHAR(120),
    github_token_enc TEXT,
    code_summary_json TEXT,
    docs_context TEXT,
    auth_profiles_enc TEXT,
    exploration_notes_json TEXT,
    normalized_spec_json TEXT,
    clarification_qa_json TEXT,
    proposed_plan_json TEXT,
    onboarding_status VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_test_projects_user ON test_projects(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS project_agent_messages (
    id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
    role VARCHAR(16) NOT NULL,
    content TEXT NOT NULL,
    action_type VARCHAR(48),
    card_type VARCHAR(48),
    card_payload_json TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_project_agent_messages_proj ON project_agent_messages(project_id, created_at ASC);

ALTER TABLE test_suites
    ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES test_projects(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS ai_report_json TEXT;

CREATE INDEX IF NOT EXISTS idx_test_suites_project ON test_suites(project_id, updated_at DESC);

-- Backfill existing standalone test_suites into domain-grouped TestProjects
DO $$
DECLARE
    rec RECORD;
    new_proj_id UUID;
BEGIN
    FOR rec IN
        SELECT DISTINCT user_id, name, MIN(target_url) AS base_url
        FROM test_suites
        WHERE project_id IS NULL
        GROUP BY user_id, name
    LOOP
        SELECT id INTO new_proj_id
        FROM test_projects
        WHERE user_id = rec.user_id AND name = rec.name
        LIMIT 1;

        IF new_proj_id IS NULL THEN
            new_proj_id := gen_random_uuid();
            INSERT INTO test_projects (id, user_id, name, base_url, onboarding_status)
            VALUES (new_proj_id, rec.user_id, rec.name, rec.base_url, 'READY');
        END IF;

        UPDATE test_suites
        SET project_id = new_proj_id
        WHERE user_id = rec.user_id AND name = rec.name AND project_id IS NULL;
    END LOOP;
END $$;
