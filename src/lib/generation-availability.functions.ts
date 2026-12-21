import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { consumePublicRead } from "@/lib/rate-limit";
import { modelSettings, readKeyPool } from "@/lib/scheduler";
import { shopSettings } from "@/lib/shop";

export const checkGenerationAvailability = createServerFn({
  method: "GET",
}).handler(async () => {
  await consumePublicRead("generation-availability", getRequestHeaders());
  const checkedAt = Date.now();
  const settings = await shopSettings();
  if (!settings.generation_enabled) {
    return { checkedAt, lastSuccessAt: null, status: "paused" as const };
  }
  if (env.RUN_MODE === "mock") {
    return { checkedAt, lastSuccessAt: null, status: "mock" as const };
  }
  const [keys, models, lastSuccessAt] = await Promise.all([
    readKeyPool(true),
    modelSettings(),
    env.DB.prepare(
      "SELECT completed_at FROM generation WHERE status='succeeded' ORDER BY completed_at DESC LIMIT 1"
    ).first<number>("completed_at"),
  ]);
  const now = Date.now();
  const candidates = keys.filter((key) => {
    const failedSinceLastCheck =
      key.lastFailureAt !== null &&
      key.lastFailureAt >= (key.modelCheckedAt ?? 0) &&
      key.lastError !== "rate";
    const faultCooldown = key.cooldownUntil > now && key.lastError !== "rate";
    return (
      key.enabled &&
      key.health === "healthy" &&
      !failedSinceLastCheck &&
      !faultCooldown &&
      key.models.some((model) => models.get(model.id)?.enabled !== 0)
    );
  });
  const ready = candidates.some((key) => {
    const groupActive = keys
      .filter((other) => other.groupId === key.groupId)
      .reduce((sum, other) => sum + other.active, 0);
    return (
      key.cooldownUntil <= now &&
      key.nextSubmitAt <= now &&
      key.active < key.concurrency &&
      groupActive < key.groupConcurrency
    );
  });
  if (ready) {
    return { checkedAt, lastSuccessAt, status: "ready" as const };
  }
  return {
    checkedAt,
    lastSuccessAt,
    status: candidates.length ? ("busy" as const) : ("unavailable" as const),
  };
});
