import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { recordAdminAudit } from "@/lib/admin-audit";
import {
  cancelQueuedGeneration,
  REPORT_RANGES,
  readAdminMetrics,
} from "@/lib/admin-metrics";
import { ensureAdminMutation } from "@/lib/admin-security";
import { ensureAdmin } from "@/lib/auth.functions";
import { storageLimit } from "@/lib/image-storage";
import { readMcpSettings } from "@/lib/mcp-access";
import {
  mergeModels,
  modelSettings,
  readKeyPool,
  scheduler,
} from "@/lib/scheduler";
import { shopSettings } from "@/lib/shop";

async function readStorage() {
  const [info, probe] = await Promise.allSettled([
    env.DB.prepare(`SELECT used_bytes AS bytes,
      (SELECT count(*) FROM image_reservation) AS objects FROM image_storage WHERE id=1`).first<{
      bytes: number;
      objects: number;
    }>(),
    env.BUCKET.head("generations/.ops-healthcheck"),
  ]);
  let limit: number | null;
  try {
    limit = storageLimit(env.IMAGE_STORAGE_LIMIT_BYTES);
  } catch {
    limit = null;
  }
  return {
    limit,
    reachable: probe.status === "fulfilled",
    usage: info.status === "fulfilled" ? info.value : null,
  };
}

export const getAdminOverview = createServerFn({ method: "GET" })
  .validator(z.enum(REPORT_RANGES))
  .handler(async ({ data: range }) => {
    await ensureAdmin();
    const [report, keys, storage, configured, settings] = await Promise.all([
      readAdminMetrics(env.DB, range),
      readKeyPool().catch(() => null),
      readStorage(),
      modelSettings(),
      shopSettings(),
    ]);
    const discovered = mergeModels(
      (keys ?? [])
        .filter((key) => key.enabled && key.health === "healthy")
        .flatMap((key) => key.models)
    );
    const availableIds = new Set(discovered.map((model) => model.id));
    return {
      availableModels: keys
        ? discovered.filter((model) => configured.get(model.id)?.enabled !== 0)
            .length
        : null,
      generationEnabled: Boolean(settings.generation_enabled),
      keys,
      range,
      report,
      storage,
      unavailableModels: keys
        ? [...configured.values()].filter(
            (model) => model.enabled && !availableIds.has(model.id)
          ).length
        : null,
    };
  });

export const getAdminSettings = createServerFn({ method: "GET" }).handler(
  async () => {
    await ensureAdmin();
    const [settings, storage, mcp] = await Promise.all([
      shopSettings(),
      readStorage(),
      readMcpSettings(env.DB),
    ]);
    return { mcp, settings, storage };
  }
);

export const getAdminKeyPool = createServerFn({ method: "GET" }).handler(
  async () => {
    await ensureAdmin();
    return { keys: await readKeyPool().catch(() => null), now: Date.now() };
  }
);

export const recheckChannel = createServerFn({ method: "POST" })
  .validator(z.string().min(1).max(64))
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    const result = await scheduler(`/keys/${encodeURIComponent(data)}`, {
      method: "POST",
    });
    if (!result.ok) {
      throw new Error("无法检查通道，请确认通道已启用。");
    }
    await recordAdminAudit(actor.user.id, {
      action: "channel.rechecked",
      targetId: data,
      targetType: "channel",
    });
    return { ok: true };
  });

export const wakeQueue = createServerFn({ method: "POST" }).handler(
  async () => {
    const actor = await ensureAdminMutation();
    const result = await scheduler("/wake", { method: "POST" });
    if (!result.ok) {
      throw new Error("暂时无法唤醒调度器。");
    }
    await recordAdminAudit(actor.user.id, {
      action: "queue.woken",
      targetType: "queue",
    });
    return { ok: true };
  }
);

export const cancelAdminTask = createServerFn({ method: "POST" })
  .validator(z.string().min(1).max(100))
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    if (!(await cancelQueuedGeneration(env.DB, data))) {
      throw new Error("任务已离开队列，请刷新状态。");
    }
    await recordAdminAudit(actor.user.id, {
      action: "generation.cancelled",
      targetId: data,
      targetType: "generation",
    });
    return { ok: true };
  });
