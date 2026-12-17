import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { creditAccounts, creditEntries, generations, users } from "@/db/schema";
import { recordAdminAudit } from "@/lib/admin-audit";
import {
  ledgerSearchSchema,
  listSearchSchema,
  PAGE_SIZE,
  taskSearchSchema,
} from "@/lib/admin-filters";
import { toAdminGenerationView } from "@/lib/admin-generation";
import { ensureAdminMutation } from "@/lib/admin-security";
import { ensureAdmin } from "@/lib/auth.functions";
import { createBatch, voidCard } from "@/lib/cards";
import { IMAGE_RETENTION_MS, modelLabels } from "@/lib/catalog";
import { adjustCredits } from "@/lib/credits";
import {
  mergeModels,
  modelSettings,
  readKeyPool,
  scheduler,
} from "@/lib/scheduler";
import { listPacks, safePurchaseUrl } from "@/lib/shop";
import { creditAdjustmentSchema } from "@/lib/validation";

export const listAccounts = createServerFn({ method: "GET" })
  .validator(listSearchSchema)
  .handler(async ({ data: { page = 1, pool = "all", q } }) => {
    await ensureAdmin();
    const poolFilter =
      pool === "local" || pool === "zenshi"
        ? eq(users.userPool, pool)
        : undefined;
    const queryFilter = q
      ? or(
          contains(users.email, q),
          contains(users.name, q),
          contains(users.externalEmail, q),
          contains(users.externalUsername, q)
        )
      : undefined;
    const rows = await getDb()
      .select({
        balance: creditAccounts.balance,
        banned: users.banned,
        createdAt: users.createdAt,
        email: users.email,
        externalEmail: users.externalEmail,
        externalUsername: users.externalUsername,
        id: users.id,
        name: users.name,
        role: users.role,
        userPool: users.userPool,
      })
      .from(users)
      .leftJoin(creditAccounts, eq(creditAccounts.userId, users.id))
      .where(and(poolFilter, queryFilter))
      .orderBy(desc(users.createdAt), desc(users.id))
      .offset((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE + 1);
    return {
      hasMore: rows.length > PAGE_SIZE,
      rows: rows.slice(0, PAGE_SIZE).map((row) => ({
        ...row,
        balance: row.balance ?? 0,
        createdAt: row.createdAt.getTime(),
      })),
    };
  });

function contains(column: Parameters<typeof eq>[0], value: string) {
  return sql`instr(lower(${column}), lower(${value})) > 0`;
}

/**
 * Moves credits by hand, for support.
 *
 * It writes a ledger entry with a reason rather than setting the balance, so
 * every decision an operator made stays visible. See ADR-0016.
 */
export const adjustAccountCredits = createServerFn({ method: "POST" })
  .validator(creditAdjustmentSchema)
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    try {
      const adjustment = await adjustCredits({
        actorUserId: actor.user.id,
        credits: data.credits,
        note: data.note,
        requestId: data.requestId,
        userId: data.userId,
      });
      if (!adjustment.applied) {
        return { ok: true };
      }
    } catch (error) {
      const detail =
        error instanceof Error ? `${error.message} ${error.cause}` : "";
      if (detail.includes("credit_account_balance_not_negative")) {
        throw new Error("调整后的余额不能少于零。", { cause: error });
      }
      throw error;
    }

    await recordAdminAudit(actor.user.id, {
      action: "credits.adjusted",
      targetId: data.userId,
      targetType: "user",
    });
    return { ok: true };
  });

const switchSchema = z.object({
  enabled: z.boolean(),
  id: z.string().min(1).max(160),
});

export const toggleKey = createServerFn({ method: "POST" })
  .validator(switchSchema)
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    const result = await scheduler(`/keys/${encodeURIComponent(data.id)}`, {
      body: JSON.stringify({ enabled: data.enabled }),
      method: "PATCH",
    });
    if (!result.ok) {
      throw new Error("无法更新通道。");
    }
    await recordAdminAudit(actor.user.id, {
      action: "channel.toggled",
      targetId: data.id,
      targetType: "channel",
    });
    return { ok: true };
  });

export const saveSettings = createServerFn({ method: "POST" })
  .validator(
    z.object({
      enabled: z.boolean(),
      requireInvitation: z.boolean(),
      shopUrl: z
        .string()
        .trim()
        .max(1000)
        .refine(
          (url) => !url || safePurchaseUrl(url),
          "请填写 HTTPS 店铺地址。"
        ),
      // Legacy clients may send zero, but this form must not change grants.
      signupCredits: z.literal(0).optional(),
    })
  )
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    // Admission policy and its audit record must commit together.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE shop_settings SET shop_url=?,generation_enabled=?,require_invitation=? WHERE id=1"
      ).bind(
        data.shopUrl,
        Number(data.enabled),
        Number(data.requireInvitation)
      ),
      env.DB.prepare(
        "INSERT INTO admin_audit_log (id,actor_user_id,action,target_type,created_at) VALUES (?,?,'settings.updated','settings',?)"
      ).bind(crypto.randomUUID(), actor.user.id, Date.now()),
    ]);
    return { ok: true };
  });

