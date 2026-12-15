ALTER TABLE test_projects
    ADD COLUMN IF NOT EXISTS project_type VARCHAR(16) NOT NULL DEFAULT 'UI',
    ADD COLUMN IF NOT EXISTS environment_type VARCHAR(24) NOT NULL DEFAULT 'STAGING',
    ADD COLUMN IF NOT EXISTS committed_cases_json TEXT,
    ADD COLUMN IF NOT EXISTS active_session_id VARCHAR(64) NOT NULL DEFAULT 'session-1';

ALTER TABLE project_agent_messages
    ADD COLUMN IF NOT EXISTS session_id VARCHAR(64) NOT NULL DEFAULT 'session-1';

CREATE INDEX IF NOT EXISTS idx_project_agent_messages_session
    ON project_agent_messages(project_id, session_id, created_at ASC);

-- Promote legacy proposed plans into committed_cases_json for READY projects and populate from latest executed suites when missing
UPDATE test_projects
SET committed_cases_json = proposed_plan_json,
    proposed_plan_json = '[]'
WHERE (committed_cases_json IS NULL OR committed_cases_json = '' OR committed_cases_json = '[]')
  AND onboarding_status = 'READY'
  AND proposed_plan_json IS NOT NULL
  AND length(trim(proposed_plan_json)) > 4;

UPDATE test_projects p
SET committed_cases_json = sub.cases_json
FROM (
    SELECT DISTINCT ON (project_id) project_id, cases_json
    FROM test_suites
    WHERE project_id IS NOT NULL AND cases_json IS NOT NULL AND length(trim(cases_json)) > 4
    ORDER BY project_id, updated_at DESC
) sub
WHERE p.id = sub.project_id
  AND (p.committed_cases_json IS NULL OR p.committed_cases_json = '' OR p.committed_cases_json = '[]');

-- Guarantee migrated projects without conversation history start with a helpful welcome message
INSERT INTO project_agent_messages (id, project_id, role, content, action_type, card_type, card_payload_json, session_id, created_at)
SELECT
    gen_random_uuid(),
    p.id,
    'assistant',
    'Chào mừng bạn quay lại Project **' || p.name || '** (`' || p.base_url || '`). Bạn có thể kiểm tra danh sách **Test Cases**, xem kết quả ở **Test Runs** / **Insights**, hoặc gõ `/plan` để AI Agent đề xuất thêm kịch bản mới.',
    'PROPOSE_SETUP',
    NULL,
    NULL,
    COALESCE(NULLIF(p.active_session_id, ''), 'session-1'),
    now()
FROM test_projects p
WHERE NOT EXISTS (
    SELECT 1 FROM project_agent_messages m WHERE m.project_id = p.id
);
