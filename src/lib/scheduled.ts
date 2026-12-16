import { env } from "cloudflare:workers";
import { IMAGE_RETENTION_MS } from "@/lib/catalog";

type Deletion = {
  id: string;
  object_key: string | null;
  reserved_key: string | null;
};

async function deleteObjects(bucket: R2Bucket, rows: Deletion[]) {
  const keys = new Set<string>();
  for (const row of rows) {
    if (row.object_key) {
      keys.add(row.object_key);
    }
    if (row.reserved_key) {
      keys.add(row.reserved_key);
    }
  }
  if (keys.size) {
    await bucket.delete([...keys]);
  }
}

// Process short-lived results first with their own batch budget. Retain the
// task/claim for normal history expiry, but never retain its image budget.
async function sweepMcpResults(db: D1Database, bucket: R2Bucket, now: number) {
  const { results } = await db
    .prepare(`SELECT g.id,g.object_key,r.object_key AS reserved_key
    FROM generation g LEFT JOIN image_reservation r ON r.generation_id=g.id
    WHERE g.source='mcp' AND g.status='succeeded'
      AND (g.result_consumed_at IS NOT NULL OR g.result_expires_at IS NULL OR g.result_expires_at<=?)
      AND (g.object_key IS NOT NULL OR r.generation_id IS NOT NULL)
    ORDER BY COALESCE(g.result_consumed_at,g.result_expires_at),g.id LIMIT 40`)
    .bind(now)
    .all<Deletion>();
  if (!results.length) {
    return 0;
  }
  await deleteObjects(bucket, results);
  const ids = results.map((row) => row.id);
  const marks = ids.map(() => "?").join(",");
  await db.batch([
    db
      .prepare(
        `DELETE FROM image_reservation WHERE generation_id IN (${marks})`
      )
      .bind(...ids),
    db
      .prepare(
        `UPDATE generation SET object_key=NULL,media_type=NULL WHERE id IN (${marks})`
      )
      .bind(...ids),
  ]);
  return ids.length;
}

export async function sweepExpiredImages(now = Date.now()) {
  const cutoff = now - IMAGE_RETENTION_MS;
  const { DB, BUCKET } = env;
  const urgent = await sweepMcpResults(DB, BUCKET, now);
  const expired =
    DB.prepare(`SELECT g.id,g.object_key,r.object_key AS reserved_key
    FROM generation g LEFT JOIN image_reservation r ON r.generation_id=g.id
    WHERE g.status IN ('succeeded','failed')
      AND COALESCE(g.completed_at,g.created_at)<=? ORDER BY COALESCE(g.completed_at,g.created_at) LIMIT 40`).bind(
      cutoff
    );
  const orphans =
    DB.prepare(`SELECT r.generation_id AS id,g.object_key,r.object_key AS reserved_key FROM image_reservation r
    LEFT JOIN generation g ON g.id=r.generation_id
    WHERE g.id IS NULL OR g.status='failed' OR g.history_deleted_at IS NOT NULL
    UNION
    SELECT g.id,g.object_key,NULL FROM generation g
    WHERE g.history_deleted_at IS NOT NULL AND g.object_key IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM image_reservation r WHERE r.generation_id=g.id)
    LIMIT 20`);
  const [stale, abandoned] = await DB.batch<Deletion>([expired, orphans]);
  const results = [...stale.results, ...abandoned.results];
  if (!results.length) {
    return urgent;
  }
  // Keep the rows and reservations for retry if R2 deletion fails.
  await deleteObjects(BUCKET, results);
  // Keep the tombstone until normal expiry so retries and the credit ledger
  // can still identify a settled task after its image has been removed.
  const ids = [...new Set(results.map((image) => image.id))];
  const placeholders = ids.map(() => "?").join(",");
  const statements = [
    DB.prepare(`DELETE FROM image_reservation
      WHERE generation_id IN (${placeholders})`).bind(...ids),
    DB.prepare(`UPDATE generation SET object_key=NULL,media_type=NULL
      WHERE history_deleted_at IS NOT NULL AND id IN (${placeholders})`).bind(
      ...ids
    ),
  ];
  if (stale.results.length) {
    statements.push(
      DB.prepare(`DELETE FROM generation
        WHERE id IN (${stale.results.map(() => "?").join(",")})
          AND status IN ('succeeded','failed')
          AND COALESCE(completed_at,created_at)<=?`).bind(
        ...stale.results.map((image) => image.id),
        cutoff
      )
    );
  }
  await DB.batch(statements);
  return urgent + ids.length;
}
