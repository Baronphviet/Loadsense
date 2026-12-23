CREATE TABLE project_browser_contexts (
    id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
    url VARCHAR(2048) NOT NULL,
    title VARCHAR(300) NOT NULL,
    observed_text TEXT NOT NULL,
    http_status INTEGER NOT NULL,
    screenshot_path VARCHAR(512) NOT NULL,
    captured_at TIMESTAMP WITH TIME ZONE NOT NULL,
    UNIQUE (project_id, id)
);

CREATE TABLE project_browser_case_revisions (
    id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
    case_id UUID NOT NULL,
    context_id UUID NOT NULL,
    name VARCHAR(150) NOT NULL,
    expected_text VARCHAR(300) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    approved_at TIMESTAMP WITH TIME ZONE,
    UNIQUE (project_id, id),
    FOREIGN KEY (project_id, context_id) REFERENCES project_browser_contexts(project_id, id) ON DELETE CASCADE
);

CREATE TABLE project_browser_runs (
    id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES test_projects(id) ON DELETE CASCADE,
    revision_id UUID NOT NULL,
    request_id UUID NOT NULL,
    status VARCHAR(20) NOT NULL,
    http_status INTEGER NOT NULL,
    observed_text TEXT NOT NULL,
    screenshot_path VARCHAR(512) NOT NULL,
    detail VARCHAR(300) NOT NULL,
    duration_ms BIGINT NOT NULL,
    started_at TIMESTAMP WITH TIME ZONE NOT NULL,
    finished_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT uq_project_browser_run_request UNIQUE (project_id, request_id),
    FOREIGN KEY (project_id, revision_id) REFERENCES project_browser_case_revisions(project_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_browser_contexts_project_time ON project_browser_contexts(project_id, captured_at DESC, id);
CREATE INDEX idx_browser_revisions_project_time ON project_browser_case_revisions(project_id, created_at DESC, id);
CREATE INDEX idx_browser_runs_project_time ON project_browser_runs(project_id, started_at DESC, id);