type Batch = {
  id: string;
  package_name: string;
  created_at: number;
  total: number;
  unused: number;
  redeemed: number;
  voided: number;
};
type Card = {
  id: string;
  batch_id: string;
  hint: string;
  credits: number;
  mcp_pass_hours: number;
  state: string;
};

export const getCardAdmin = createServerFn({ method: "GET" }).handler(
  async () => {
    await ensureAdmin();
    const [packs, batches, cards] = await Promise.all([
      listPacks(true),
      env.DB.prepare(`SELECT b.id, b.package_name, b.created_at, count(c.id) AS total, sum(c.state='unused') AS unused,
      sum(c.state='redeemed') AS redeemed, sum(c.state='void') AS voided FROM redeem_batch b
      JOIN redeem_code c ON c.batch_id=b.id GROUP BY b.id ORDER BY b.created_at DESC LIMIT 50`).all<Batch>(),
      env.DB.prepare(`SELECT c.id,c.batch_id,c.hint,c.credits,c.mcp_pass_hours,c.state FROM redeem_code c JOIN redeem_batch b ON b.id=c.batch_id
      WHERE b.id IN (SELECT id FROM redeem_batch ORDER BY created_at DESC LIMIT 50)
      ORDER BY b.created_at DESC,c.id`).all<Card>(),
    ]);
    return { batches: batches.results, cards: cards.results, packs };
  }
);

