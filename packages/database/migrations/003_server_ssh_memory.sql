ALTER TABLE servers ADD COLUMN IF NOT EXISTS ssh_target text;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS ssh_command text;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS last_session_id uuid REFERENCES sessions(id);

CREATE UNIQUE INDEX IF NOT EXISTS servers_user_ssh_target_idx ON servers(user_id, ssh_target) WHERE ssh_target IS NOT NULL;
CREATE INDEX IF NOT EXISTS servers_user_last_seen_idx ON servers(user_id, last_seen_at DESC);
