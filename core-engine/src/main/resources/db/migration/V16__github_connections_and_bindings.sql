CREATE TABLE IF NOT EXISTS github_connections (
    id UUID PRIMARY KEY,
    owner_id UUID NOT NULL,
    provider VARCHAR(32) NOT NULL DEFAULT 'OAUTH',
    github_login VARCHAR(160) NOT NULL,
    github_avatar_url VARCHAR(512),
    installation_id BIGINT,
    access_token_enc TEXT,
    refresh_token_enc TEXT,
    token_expires_at TIMESTAMPTZ,
    scopes VARCHAR(512),
    status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_github_connections_owner ON github_connections(owner_id);

CREATE TABLE IF NOT EXISTS github_project_bindings (
    id UUID PRIMARY KEY,
    project_id UUID NOT NULL UNIQUE REFERENCES test_projects(id) ON DELETE CASCADE,
    connection_id UUID REFERENCES github_connections(id) ON DELETE SET NULL,
    repo_full_name VARCHAR(255) NOT NULL,
    default_branch VARCHAR(120) NOT NULL DEFAULT 'main',
    last_commit_sha VARCHAR(64),
    sync_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    sync_error TEXT,
    last_synced_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
