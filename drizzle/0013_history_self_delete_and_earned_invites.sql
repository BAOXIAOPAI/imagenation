ALTER TABLE `generation` ADD `history_deleted_at` integer;
--> statement-breakpoint
-- Old history rows can expire while their settled debits remain on the ledger.
CREATE VIEW `member_invitation_spend` AS
SELECT u.id AS user_id,COALESCE((
  SELECT SUM(-e.delta)
  FROM credit_entry e LEFT JOIN generation g ON g.id=e.ref_id AND g.user_id=e.user_id
  WHERE e.user_id=u.id AND e.ref_type='generation' AND e.reason='spend'
    AND (g.status='succeeded' OR (
      g.id IS NULL AND NOT EXISTS (
        SELECT 1 FROM credit_entry refund WHERE refund.ref_type='generation'
          AND refund.ref_id=e.ref_id AND refund.reason='refund'
      )
    ))
),0) AS spent FROM user u;
--> statement-breakpoint
DROP TRIGGER `user_consume_signup_invitation`;
--> statement-breakpoint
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
          b.member_day=(unixepoch('now') + 28800) / 86400 AND u.banned=0 AND u.id<>NEW.id
          AND EXISTS (SELECT 1 FROM member_invitation_spend s WHERE s.user_id=u.id AND s.spent>=10)
        )
      )
    );
  SELECT RAISE(ABORT, 'invitation_not_reserved') WHERE changes() <> 1;
END;
--> statement-breakpoint
UPDATE site_announcement
SET draft_body=replace(draft_body,
      '累计成功生图消耗满 10 积分，或赞助经站长确认后，可以在「我的账号」',
      '累计成功生图消耗满 10 积分后，可以在「获取积分」或「我的账号」'),
    published_body=replace(published_body,
      '累计成功生图消耗满 10 积分，或赞助经站长确认后，可以在「我的账号」',
      '累计成功生图消耗满 10 积分后，可以在「获取积分」或「我的账号」'),
    revision=CASE WHEN instr(published_body,'，或赞助经站长确认后，可以在「我的账号」')>0
      THEN lower(hex(randomblob(16))) ELSE revision END
WHERE id=1;
