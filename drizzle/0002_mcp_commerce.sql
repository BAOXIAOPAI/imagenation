ALTER TABLE generation ADD COLUMN mcp_phase TEXT;
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN mcp_key TEXT;
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN mcp_task TEXT;
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN mcp_due INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE generation ADD COLUMN mcp_attempts INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE INDEX generation_mcp_due_idx ON generation(status, mcp_phase, mcp_due);
--> statement-breakpoint
CREATE INDEX generation_mcp_key_idx ON generation(mcp_key, status);
--> statement-breakpoint
CREATE TABLE shop_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  shop_url TEXT NOT NULL DEFAULT '',
  signup_credits INTEGER NOT NULL DEFAULT 0 CHECK(signup_credits BETWEEN 0 AND 10000),
  generation_enabled INTEGER NOT NULL DEFAULT 1 CHECK(generation_enabled IN (0,1))
);
--> statement-breakpoint
INSERT INTO shop_settings(id) VALUES (1);
--> statement-breakpoint
CREATE TABLE model_settings (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK(cost BETWEEN 1 AND 10000),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
--> statement-breakpoint
CREATE TABLE credit_package (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  display_price TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK(credits BETWEEN 1 AND 100000),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE redeem_batch (
  id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL REFERENCES credit_package(id),
  package_name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE redeem_code (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES redeem_batch(id),
  digest TEXT NOT NULL UNIQUE,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  hint TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK(credits>0),
  state TEXT NOT NULL DEFAULT 'unused' CHECK(state IN ('unused','redeemed','void')),
  redeemed_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  redeemed_at INTEGER
);
--> statement-breakpoint
CREATE INDEX redeem_code_batch_idx ON redeem_code(batch_id);
--> statement-breakpoint
CREATE TRIGGER redeem_credit_once
AFTER UPDATE OF state ON redeem_code
WHEN OLD.state='unused' AND NEW.state='redeemed'
BEGIN
  INSERT INTO credit_account(user_id,balance,created_at,updated_at)
    VALUES(NEW.redeemed_by,0,NEW.redeemed_at,NEW.redeemed_at)
    ON CONFLICT(user_id) DO NOTHING;
  INSERT INTO credit_entry(id,user_id,delta,reason,ref_type,ref_id,note,created_at,updated_at)
    VALUES(lower(hex(randomblob(16))),NEW.redeemed_by,NEW.credits,'purchase','redeem',NEW.id,
           (SELECT package_name FROM redeem_batch WHERE id=NEW.batch_id),NEW.redeemed_at,NEW.redeemed_at);
  UPDATE credit_account SET balance=balance+NEW.credits,updated_at=NEW.redeemed_at WHERE user_id=NEW.redeemed_by;
END;
--> statement-breakpoint
CREATE TRIGGER generation_refund_once
AFTER UPDATE OF status ON generation
WHEN OLD.status='pending' AND NEW.status='failed' AND NEW.refunded_at IS NOT NULL
BEGIN
  INSERT INTO credit_entry(id,user_id,delta,reason,ref_type,ref_id,note,created_at,updated_at)
    VALUES(lower(hex(randomblob(16))),NEW.user_id,NEW.credit_cost,'refund','generation',NEW.id,NEW.error_message,NEW.refunded_at,NEW.refunded_at);
  UPDATE credit_account SET balance=balance+NEW.credit_cost,updated_at=NEW.refunded_at WHERE user_id=NEW.user_id;
END;
