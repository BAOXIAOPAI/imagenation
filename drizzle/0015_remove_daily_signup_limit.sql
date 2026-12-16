DROP TRIGGER `user_consume_signup_invitation`;
--> statement-breakpoint
CREATE TRIGGER `user_consume_signup_invitation`
AFTER INSERT ON `user`
WHEN NEW.signup_invitation_id IS NOT NULL
BEGIN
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
