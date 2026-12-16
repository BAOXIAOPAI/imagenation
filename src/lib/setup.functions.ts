import { env } from "cloudflare:workers";
import { timingSafeEqual } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { recordAdminAudit } from "@/lib/admin-audit";
import { getAuth } from "@/lib/auth";
import { consumePublicRead, consumeRateLimit } from "@/lib/rate-limit";
import {
  claimSetup,
  releaseSetupClaim,
  SETUP_COMPLETED_KEY,
  writeSetupValue,
} from "@/lib/setup-metadata";
import { isSetupComplete } from "@/lib/setup-status";

const setupSchema = z.object({
  email: z.email().trim().toLowerCase(),
  name: z.string().trim().min(2).max(100),
  password: z.string().min(8).max(128),
  token: z.string().min(16).max(512),
});

export const getSetupStatus = createServerFn({ method: "GET" }).handler(
  async () => {
    await consumePublicRead("setup-status", getRequestHeaders());
    return { complete: await isSetupComplete() };
  }
);

export const runSetup = createServerFn({ method: "POST" })
  .validator((data: unknown) => setupSchema.parse(data))
  .handler(async ({ data }) => {
    await consumeRateLimit("SETUP_LIMITER", "setup");
    const configured = Buffer.from(env.ADMIN_SETUP_TOKEN ?? "");
    const supplied = Buffer.from(data.token);
    if (
      configured.length < 16 ||
      configured.length !== supplied.length ||
      !timingSafeEqual(configured, supplied)
    ) {
      throw new Error("初始化令牌无效。");
    }
    if (await isSetupComplete()) {
      throw new Error("网站已经初始化。");
    }
    if (!(await claimSetup())) {
      throw new Error("初始化正在进行，请稍后刷新。");
    }

    let createdId: string | undefined;
    try {
      const db = getDb();
      const existing = await db.query.user.findFirst({
        where: eq(users.email, data.email),
      });
      if (existing) {
        throw new Error("该邮箱已有账号，请使用其他邮箱。");
      }
      const result = await (await getAuth()).api.signUpEmail({
        body: { email: data.email, name: data.name, password: data.password },
      });
      createdId = result.user.id;
      await db
        .update(users)
        .set({ role: "admin", updatedAt: new Date() })
        .where(eq(users.id, createdId));
      await recordAdminAudit(createdId, {
        action: "admin.bootstrap",
        targetId: createdId,
        targetType: "user",
      });
      await writeSetupValue(SETUP_COMPLETED_KEY, {
        completedAt: new Date().toISOString(),
      });
      return { ok: true };
    } catch (error) {
      if (createdId) {
        await getDb().delete(users).where(eq(users.id, createdId));
      }
      await releaseSetupClaim();
      throw error;
    }
  });