export const savePack = createServerFn({ method: "POST" })
  .validator(
    z
      .object({
        credits: z.number().int().min(0).max(100_000),
        enabled: z.boolean(),
        id: z.uuid().optional(),
        mcpPassHours: z.number().int().min(0).max(8760).default(0),
        name: z.string().trim().min(1).max(60),
        price: z.string().trim().min(1).max(50),
        purchaseUrl: z
          .string()
          .trim()
          .max(1000)
          .refine(
            (url) => !url || safePurchaseUrl(url),
            "请填写有效的 HTTPS 购买链接。"
          )
          .optional(),
      })
      .refine((pack) => pack.credits > 0 || pack.mcpPassHours > 0, {
        message: "积分与 MCP 通行时长至少一项须大于零。",
        path: ["credits"],
      })
  )
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    const packageId = data.id ?? crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at,purchase_url,mcp_pass_hours)
    VALUES (?,?,?,?,?,?,COALESCE(?7,''),?8) ON CONFLICT(id) DO UPDATE SET name=excluded.name, display_price=excluded.display_price,
    credits=excluded.credits, enabled=excluded.enabled, purchase_url=COALESCE(?7,credit_package.purchase_url),mcp_pass_hours=excluded.mcp_pass_hours`)
      .bind(
        packageId,
        data.name,
        data.price,
        data.credits,
        +data.enabled,
        Date.now(),
        data.purchaseUrl ?? null,
        data.mcpPassHours
      )
      .run();
    await recordAdminAudit(actor.user.id, {
      action: "pack.saved",
      targetId: packageId,
      targetType: "credit_package",
    });
    return { ok: true };
  });

export const generateBatch = createServerFn({ method: "POST" })
  .validator(
    z.object({ count: z.number().int().min(1).max(50), packageId: z.uuid() })
  )
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    const id = await createBatch(data.packageId, data.count);
    await recordAdminAudit(actor.user.id, {
      action: "redeem.batch.created",
      targetId: id,
      targetType: "redeem_batch",
    });
    return { id };
  });

export const invalidateCode = createServerFn({ method: "POST" })
  .validator(z.uuid())
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    if (!(await voidCard(data))) {
      throw new Error("此兑换码已核销或作废。");
    }
    await recordAdminAudit(actor.user.id, {
      action: "redeem.code.voided",
      targetId: data,
      targetType: "redeem_code",
    });
    return { ok: true };
  });

export const listModelsForAdmin = createServerFn({ method: "GET" }).handler(
  async () => {
    await ensureAdmin();
    const [channels, settings] = await Promise.all([
      readKeyPool().catch(() => null),
      modelSettings(),
    ]);
    const discovered = mergeModels(
      (channels ?? []).flatMap((channel) => channel.models)
    );
    const active = new Set(
      (channels ?? [])
        .filter((channel) => channel.enabled && channel.health === "healthy")
        .flatMap((channel) => channel.models.map((model) => model.id))
    );
    const keys = new Map(discovered.map((model) => [model.id, model]));
    return [...new Set([...keys.keys(), ...settings.keys()])].map((id) => ({
      available: active.has(id),
      cost: settings.get(id)?.cost ?? 2,
      enabled: settings.has(id)
        ? settings.get(id)?.enabled === 1
        : keys.get(id)?.free === true,
      id,
      label:
        settings.get(id)?.label ?? modelLabels[id] ?? keys.get(id)?.label ?? id,
      paid: keys.get(id)?.free === false,
      sizes: keys.get(id)?.sizes ?? [],
    }));
  }
);

export const saveModel = createServerFn({ method: "POST" })
  .validator(
    switchSchema.extend({
      cost: z.number().int().min(1).max(10_000),
      label: z.string().trim().min(1).max(80),
    })
  )
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    await env.DB.prepare(`INSERT INTO model_settings(id,label,cost,enabled) VALUES(?,?,?,?) ON CONFLICT(id)
    DO UPDATE SET label=excluded.label,cost=excluded.cost,enabled=excluded.enabled`)
      .bind(data.id, data.label, data.cost, +data.enabled)
      .run();
    await recordAdminAudit(actor.user.id, {
      action: "model.saved",
      targetId: data.id,
      targetType: "model",
    });
    return { ok: true };
  });

function taskFilter(state: z.infer<typeof taskSearchSchema>["state"]) {
  switch (state) {
    case "queued":
      return and(
        eq(generations.status, "pending"),
        eq(generations.mcpPhase, "queued")
      );
    case "running":
      return sql`${generations.status}='pending' AND ${generations.mcpPhase} IS NOT 'queued'`;
    case "succeeded":
      return eq(generations.status, "succeeded");
    case "failed":
      return sql`${generations.status}='failed' AND ${generations.errorCode} IS NOT 'admin_cancelled'`;
    case "cancelled":
      return eq(generations.errorCode, "admin_cancelled");
    default:
      return;
  }
}

export const listAdminTasks = createServerFn({ method: "GET" })
  .validator(taskSearchSchema)
  .handler(async ({ data: { page = 1, state, q, userId } }) => {
    await ensureAdmin();
    const rows = await getDb()
      .select({ email: users.email, row: generations })
      .from(generations)
      .innerJoin(users, eq(users.id, generations.userId))
      .where(
        and(
          taskFilter(state),
          isNull(generations.historyDeletedAt),
          userId ? eq(generations.userId, userId) : undefined,
          or(
            eq(generations.status, "pending"),
            sql`COALESCE(${generations.completedAt},${generations.createdAt}) > ${Date.now() - IMAGE_RETENTION_MS}`
          ),
          q
            ? or(contains(users.email, q), contains(generations.id, q))
            : undefined
        )
      )
      .orderBy(desc(generations.createdAt), desc(generations.id))
      .offset((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE + 1);
    return {
      hasMore: rows.length > PAGE_SIZE,
      rows: rows.slice(0, PAGE_SIZE).map(({ row, email }) => ({
        ...toAdminGenerationView(row),
        canCancel:
          row.status === "pending" &&
          row.mcpPhase === "queued" &&
          row.mcpKey === null,
        completedAt: row.completedAt?.getTime() ?? null,
        email,
        key: row.mcpKey,
      })),
    };
  });

export const listAdminLedger = createServerFn({ method: "GET" })
  .validator(ledgerSearchSchema)
  .handler(async ({ data: { page = 1, reason, q, userId } }) => {
    await ensureAdmin();
    const rows = await getDb()
      .select({
        entry: creditEntries,
        user: { email: users.email, name: users.name },
      })
      .from(creditEntries)
      .innerJoin(users, eq(users.id, creditEntries.userId))
      .where(
        and(
          sql`${creditEntries.delta} != 0`,
          userId ? eq(creditEntries.userId, userId) : undefined,
          reason ? eq(creditEntries.reason, reason) : undefined,
          q
            ? or(
                contains(users.email, q),
                contains(creditEntries.refId, q),
                contains(users.name, q)
              )
            : undefined
        )
      )
      .orderBy(desc(creditEntries.createdAt), desc(creditEntries.id))
      .offset((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE + 1);
    return {
      hasMore: rows.length > PAGE_SIZE,
      rows: rows.slice(0, PAGE_SIZE).map(({ entry, user }) => ({
        createdAt: entry.createdAt.getTime(),
        delta: entry.delta,
        id: entry.id,
        note: entry.note,
        reason: entry.reason,
        refId: entry.refId,
        user,
      })),
    };
  });
