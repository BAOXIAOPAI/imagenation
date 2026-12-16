import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { consumeRateLimit } from "@/lib/rate-limit";
import { availableModels } from "@/lib/scheduler";
import { shopSettings } from "@/lib/shop";

export const getGenerationCatalog = createServerFn({ method: "GET" }).handler(
  async () => {
    const headers = getRequestHeaders();
    const ip = headers.get("CF-Connecting-IP") ?? "local";
    await consumeRateLimit("PUBLIC_READ_LIMITER", `catalog:${ip}`);
    const settings = await shopSettings();
    const enabled = Boolean(settings.generation_enabled);
    return {
      enabled,
      mock: env.RUN_MODE === "mock",
      models: enabled
        ? await availableModels({ refreshInBackground: true }).catch(() => [])
        : [],
    };
  }
);
