import { env } from "cloudflare:workers";

import { RateLimitError } from "@/lib/errors";
import type { RequestLimiter } from "@/lib/request-limits";

/**
 * Rate limits run on the Cloudflare binding rather than on database counters.
 * The native binding rejects cheaply where possible. An atomic quota in a
 * separate object within the existing Scheduler namespace supplies the strict
 * application gate; native best-effort counters are not a hard budget.
 */
export type LimiterName = RequestLimiter;

export async function consumeRateLimit(limiter: LimiterName, key: string) {
  const { success } = await env[limiter].limit({ key });

  if (!success) {
    throw new RateLimitError("操作过于频繁，请一分钟后再试。");
  }
  if (key.length > 512) {
    throw new Error("Request quota key is too long");
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${limiter}\0${key}`)
  );
  const keyHash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  const response = await env.SCHEDULER.getByName(
    "imagenation-request-gate-v1"
  ).fetch("https://scheduler.internal/request-quota", {
    body: JSON.stringify({ keyHash, limiter }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (response.status === 429) {
    throw new RateLimitError("操作过于频繁，请一分钟后再试。");
  }
  if (response.status !== 204) {
    throw new Error("Request quota unavailable");
  }
}

/** Apply the public-read quota before auth/database/storage work begins. */
export function publicReadKey(scope: string, headers: Headers) {
  const ip = headers.get("CF-Connecting-IP") ?? "local";
  return `${scope}:${ip}`;
}

export function consumePublicRead(scope: string, headers: Headers) {
  return consumeRateLimit("PUBLIC_READ_LIMITER", publicReadKey(scope, headers));
}
