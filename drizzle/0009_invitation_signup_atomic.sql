ALTER TABLE `user` ADD `signup_invitation_id` text REFERENCES invitation_code(id);--> statement-breakpoint
CREATE UNIQUE INDEX `user_signup_invitation_unique` ON `user` (`signup_invitation_id`);
--> statement-breakpoint
-- User creation and invitation consumption commit or roll back together.
CREATE TRIGGER `user_consume_signup_invitation`
AFTER INSERT ON `user`
WHEN NEW.signup_invitation_id IS NOT NULL
BEGIN
  UPDATE invitation_code
     SET state='used', used_by=NEW.id, used_at=NEW.created_at,
         reservation_id=NULL, reserved_until=NULL
   WHERE id=NEW.signup_invitation_id AND state='reserved'
     AND reserved_until >= CAST(strftime('%s', 'now') AS INTEGER) * 1000;
  SELECT RAISE(ABORT, 'invitation_not_reserved') WHERE changes() <> 1;
END;
