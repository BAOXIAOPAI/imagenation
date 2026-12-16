import { IMAGE_RETENTION_MS } from "@/lib/catalog";

/**
 * Builds the address of an image from its R2 object key.
 *
 * The key is what the database stores, because an address embeds a host and a
 * host changes. Everything that renders an image goes through here, so moving
 * to a custom domain later is one edit. See ADR-0013.
 */
export function generationImageUrl(
  objectKey: string | null | undefined,
  source: string
) {
  return source === "web" && objectKey ? `/images/${objectKey}` : null;
}

/** Both HTTP byte-serving routes exclude MCP results, even for the owner or an admin. */
export function findWebImage(
  db: D1Database,
  target: { userId: string; objectKey: string } | { adminTaskId: string }
) {
  const [filter, args] =
    "adminTaskId" in target
      ? (["id=?", [target.adminTaskId]] as const)
      : ([
          "user_id=? AND object_key=?",
          [target.userId, target.objectKey],
        ] as const);
  return db
    .prepare(`SELECT id,object_key AS objectKey FROM generation
    WHERE source='web' AND status='succeeded' AND history_deleted_at IS NULL
      AND object_key IS NOT NULL AND COALESCE(completed_at,created_at)>? AND ${filter}`)
    .bind(Date.now() - IMAGE_RETENTION_MS, ...args)
    .first<{ id: string; objectKey: string }>();
}
