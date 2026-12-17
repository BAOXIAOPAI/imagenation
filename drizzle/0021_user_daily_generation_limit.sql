ALTER TABLE user ADD COLUMN daily_generation_limit INTEGER CHECK(daily_generation_limit IS NULL OR daily_generation_limit >= 1);
--> statement-breakpoint
CREATE TRIGGER generation_user_daily_limit BEFORE INSERT ON generation
WHEN NEW.status='pending'
BEGIN
  SELECT RAISE(ABORT,'user_daily_generation_limit')
  WHERE (SELECT daily_generation_limit FROM user WHERE id=NEW.user_id) IS NOT NULL
    AND (
      SELECT COUNT(*) FROM generation
      WHERE user_id=NEW.user_id
        AND status IN ('pending','succeeded')
        AND date(created_at/1000,'unixepoch','+8 hours')=date(NEW.created_at/1000,'unixepoch','+8 hours')
    ) >= (SELECT daily_generation_limit FROM user WHERE id=NEW.user_id);
END;
