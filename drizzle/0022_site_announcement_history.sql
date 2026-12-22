CREATE TABLE site_announcement_history (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  revision TEXT NOT NULL,
  published_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX site_announcement_history_published_idx ON site_announcement_history(published_at DESC);
--> statement-breakpoint
INSERT INTO site_announcement_history (id, title, body, revision, published_at)
SELECT
  lower(hex(randomblob(16))),
  published_title,
  published_body,
  revision,
  CAST(strftime('%s','now') AS INTEGER) * 1000
FROM site_announcement
WHERE id = 1 AND revision IS NOT NULL AND published_title IS NOT NULL AND published_body IS NOT NULL;
