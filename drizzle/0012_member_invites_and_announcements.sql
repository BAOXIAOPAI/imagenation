CREATE TABLE `site_announcement` (
	`id` integer PRIMARY KEY NOT NULL,
	`draft_title` text NOT NULL,
	`draft_body` text NOT NULL,
	`published_title` text,
	`published_body` text,
	`revision` text
);
--> statement-breakpoint
ALTER TABLE `invitation_batch` ADD `member_day` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `invitation_batch_member_day_unique` ON `invitation_batch` (`created_by`,`member_day`);--> statement-breakpoint
ALTER TABLE `user` ADD `sponsor_confirmed` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `invitation_code_used_at_idx` ON `invitation_code` (`used_at`);
--> statement-breakpoint
DROP TRIGGER `user_consume_signup_invitation`;
--> statement-breakpoint
-- Both the daily quota and the reservation are checked when the account is written.
CREATE TRIGGER `user_consume_signup_invitation`
AFTER INSERT ON `user`
WHEN NEW.signup_invitation_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invitation_daily_limit')
  WHERE (
    SELECT COUNT(*) FROM invitation_code
    WHERE used_at >= ((unixepoch('now') + 28800) / 86400) * 86400000 - 28800000
      AND used_at < (((unixepoch('now') + 28800) / 86400) + 1) * 86400000 - 28800000
  ) >= 20;

  UPDATE invitation_code
  SET state='used', used_by=NEW.id, used_at=unixepoch('now') * 1000,
      reservation_id=NULL, reserved_until=NULL
  WHERE id=NEW.signup_invitation_id AND state='reserved'
    AND reserved_until >= unixepoch('now') * 1000
    AND EXISTS (
      SELECT 1 FROM invitation_batch b LEFT JOIN user u ON u.id=b.created_by
      WHERE b.id=invitation_code.batch_id AND (
        b.member_day IS NULL OR (
          b.member_day=(unixepoch('now') + 28800) / 86400
          AND u.banned=0 AND u.id<>NEW.id
        )
      )
    );
  SELECT RAISE(ABORT, 'invitation_not_reserved') WHERE changes() <> 1;
END;
--> statement-breakpoint
CREATE VIEW `member_invitation_reward_target` AS
SELECT u.id AS invitee_id,b.created_by AS inviter_id,c.id AS code_id
FROM user u
JOIN invitation_code c ON c.id=u.signup_invitation_id AND c.used_by=u.id
JOIN invitation_batch b ON b.id=c.batch_id
WHERE c.state='used' AND b.member_day IS NOT NULL AND b.created_by IS NOT NULL;
--> statement-breakpoint
-- Better Auth creates the user record before writing its password credential.
-- Both rewards commit with the credential so a partial signup never pays.
CREATE TRIGGER `invitation_credit_both_members`
AFTER INSERT ON `account`
WHEN NEW.provider_id='credential' AND length(NEW.password)>0 AND EXISTS (
  SELECT 1 FROM member_invitation_reward_target t
  WHERE t.invitee_id=NEW.user_id AND NOT EXISTS (
    SELECT 1 FROM credit_entry e
    WHERE e.ref_type='invitation-invitee' AND e.ref_id=t.code_id AND e.reason='grant'
  )
)
BEGIN
  INSERT INTO credit_account(user_id,balance,created_at,updated_at)
  SELECT u.id,0,NEW.created_at,NEW.created_at FROM member_invitation_reward_target t
  JOIN user u ON u.id IN (t.invitee_id,t.inviter_id) WHERE t.invitee_id=NEW.user_id
  ON CONFLICT(user_id) DO NOTHING;

  INSERT INTO credit_entry(id,user_id,delta,reason,ref_type,ref_id,note,created_at,updated_at)
  SELECT lower(hex(randomblob(16))),u.id,100,'grant',
    CASE WHEN u.id=t.invitee_id THEN 'invitation-invitee' ELSE 'invitation-inviter' END,
    t.code_id,CASE WHEN u.id=t.invitee_id THEN '受邀注册奖励' ELSE '邀请新用户奖励' END,
    NEW.created_at,NEW.created_at
  FROM member_invitation_reward_target t JOIN user u ON u.id IN (t.invitee_id,t.inviter_id)
  WHERE t.invitee_id=NEW.user_id;

  UPDATE credit_account SET balance=balance+100,updated_at=NEW.created_at
  WHERE user_id=NEW.user_id OR user_id=(
    SELECT inviter_id FROM member_invitation_reward_target WHERE invitee_id=NEW.user_id
  );
END;
