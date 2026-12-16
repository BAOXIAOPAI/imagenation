import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { ensureAdminMutation } from "@/lib/admin-security";
import { getFreshSession } from "@/lib/auth";
import {
  getMcpQuotaSummary,
  grantMcpPass,
  issueMcpKey,
  listMcpKeys,
  revokeMcpKey,
  updateMcpSettings,
} from "@/lib/mcp-access";
import { consumeRateLimit } from "@/lib/rate-limit";

function requireSameOrigin() {
  const request = getRequest();
  if (request.headers.get("Origin") !== new URL(request.url).origin) {
    throw new Error("请求来源无效。");
  }
}

async function accountId(mutation = false) {
  setResponseHeader("Cache-Control", "private, no-store");
  if (mutation) {
    requireSameOrigin();
  }
  const session = await getFreshSession(getRequest().headers);
  if (!session) {
    throw new Error("请先登录。");
  }
  if (mutation) {
    await consumeRateLimit("AUTH_LIMITER", `mcp-keys:${session.user.id}`);
  }
  return session.user.id;
}

export const loadAccountMcp = createServerFn({ method: "GET" }).handler(
  async () => {
    const userId = await accountId();
    const [quota, keys] = await Promise.all([
      getMcpQuotaSummary(env.DB, userId),
      listMcpKeys(env.DB, userId),
    ]);
    const url = new URL(
      `/mcp/${encodeURIComponent(userId)}`,
      env.BETTER_AUTH_URL || getRequest().url
    ).href;
    return { keys, quota, url, userId };
  }
);

export const createAccountMcpKey = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string().trim().min(1).max(80) }))
  .handler(async ({ data }) =>
    issueMcpKey(env.DB, await accountId(true), data.name)
  );

export const revokeAccountMcpKey = createServerFn({ method: "POST" })
  .validator(z.object({ keyId: z.uuid() }))
  .handler(async ({ data }) => {
    await revokeMcpKey(env.DB, await accountId(true), data.keyId);
    return { ok: true };
  });

export const saveAdminMcpSettings = createServerFn({ method: "POST" })
  .validator(
    z.object({
      dailyLimit: z.number().int().nonnegative(),
      enabled: z.boolean(),
      requirePass: z.boolean(),
    })
  )
  .handler(async ({ data }) => {
    requireSameOrigin();
    const actor = await ensureAdminMutation();
    await updateMcpSettings(env.DB, actor.user.id, data);
    return { ok: true };
  });

export const grantAdminMcpPass = createServerFn({ method: "POST" })
  .validator(z.object({ userId: z.string().min(1).max(128) }))
  .handler(async ({ data }) => {
    requireSameOrigin();
    const actor = await ensureAdminMutation();
    const expiresAt = await grantMcpPass(env.DB, data.userId, actor.user.id);
    return { expiresAt };
  });
