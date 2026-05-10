ALTER TABLE sessions ADD COLUMN IF NOT EXISTS summary text;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS task_state jsonb NOT NULL DEFAULT '{}';

ALTER TABLE projects ADD COLUMN IF NOT EXISTS default_branch text;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS stack text;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS deployment_profile jsonb NOT NULL DEFAULT '{}';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS memory_summary text;

ALTER TABLE command_runs ADD COLUMN IF NOT EXISTS classification text;
ALTER TABLE command_runs ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES users(id);
ALTER TABLE command_runs ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE command_runs ADD COLUMN IF NOT EXISTS trace_id text UNIQUE;

CREATE INDEX IF NOT EXISTS sessions_user_updated_idx ON sessions(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS memory_items_session_created_idx ON memory_items(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS command_runs_session_started_idx ON command_runs(session_id, started_at DESC);
