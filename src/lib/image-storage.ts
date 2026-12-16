import { Buffer } from "node:buffer";

export const DEFAULT_STORAGE_LIMIT = 512 * 1024 * 1024;
export const MCP_RESULT_TTL_MS = 15 * 60_000;
const MAX_RESULT_BYTES = 20 * 1024 * 1024;

export function storageLimit(configured?: string) {
  if (!configured) {
    return DEFAULT_STORAGE_LIMIT;
  }
  const value = Number(configured);
  if (!Number.isSafeInteger(value) || value < 1 || value > 8 * 1024 ** 3) {
    throw new RangeError("Invalid image storage limit");
  }
  return value;
}

export async function reserveImage(
  db: D1Database,
  image: { bytes: number; id: string; key: string },
  limit: number
) {
  const row = await db
    .prepare(`INSERT INTO image_reservation(generation_id,object_key,bytes)
      SELECT ?1,?2,?3 WHERE
        (SELECT used_bytes FROM image_storage WHERE id=1)
          - COALESCE((SELECT bytes FROM image_reservation WHERE generation_id=?1),0) + ?3 <= ?4
      ON CONFLICT(generation_id) DO UPDATE SET bytes=excluded.bytes
        WHERE object_key=excluded.object_key
      RETURNING bytes`)
    .bind(image.id, image.key, image.bytes, limit)
    .first<number>("bytes");
  return row !== null;
}

/** Used for both a fresh R2 put and recovery of a previously completed put. */
export async function completeStoredImage(
  db: D1Database,
  generationId: string,
  object: Pick<R2Object, "key" | "httpMetadata">,
  now = Date.now()
) {
  await db
    .prepare(`UPDATE generation SET status='succeeded',completed_at=?1,updated_at=?1,
    object_key=?2,media_type=?3,result_expires_at=CASE WHEN source='mcp' THEN ?4 END
    WHERE id=?5 AND status='pending'`)
    .bind(
      now,
      object.key,
      object.httpMetadata?.contentType ?? "image/png",
      now + MCP_RESULT_TTL_MS,
      generationId
    )
    .run();
}

type ResultRow = {
  status: "pending" | "failed" | "succeeded";
  object_key: string | null;
  media_type: string | null;
  result_expires_at: number | null;
  result_consumed_at: number | null;
};

type ResultError =
  | "not_found"
  | "not_ready"
  | "failed"
  | "expired"
  | "consumed"
  | "unavailable";
export type McpResult =
  | { status: ResultError }
  | {
      status: "ok";
      mimeType: "image/png" | "image/jpeg";
      data: string;
    };

function resultError(row: ResultRow | null): ResultError | null {
  if (!row) {
    return "not_found";
  }
  if (row.status === "pending") {
    return "not_ready";
  }
  if (row.status === "failed") {
    return "failed";
  }
  if (row.result_consumed_at !== null) {
    return "consumed";
  }
  if (row.result_expires_at === null || row.result_expires_at <= Date.now()) {
    return "expired";
  }
  return null;
}

export async function consumeMcpResult(
  db: D1Database,
  bucket: R2Bucket,
  userId: string,
  taskId: string
): Promise<McpResult> {
  const lookup = () =>
    db
      .prepare(`SELECT status,object_key,media_type,result_expires_at,result_consumed_at
    FROM generation WHERE id=? AND user_id=? AND source='mcp' AND history_deleted_at IS NULL`)
      .bind(taskId, userId)
      .first<ResultRow>();
  const row = await lookup();
  const error = resultError(row);
  if (error) {
    return { status: error };
  }
  const key = row?.object_key;
  const mimeType = row?.media_type;
  if (!(key && (mimeType === "image/png" || mimeType === "image/jpeg"))) {
    return { status: "unavailable" };
  }

  // Prepare the entire payload before claiming. A missing body may mean another
  // caller already won and deleted it; a transient read/encoding failure is retryable.
  let data: string | undefined;
  try {
    const image = await bucket.get(key);
    if (
      image &&
      image.size > 0 &&
      image.size <= MAX_RESULT_BYTES &&
      image.httpMetadata?.contentType === mimeType
    ) {
      data = Buffer.from(await image.arrayBuffer()).toString("base64");
    }
  } catch {
    console.warn("MCP result read unavailable");
  }
  if (!data) {
    return { status: resultError(await lookup()) ?? "unavailable" };
  }

  // The D1 write, not the preceding reads, decides ownership and enforces the
  // deadline. A response lost after this point cannot safely be replayed.
  const claim = await db
    .prepare(`UPDATE generation SET result_consumed_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE id=?1 AND user_id=?2 AND source='mcp' AND status='succeeded' AND object_key=?3
      AND history_deleted_at IS NULL AND result_consumed_at IS NULL
      AND result_expires_at > CAST(unixepoch('subsec')*1000 AS INTEGER)`)
    .bind(taskId, userId, key)
    .run();
  if (!claim.meta.changes) {
    return { status: resultError(await lookup()) ?? "unavailable" };
  }

  try {
    await bucket.delete(key);
    await db.batch([
      db
        .prepare(
          "DELETE FROM image_reservation WHERE generation_id=? AND object_key=?"
        )
        .bind(taskId, key),
      db
        .prepare(`UPDATE generation SET object_key=NULL,media_type=NULL
        WHERE id=? AND object_key=? AND result_consumed_at IS NOT NULL`)
        .bind(taskId, key),
    ]);
  } catch {
    // The persisted claim prevents redelivery. Cron will retry from the stored
    // key/reservation; never discard the winning response because cleanup failed.
    console.warn("MCP consumed result cleanup deferred");
  }
  return { data, mimeType, status: "ok" };
}
