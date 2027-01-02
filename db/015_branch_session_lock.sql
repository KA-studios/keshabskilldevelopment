-- Bind portal sessions to one branch when the account has a branch membership.
ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_auth_sessions_branch_id
  ON auth_sessions (branch_id)
  WHERE branch_id IS NOT NULL;
