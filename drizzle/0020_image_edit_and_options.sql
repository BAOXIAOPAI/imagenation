ALTER TABLE generation ADD COLUMN mode TEXT NOT NULL DEFAULT 't2i' CHECK(mode IN ('t2i','edit'));
ALTER TABLE generation ADD COLUMN variant TEXT;
ALTER TABLE generation ADD COLUMN seed INTEGER;
ALTER TABLE generation ADD COLUMN reference_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE generation ADD COLUMN reference_channel TEXT;
CREATE TABLE mcp_reference_upload (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  upstream_ref TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX mcp_reference_expiry ON mcp_reference_upload(expires_at);
