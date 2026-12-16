import { env } from "cloudflare:workers";
import { storageLimit } from "@/lib/image-storage";
import { readKeyPool } from "@/lib/scheduler";

const FAILURE_WINDOW_MS = 15 * 60_000;
const STALE_PENDING_MS = 45 * 60_000;

export type OperationalSnapshot = {
  channels: readonly {
    enabled: boolean;
    health: string;
    modelCount: number;
  }[];
  completed: number;
  failed: number;
  stalePending: number;
  storageBytes: number;
  storageLimitBytes: number;
};

type OperationalAlert = {
  code:
    | "generation_failure_rate_high"
    | "generation_pending_stale"
    | "image_storage_near_limit"
    | "mcp_no_usable_channel";
  metrics: Record<string, number>;
};

/** Pure threshold checks; only aggregate metrics may enter alert events. */
export function evaluateOperationalAlerts(snapshot: OperationalSnapshot) {
  const alerts: OperationalAlert[] = [];
  const failureRate =
    snapshot.completed > 0 ? snapshot.failed / snapshot.completed : 0;
  if (snapshot.failed >= 3 && failureRate >= 0.5) {
    alerts.push({
      code: "generation_failure_rate_high",
      metrics: {
        completed: snapshot.completed,
        failed: snapshot.failed,
        failureRate,
        windowMinutes: 15,
      },
    });
  }
  if (snapshot.stalePending > 0) {
    alerts.push({
      code: "generation_pending_stale",
      metrics: { pending: snapshot.stalePending, thresholdMinutes: 45 },
    });
  }
  const storageRatio = snapshot.storageBytes / snapshot.storageLimitBytes;
  if (storageRatio >= 0.9) {
    alerts.push({
      code: "image_storage_near_limit",
      metrics: {
        limitBytes: snapshot.storageLimitBytes,
        usageRatio: storageRatio,
        usedBytes: snapshot.storageBytes,
      },
    });
  }
  const enabled = snapshot.channels.filter((channel) => channel.enabled);
  const healthy = enabled.filter((channel) => channel.health === "healthy");
  const usable = healthy.filter((channel) => channel.modelCount > 0);
  if (!usable.length) {
    alerts.push({
      code: "mcp_no_usable_channel",
      metrics: {
        enabled: enabled.length,
        healthy: healthy.length,
        total: snapshot.channels.length,
        usable: usable.length,
      },
    });
  }
  return alerts;
}

/** One D1 aggregate and one internal DO snapshot per five-minute Cron run. */
export async function emitOperationalAlerts(now = Date.now()) {
  const [database, channels] = await Promise.all([
    env.DB.prepare(`WITH recent AS (
      SELECT count(*) AS completed, COALESCE(sum(status='failed'),0) AS failed
      FROM generation
      WHERE completed_at BETWEEN ?1 AND ?2 AND status IN ('succeeded','failed')
        AND error_code IS NOT 'admin_cancelled'
    ) SELECT completed,failed,
      (SELECT count(*) FROM generation WHERE status='pending' AND created_at<?3) AS stalePending,
      (SELECT used_bytes FROM image_storage WHERE id=1) AS storageBytes
    FROM recent`)
      .bind(now - FAILURE_WINDOW_MS, now, now - STALE_PENDING_MS)
      .first<{
        completed: number;
        failed: number;
        stalePending: number;
        storageBytes: number | null;
      }>(),
    readKeyPool(),
  ]);
  if (!database || database.storageBytes === null) {
    throw new Error("Operational alert snapshot unavailable");
  }
  const alerts = evaluateOperationalAlerts({
    ...database,
    channels: channels.map((channel) => ({
      enabled: channel.enabled,
      health: channel.health,
      modelCount: channel.models.length,
    })),
    storageBytes: database.storageBytes,
    storageLimitBytes: storageLimit(env.IMAGE_STORAGE_LIMIT_BYTES),
  });
  for (const alert of alerts) {
    console.error("Imagenation operational alert", {
      code: alert.code,
      event: "operational_alert",
      metrics: alert.metrics,
      observedAt: now,
    });
  }
  return alerts.length;
}
