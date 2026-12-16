ALTER TABLE `admin_audit_log` ADD `detail` text;--> statement-breakpoint
ALTER TABLE `user` ADD `banned` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `user` ADD `banned_at` integer;--> statement-breakpoint
ALTER TABLE `user` ADD `ban_reason` text;
--> statement-breakpoint
-- Enforce bans even when login or generation races with a moderator action.
CREATE TRIGGER `session_reject_banned_user`
BEFORE INSERT ON `session`
WHEN EXISTS (SELECT 1 FROM `user` WHERE id=NEW.user_id AND banned=1)
BEGIN
  SELECT RAISE(ABORT, 'user_banned');
END;
--> statement-breakpoint
CREATE TRIGGER `generation_reject_banned_user`
BEFORE INSERT ON `generation`
WHEN EXISTS (SELECT 1 FROM `user` WHERE id=NEW.user_id AND banned=1)
BEGIN
  SELECT RAISE(ABORT, 'user_banned');
END;
