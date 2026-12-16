import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { getDb, runBatch } from "@/db";
import { accounts, generations, sessions, users } from "@/db/schema";
import {
  deleteManagedUser,
  readManagedUser,
  revokeManagedUserSessions,
  setManagedUserBan,
} from "@/lib/admin-users";
import {
  ensureAccountStatement,
  getBalance,
  ledgerStatements,
} from "@/lib/credits";
import { startGeneration } from "@/lib/generation";
import { reserveImage } from "@/lib/image-storage";
import { sweepExpiredImages } from "@/lib/scheduled";

vi.mock("@/lib/scheduler", () => ({
  availableModels: async () => [
    { cost: 2, id: "mock-art", label: "演示", sizes: ["1024x1024"] },
  ],
}));

async function fixture() {
  const adminId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const email = `${userId}@example.test`;
  await getDb()
    .insert(users)
    .values([
      {
        email: `${adminId}@example.test`,
        id: adminId,
        name: "Operator",
        role: "admin",
      },
      { email, id: userId, name: "Customer" },
    ]);
  await runBatch([
    ensureAccountStatement(userId),
    ...ledgerStatements({
      delta: 10,
      reason: "grant",
      refId: userId,
      refType: "signup",
      userId,
    }),
  ]);
  await getDb()
    .insert(sessions)
    .values(
      [1, 2].map(() => ({
        expiresAt: new Date(Date.now() + 60_000),
        id: crypto.randomUUID(),
        token: crypto.randomUUID(),
        userId,
      }))
    );
  const task = await startGeneration({
    idempotencyKey: crypto.randomUUID(),
    request: {
      model: "mock-art",
      prompt: "Synthetic moderation test",
      size: "1024x1024",
    },
    userId,
  });
  return { adminId, email, task, userId };
}

it("bans, revokes sessions and cancels unclaimed jobs with exactly one refund", async () => {
  const { adminId, userId, task } = await fixture();
  await setManagedUserBan(env.DB, adminId, {
    banned: true,
    reason: "测试封禁",
    userId,
  });
  expect(await readManagedUser(env.DB, userId)).toMatchObject({
    banned: 1,
    banReason: "测试封禁",
    sessions: 0,
  });
  expect(
    await getDb().query.generations.findFirst({
      where: eq(generations.id, task.id),
    })
  ).toMatchObject({ errorCode: "admin_cancelled", status: "failed" });
  expect(await getBalance(userId)).toBe(10);
  await setManagedUserBan(env.DB, adminId, {
    banned: true,
    reason: "重复封禁",
    userId,
  });
  expect(await getBalance(userId)).toBe(10);
  expect(
    await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM credit_entry WHERE user_id=? AND reason='refund'"
    )
      .bind(userId)
      .first<number>("n")
  ).toBe(1);
});

it("blocks session and generation races at the database and permits access after unban", async () => {
  const { adminId, userId } = await fixture();
  await setManagedUserBan(env.DB, adminId, {
    banned: true,
    reason: "测试封禁",
    userId,
  });
  const insertSession = () =>
    getDb()
      .insert(sessions)
      .values({
        expiresAt: new Date(Date.now() + 60_000),
        id: crypto.randomUUID(),
        token: crypto.randomUUID(),
        userId,
      });
  await expect(insertSession()).rejects.toThrow();
  const generate = () =>
    startGeneration({
      idempotencyKey: crypto.randomUUID(),
      request: {
        model: "mock-art",
        prompt: "Synthetic test",
        size: "1024x1024",
      },
      userId,
    });
  await expect(generate()).rejects.toThrow("封禁");
  expect(await getBalance(userId)).toBe(10);
  await setManagedUserBan(env.DB, adminId, {
    banned: false,
    reason: "恢复使用",
    userId,
  });
  expect(await readManagedUser(env.DB, userId)).toMatchObject({
    banned: 0,
    bannedAt: null,
    banReason: null,
  });
  await expect(insertSession()).resolves.toBeDefined();
  await expect(generate()).resolves.toMatchObject({ status: "pending" });
});

