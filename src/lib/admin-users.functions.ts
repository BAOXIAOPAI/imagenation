import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { generations } from "@/db/schema";
import { toAdminGenerationView } from "@/lib/admin-generation";
import { ensureAdminMutation } from "@/lib/admin-security";
import {
  deleteManagedUser,
  readManagedUser,
  revokeManagedUserSessions,
  setManagedUserBan,
} from "@/lib/admin-users";
import { ensureAdmin } from "@/lib/auth.functions";
import { IMAGE_RETENTION_MS } from "@/lib/catalog";

const userId = z.string().min(1).max(128);

export const getAdminUser = createServerFn({ method: "GET" })
  .validator(userId)
  .handler(async ({ data }) => {
    await ensureAdmin();
    const user = await readManagedUser(env.DB, data);
    if (!user) {
      throw new Error("用户不存在或已删除。");
    }
    const [tasks, audit] = await Promise.all([
      getDb().query.generations.findMany({
        limit: 20,
        orderBy: [desc(generations.createdAt), desc(generations.id)],
        where: and(
          eq(generations.userId, data),
          isNull(generations.historyDeletedAt),
          or(
            eq(generations.status, "pending"),
            sql`COALESCE(${generations.completedAt},${generations.createdAt}) > ${Date.now() - IMAGE_RETENTION_MS}`
          )
        ),
      }),
      env.DB.prepare(`SELECT l.id,l.action,l.detail,l.created_at AS createdAt,
        COALESCE(u.name,'已删除管理员') AS actorName
        FROM admin_audit_log l LEFT JOIN user u ON u.id=l.actor_user_id
        WHERE l.target_type='user' AND l.target_id=? AND l.action<>'user.sponsorship_changed'
        ORDER BY l.created_at DESC,l.id DESC LIMIT 20`)
        .bind(data)
        .all<{
          id: string;
          action: string;
          detail: string | null;
          createdAt: number;
          actorName: string;
        }>(),
    ]);
    return {
      audit: audit.results,
      tasks: tasks.map(toAdminGenerationView),
      user,
    };
  });

export const setAdminUserBan = createServerFn({ method: "POST" })
  .validator(
    z.object({
      banned: z.boolean(),
      reason: z.string().trim().min(2).max(200),
      userId,
    })
  )
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    await setManagedUserBan(env.DB, actor.user.id, data);
    return { ok: true };
  });

export const revokeAdminUserSessions = createServerFn({ method: "POST" })
  .validator(userId)
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    await revokeManagedUserSessions(env.DB, actor.user.id, data);
    return { ok: true };
  });

export const deleteAdminUser = createServerFn({ method: "POST" })
  .validator(z.object({ email: z.email(), userId }))
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    await deleteManagedUser(env.DB, actor.user.id, data);
    return { ok: true };
  });
