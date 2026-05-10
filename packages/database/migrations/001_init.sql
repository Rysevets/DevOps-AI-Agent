CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  display_name text,
  role text NOT NULL DEFAULT 'operator',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES users(id),
  name text NOT NULL,
  repo_url text,
  default_branch text,
  stack text,
  deployment_profile jsonb NOT NULL DEFAULT '{}',
  memory_summary text,
  workspace_path text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id),
  project_id uuid REFERENCES projects(id),
  title text NOT NULL DEFAULT 'DevOps session',
  status text NOT NULL DEFAULT 'active',
  summary text,
  task_state jsonb NOT NULL DEFAULT '{}',
  model_provider text,
  model_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid REFERENCES sessions(id) ON DELETE CASCADE,
  role text NOT NULL,
  content text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS servers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid REFERENCES projects(id),
  user_id uuid REFERENCES users(id),
  name text NOT NULL,
  host text NOT NULL,
  port int NOT NULL DEFAULT 22,
  username text,
  auth_type text,
  encrypted_credentials_ref text,
  auth_ref text,
  tags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS command_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid REFERENCES sessions(id),
  user_id uuid REFERENCES users(id),
  server_id uuid REFERENCES servers(id),
  tool_name text NOT NULL,
  command text NOT NULL,
  risk_level text NOT NULL,
  classification text,
  status text NOT NULL,
  exit_code int,
  stdout text,
  stderr text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  trace_id text UNIQUE
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid REFERENCES sessions(id),
  command_run_id uuid REFERENCES command_runs(id),
  user_id uuid REFERENCES users(id),
  action_type text,
  command text,
  risk_level text NOT NULL,
  reason text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes'
);

CREATE TABLE IF NOT EXISTS policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id),
  project_id uuid REFERENCES projects(id),
  name text NOT NULL,
  content jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid REFERENCES sessions(id),
  command_run_id uuid REFERENCES command_runs(id),
  kind text NOT NULL,
  storage_url text NOT NULL,
  sha256 text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id),
  session_id uuid REFERENCES sessions(id),
  event_type text NOT NULL,
  severity text NOT NULL DEFAULT 'info',
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id),
  project_id uuid REFERENCES projects(id),
  session_id uuid REFERENCES sessions(id),
  scope text NOT NULL,
  kind text NOT NULL,
  content text NOT NULL,
  embedding vector(1536),
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS memory_items_embedding_idx ON memory_items USING ivfflat (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS messages_session_created_idx ON messages(session_id, created_at);
CREATE INDEX IF NOT EXISTS audit_logs_session_created_idx ON audit_logs(session_id, created_at);

INSERT INTO users(id, email, display_name, role)
VALUES ('00000000-0000-0000-0000-000000000001', 'operator@example.local', 'Local Operator', 'operator')
ON CONFLICT (id) DO NOTHING;

INSERT INTO sessions(id, user_id, title, status)
VALUES ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', 'Local MVP session', 'active')
ON CONFLICT (id) DO NOTHING;