it("leaves claimed jobs to settle and refuses to delete while a job is active", async () => {
  const { adminId, userId, email, task } = await fixture();
  await getDb()
    .update(generations)
    .set({ mcpKey: "key-1", mcpPhase: "running" })
    .where(eq(generations.id, task.id));
  await setManagedUserBan(env.DB, adminId, {
    banned: true,
    reason: "测试封禁",
    userId,
  });
  expect(
    await getDb().query.generations.findFirst({
      where: eq(generations.id, task.id),
    })
  ).toMatchObject({ refundedAt: null, status: "pending" });
  expect(await getBalance(userId)).toBe(8);
  await expect(
    deleteManagedUser(env.DB, adminId, { email, userId })
  ).rejects.toThrow("进行中");
  expect(
    await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM admin_audit_log WHERE action='user.deleted'"
    ).first<number>("n")
  ).toBe(0);
});

it("protects admin accounts and self from destructive user controls", async () => {
  const { adminId, userId, email } = await fixture();
  await Promise.all(
    [adminId, userId].map(async (target) => {
      const actor = target === userId ? userId : adminId;
      await expect(
        setManagedUserBan(env.DB, actor, {
          banned: true,
          reason: "不能封禁",
          userId: target,
        })
      ).rejects.toThrow("受保护");
      await expect(
        revokeManagedUserSessions(env.DB, actor, target)
      ).rejects.toThrow("受保护");
      await expect(
        deleteManagedUser(env.DB, actor, { email, userId: target })
      ).rejects.toThrow("受保护");
    })
  );
});

it("rolls back the ban, session removal and refund if the audit cannot persist", async () => {
  const { userId, task } = await fixture();
  await expect(
    setManagedUserBan(env.DB, "nonexistent-actor", {
      banned: true,
      reason: "审计失败",
      userId,
    })
  ).rejects.toThrow();
  expect(await readManagedUser(env.DB, userId)).toMatchObject({
    banned: 0,
    sessions: 2,
  });
  expect(await getBalance(userId)).toBe(8);
  expect(
    await getDb().query.generations.findFirst({
      where: eq(generations.id, task.id),
    })
  ).toMatchObject({ status: "pending" });
});

it("revokes all sessions without banning or cancelling jobs", async () => {
  const { adminId, userId, task } = await fixture();
  await revokeManagedUserSessions(env.DB, adminId, userId);
  expect(await readManagedUser(env.DB, userId)).toMatchObject({
    banned: 0,
    sessions: 0,
  });
  expect(
    await getDb().query.generations.findFirst({
      where: eq(generations.id, task.id),
    })
  ).toMatchObject({ status: "pending" });
});

it("requires email confirmation, cascades deletion, preserves audit and cleans orphan images", async () => {
  const { adminId, userId, email, task } = await fixture();
  const key = `generations/${userId}/${task.id}.png`;
  await getDb()
    .update(generations)
    .set({ completedAt: new Date(), objectKey: key, status: "succeeded" })
    .where(eq(generations.id, task.id));
  await getDb().insert(accounts).values({
    accountId: userId,
    id: crypto.randomUUID(),
    password: "synthetic-hash",
    providerId: "credential",
    userId,
  });
  await env.BUCKET.put(key, "image");
  await reserveImage(env.DB, { bytes: 5, id: task.id, key }, 100);
  await expect(
    deleteManagedUser(env.DB, adminId, { email: "wrong@example.test", userId })
  ).rejects.toThrow("邮箱");
  expect(await readManagedUser(env.DB, userId)).not.toBeNull();
  await deleteManagedUser(env.DB, adminId, {
    email: email.toUpperCase(),
    userId,
  });
  expect(await readManagedUser(env.DB, userId)).toBeNull();
  const counts = await env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM session WHERE user_id=?1) AS sessions,
    (SELECT COUNT(*) FROM account WHERE user_id=?1) AS accounts,
    (SELECT COUNT(*) FROM generation WHERE user_id=?1) AS tasks,
    (SELECT COUNT(*) FROM credit_entry WHERE user_id=?1) AS entries,
    (SELECT COUNT(*) FROM admin_audit_log WHERE target_id=?1 AND action='user.deleted') AS audit`)
    .bind(userId)
    .first();
  expect(counts).toEqual({
    accounts: 0,
    audit: 1,
    entries: 0,
    sessions: 0,
    tasks: 0,
  });
  expect(await sweepExpiredImages()).toBe(1);
  expect(await env.BUCKET.head(key)).toBeNull();
  expect(
    await env.DB.prepare(
      "SELECT used_bytes FROM image_storage WHERE id=1"
    ).first<number>("used_bytes")
  ).toBe(0);
});
