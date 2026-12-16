-- Rebuild the package/card tables so existing packages and unused codes remain valid.
CREATE TABLE credit_package_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  display_price TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK(credits BETWEEN 0 AND 100000),
  mcp_pass_hours INTEGER NOT NULL DEFAULT 0 CHECK(typeof(mcp_pass_hours)='integer' AND mcp_pass_hours BETWEEN 0 AND 8760),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  created_at INTEGER NOT NULL,
  purchase_url TEXT NOT NULL DEFAULT '',
  CHECK(credits > 0 OR mcp_pass_hours > 0)
);
--> statement-breakpoint
INSERT INTO credit_package_new(id,name,display_price,credits,mcp_pass_hours,enabled,created_at,purchase_url)
SELECT id,name,display_price,credits,0,enabled,created_at,purchase_url FROM credit_package;
--> statement-breakpoint
CREATE TABLE redeem_batch_new (
  id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL REFERENCES credit_package_new(id),
  package_name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO redeem_batch_new(id,package_id,package_name,created_at)
SELECT id,package_id,package_name,created_at FROM redeem_batch;
--> statement-breakpoint
CREATE TABLE redeem_code_new (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES redeem_batch_new(id),
  digest TEXT NOT NULL UNIQUE,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  hint TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK(credits >= 0),
  mcp_pass_hours INTEGER NOT NULL DEFAULT 0 CHECK(typeof(mcp_pass_hours)='integer' AND mcp_pass_hours BETWEEN 0 AND 8760),
  state TEXT NOT NULL DEFAULT 'unused' CHECK(state IN ('unused','redeemed','void')),
  redeemed_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  redeemed_at INTEGER,
  CHECK(credits > 0 OR mcp_pass_hours > 0)
);
--> statement-breakpoint
INSERT INTO redeem_code_new(id,batch_id,digest,ciphertext,iv,hint,credits,mcp_pass_hours,state,redeemed_by,redeemed_at)
SELECT id,batch_id,digest,ciphertext,iv,hint,credits,0,state,redeemed_by,redeemed_at FROM redeem_code;
--> statement-breakpoint
DROP TABLE redeem_code;
--> statement-breakpoint
DROP TABLE redeem_batch;
--> statement-breakpoint
DROP TABLE credit_package;
--> statement-breakpoint
ALTER TABLE credit_package_new RENAME TO credit_package;
--> statement-breakpoint
ALTER TABLE redeem_batch_new RENAME TO redeem_batch;
--> statement-breakpoint
ALTER TABLE redeem_code_new RENAME TO redeem_code;
--> statement-breakpoint
CREATE INDEX redeem_code_batch_idx ON redeem_code(batch_id);
--> statement-breakpoint
CREATE INDEX redeem_code_redeemed_idx ON redeem_code(redeemed_at);
--> statement-breakpoint
-- Terminal states cannot be reset to issue the same pass-only benefit twice.
CREATE TRIGGER redeem_state_guard BEFORE UPDATE OF state ON redeem_code
BEGIN
  SELECT RAISE(ABORT,'redeem_terminal_state')
    WHERE OLD.state<>'unused' AND NEW.state<>OLD.state;
  SELECT RAISE(ABORT,'redeem_invalid_claim')
    WHERE OLD.state='unused' AND NEW.state='redeemed'
      AND (NEW.redeemed_by IS NULL OR NEW.redeemed_at IS NULL);
END;
--> statement-breakpoint
CREATE TRIGGER redeem_credit_once
AFTER UPDATE OF state ON redeem_code
WHEN OLD.state='unused' AND NEW.state='redeemed'
BEGIN
  INSERT INTO credit_account(user_id,balance,created_at,updated_at)
    SELECT NEW.redeemed_by,0,NEW.redeemed_at,NEW.redeemed_at
    WHERE NEW.credits > 0 AND NEW.redeemed_by IS NOT NULL
    ON CONFLICT(user_id) DO NOTHING;
  INSERT INTO credit_entry(id,user_id,delta,reason,ref_type,ref_id,note,created_at,updated_at)
    SELECT lower(hex(randomblob(16))),NEW.redeemed_by,NEW.credits,'purchase','redeem',NEW.id,
      (SELECT package_name FROM redeem_batch WHERE id=NEW.batch_id),NEW.redeemed_at,NEW.redeemed_at
    WHERE NEW.credits > 0 AND NEW.redeemed_by IS NOT NULL;
  UPDATE credit_account SET balance=balance+NEW.credits,updated_at=NEW.redeemed_at
    WHERE user_id=NEW.redeemed_by AND NEW.credits > 0;
  UPDATE user SET mcp_access_expires_at=MAX(COALESCE(mcp_access_expires_at,0),NEW.redeemed_at)+NEW.mcp_pass_hours*3600000,
    updated_at=NEW.redeemed_at
    WHERE id=NEW.redeemed_by AND NEW.mcp_pass_hours > 0;
END;
--> statement-breakpoint
DROP TRIGGER generation_mcp_admission;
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
  SELECT RAISE(ABORT,'mcp_daily_limit') WHERE NOT EXISTS (
    SELECT 1 FROM user u WHERE u.id=NEW.user_id AND u.mcp_access_expires_at>NEW.created_at
  ) AND (SELECT used_count FROM mcp_daily_quota
    WHERE user_id=NEW.user_id AND day_key=date(NEW.created_at/1000,'unixepoch','+8 hours'))>
    (SELECT mcp_daily_limit FROM shop_settings WHERE id=1);
END;
--> statement-breakpoint
UPDATE shop_settings SET mcp_enabled=1,mcp_require_pass=0,mcp_daily_limit=50 WHERE id=1;
