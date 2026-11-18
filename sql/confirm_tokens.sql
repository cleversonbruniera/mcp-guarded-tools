-- Single-use claim table for confirm tokens (PostgreSQL).
CREATE TABLE IF NOT EXISTS mcp_confirm_tokens (
  jti         TEXT PRIMARY KEY,                 -- global uniqueness IS the single-use guarantee
  tenant_id   TEXT NOT NULL DEFAULT NULLIF(current_setting('app.current_tenant_id', TRUE), ''),
  tool        TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_confirm_tokens_consumed_at_idx ON mcp_confirm_tokens (consumed_at);

-- The claim, one atomic statement. Zero rows returned => already used => reject.
--   INSERT INTO mcp_confirm_tokens (jti, tool, target_id) VALUES ($1, $2, $3)
--   ON CONFLICT (jti) DO NOTHING RETURNING jti;
-- Rows older than the token TTL are dead weight (the token is already expired): prune on consume.
--   DELETE FROM mcp_confirm_tokens WHERE consumed_at < now() - interval '120 seconds';
-- Add RLS the same way as every tenant table (see multi-tenant-rls-pattern).
