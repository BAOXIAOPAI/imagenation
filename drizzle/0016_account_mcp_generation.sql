ALTER TABLE user ADD COLUMN mcp_access_expires_at INTEGER;
--> statement-breakpoint
ALTER TABLE shop_settings ADD COLUMN mcp_enabled INTEGER NOT NULL DEFAULT 0 CHECK(mcp_enabled IN (0,1));
--> statement-breakpoint
ALTER TABLE shop_settings ADD COLUMN mcp_require_pass INTEGER NOT NULL DEFAULT 1 CHECK(mcp_require_pass IN (0,1));
--> statement-breakpoint
ALTER TABLE shop_settings ADD COLUMN mcp_daily_limit INTEGER NOT NULL DEFAULT 100 CHECK(mcp_daily_limit >= 0);
--> statement-breakpoint
CREATE TABLE mcp_api_key (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
--> statement-breakpoint
CREATE INDEX mcp_api_key_user_idx ON mcp_api_key(user_id,created_at);
--> statement-breakpoint
CREATE VIEW mcp_authorized_key AS
  SELECT k.id,k.user_id FROM mcp_api_key k JOIN user u ON u.id=k.user_id CROSS JOIN shop_settings s
  WHERE k.revoked_at IS NULL AND u.banned=0 AND s.id=1 AND s.mcp_enabled=1
    AND (s.mcp_require_pass=0 OR u.mcp_access_expires_at>unixepoch('subsec')*1000);
--> statement-breakpoint
CREATE TABLE mcp_daily_quota (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  day_key TEXT NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count >= 0),
  PRIMARY KEY(user_id,day_key)
);
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN source TEXT NOT NULL DEFAULT 'web' CHECK(source IN ('web','mcp'));
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN result_expires_at INTEGER;
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN result_consumed_at INTEGER;
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN mcp_client_key_id TEXT;
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN mcp_batch_id TEXT;
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN mcp_batch_index INTEGER CHECK(mcp_batch_index BETWEEN 0 AND 4);
--> statement-breakpoint
DROP INDEX generation_one_pending_per_user;
--> statement-breakpoint
CREATE INDEX generation_pending_user_idx ON generation(user_id) WHERE status='pending';
--> statement-breakpoint
CREATE UNIQUE INDEX generation_one_active_per_user ON generation(user_id)
  WHERE status='pending' AND mcp_phase IS NOT 'queued';
--> statement-breakpoint
CREATE UNIQUE INDEX generation_batch_index_unique ON generation(mcp_batch_id,mcp_batch_index);
--> statement-breakpoint
-- One pending submission (one web job or the members of a single MCP batch).
CREATE TRIGGER generation_one_pending_submission BEFORE INSERT ON generation
WHEN NEW.status='pending' AND EXISTS (
  SELECT 1 FROM generation g WHERE g.status='pending' AND g.user_id=NEW.user_id
    AND (NEW.source='web' OR g.source='web' OR g.mcp_batch_id IS NOT NEW.mcp_batch_id)
)
BEGIN
  SELECT RAISE(ABORT,'generation_one_pending_per_user');
END;
--> statement-breakpoint
CREATE TRIGGER generation_mcp_admission BEFORE INSERT ON generation
WHEN NEW.source='mcp' AND NEW.status='pending'
BEGIN
  SELECT RAISE(ABORT,'mcp_invalid_batch') WHERE NEW.mcp_batch_id IS NULL OR NEW.mcp_batch_index IS NULL OR NEW.mcp_phase IS NOT 'queued';
  SELECT RAISE(ABORT,'mcp_access_denied') WHERE NOT EXISTS (
    SELECT 1 FROM mcp_authorized_key WHERE user_id=NEW.user_id AND id=NEW.mcp_client_key_id
  );
  SELECT RAISE(ABORT,'generation_disabled') WHERE NOT EXISTS (SELECT 1 FROM shop_settings WHERE id=1 AND generation_enabled=1);
  SELECT RAISE(ABORT,'mcp_model_unavailable') WHERE COALESCE((SELECT enabled FROM model_settings WHERE id=NEW.model),1)<>1
    OR COALESCE((SELECT cost FROM model_settings WHERE id=NEW.model),2)<>NEW.credit_cost;
  INSERT INTO mcp_daily_quota(user_id,day_key,used_count)
    VALUES(NEW.user_id,date(NEW.created_at/1000,'unixepoch','+8 hours'),1)
    ON CONFLICT(user_id,day_key) DO UPDATE SET used_count=used_count+1;
  SELECT RAISE(ABORT,'mcp_daily_limit') WHERE (SELECT used_count FROM mcp_daily_quota
    WHERE user_id=NEW.user_id AND day_key=date(NEW.created_at/1000,'unixepoch','+8 hours'))>(SELECT mcp_daily_limit FROM shop_settings WHERE id=1);
END;
--> statement-breakpoint
-- Keep the original web refund contract. MCP technical failures always refund,
-- including a ban/cancel. Moderation never refunds, and retries are harmless.
DROP TRIGGER generation_refund_once;
--> statement-breakpoint
CREATE TRIGGER generation_refund_once AFTER UPDATE OF status ON generation
WHEN OLD.status='pending' AND NEW.status='failed' AND (
  (OLD.source='web' AND NEW.refunded_at IS NOT NULL) OR
  (OLD.source='mcp' AND NEW.error_code IS NOT 'moderation')
)
BEGIN
  UPDATE generation SET refunded_at=COALESCE(NEW.completed_at,CAST(unixepoch('subsec')*1000 AS INTEGER))
    WHERE id=NEW.id AND refunded_at IS NULL;
  INSERT INTO credit_entry(id,user_id,delta,reason,ref_type,ref_id,note,created_at,updated_at)
    SELECT lower(hex(randomblob(16))),g.user_id,g.credit_cost,'refund','generation',g.id,g.error_message,g.refunded_at,g.refunded_at
    FROM generation g WHERE g.id=NEW.id;
  UPDATE credit_account SET balance=balance+OLD.credit_cost,updated_at=(SELECT refunded_at FROM generation WHERE id=NEW.id) WHERE user_id=OLD.user_id;
  UPDATE mcp_daily_quota SET used_count=used_count-1
    WHERE OLD.source='mcp' AND user_id=OLD.user_id AND day_key=date(OLD.created_at/1000,'unixepoch','+8 hours');
END;
--> statement-breakpoint
CREATE TRIGGER generation_mcp_moderation_no_refund BEFORE UPDATE OF status ON generation
WHEN OLD.source='mcp' AND NEW.status='failed' AND NEW.error_code='moderation' AND NEW.refunded_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT,'mcp_moderation_not_refundable');
END;
