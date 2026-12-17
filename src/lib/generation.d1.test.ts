import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDb, runBatch } from "@/db";
import { mcpApiKeys, users } from "@/db/schema";
import { setManagedUserBan } from "@/lib/admin-users";
import { IMAGE_RETENTION_MS } from "@/lib/catalog";
import {
  ensureAccountStatement,
  getBalance,
  ledgerStatements,
} from "@/lib/credits";
import { startGeneration, startMcpGenerations } from "@/lib/generation";
import { createId } from "@/lib/ids";
import { getMcpQuotaSummary, mcpDayKey } from "@/lib/mcp-access";
import { sweepExpiredImages } from "@/lib/scheduled";
import { availableModels } from "@/lib/scheduler";
import { claimQueuedTask } from "@/mcp/scheduler";

const REUSED_REQUEST_ERROR = /其他参数/;
const PENDING_TASK_ERROR = /已有一个/;
const BALANCE_ERROR = /积分不足/;
const INVALID_MODEL_ERROR = /不可用/;

vi.mock("@/lib/mcp-access", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/mcp-access")>();
  return {
    ...original,
    getMcpQuotaSummary: vi.fn(original.getMcpQuotaSummary),
  };
});

vi.mock("@/lib/scheduler", () => ({
  availableModels: vi.fn(async () => [
    { cost: 2, id: "mock-art", label: "演示", sizes: ["1024x1024"] },
  ]),
}));

async function summarize(...args: Parameters<typeof getMcpQuotaSummary>) {
  const original =
    await vi.importActual<typeof import("@/lib/mcp-access")>(
      "@/lib/mcp-access"
    );
  return original.getMcpQuotaSummary(...args);
}

async function fundedUser(balance: number) {
  const id = createId();
  await getDb()
    .insert(users)
    .values({ email: `${id}@example.test`, id, name: "Test person" });
  await runBatch([
    ensureAccountStatement(id),
    ...ledgerStatements({
      delta: balance,
      reason: "grant",
      refId: id,
      refType: "signup",
      userId: id,
    }),
  ]);
  return id;
}

const request = {
  model: "mock-art",
  prompt: "A red apple on a grey backdrop",
  size: "1024x1024",
};

describe("account MCP admission and settlement", () => {
  let userId: string;
  let keyId: string;
  let idempotencyKey: string;
  const submit = (requests = [request], key = idempotencyKey) =>
    startMcpGenerations({ idempotencyKey: key, keyId, requests, userId });
  const quota = () =>
    env.DB.prepare(
      "SELECT day_key,used_count FROM mcp_daily_quota WHERE user_id=? ORDER BY day_key"
    )
      .bind(userId)
      .all<{ day_key: string; used_count: number }>()
      .then((r) => r.results);
  const counts = () =>
    env.DB.prepare(`SELECT (SELECT COUNT(*) FROM generation WHERE user_id=?1) AS jobs,
    (SELECT COUNT(*) FROM generation_request WHERE user_id=?1) AS requests,
    (SELECT COUNT(*) FROM credit_entry WHERE user_id=?1 AND reason='spend') AS spends,
    (SELECT COUNT(*) FROM credit_entry WHERE user_id=?1 AND reason='refund') AS refunds`)
      .bind(userId)
      .first();
  const settings = (enabled: number, pass: number, limit: number) =>
    env.DB.prepare(
      "UPDATE shop_settings SET mcp_enabled=?,mcp_require_pass=?,mcp_daily_limit=? WHERE id=1"
    )
      .bind(enabled, pass, limit)
      .run();
  const settle = (id: string, code: string | null) =>
    env.DB.prepare(
      "UPDATE generation SET status=?,completed_at=?,error_code=? WHERE id=? AND status='pending'"
    )
      .bind(code ? "failed" : "succeeded", Date.now(), code, id)
      .run();

  beforeEach(async () => {
    userId = await fundedUser(10);
    keyId = createId();
    idempotencyKey = createId();
    await getDb().insert(mcpApiKeys).values({
      createdAt: new Date(),
      id: keyId,
      keyHash: createId(),
      name: "Test",
      prefix: "test",
      userId,
    });
    await settings(1, 0, 50);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(getMcpQuotaSummary).mockReset();
  });

  it("admits an entire batch once, preserves order, and rejects changed replay parameters", async () => {
    await env.DB.prepare("UPDATE user SET role='admin' WHERE id=?")
      .bind(userId)
      .run();
    const inputs = [request, { ...request, prompt: "Second image" }];
    const [a, b] = await Promise.all([submit(inputs), submit(inputs)]);
    expect(a.map((r) => r.id)).toEqual(b.map((r) => r.id));
    expect(a.map((r) => [r.source, r.mcpBatchIndex, r.prompt])).toEqual([
      ["mcp", 0, inputs[0].prompt],
      ["mcp", 1, inputs[1].prompt],
    ]);
    await expect(submit()).rejects.toMatchObject({ status: 409 });
    await expect(submit([inputs[1], inputs[0]])).rejects.toMatchObject({
      status: 409,
    });
    await expect(submit(inputs, createId())).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      startGeneration({ idempotencyKey, request, userId })
    ).rejects.toMatchObject({ status: 409 });
    expect(await getBalance(userId)).toBe(6);
    expect(await quota()).toMatchObject([{ used_count: 2 }]);
    expect(await counts()).toEqual({
      jobs: 2,
      refunds: 0,
      requests: 2,
      spends: 2,
    });
    await Promise.all(a.map((r) => settle(r.id, null)));
    // Same account and external request key, distinct source namespaces.
    const web = await startGeneration({ idempotencyKey, request, userId });
    expect(web.source).toBe("web");
    expect((await submit(inputs)).map((r) => r.id)).toEqual(a.map((r) => r.id));
  });

  it("admits exactly the 50th ordinary image on the Beijing day and rejects the 51st", async () => {
    await settings(1, 0, 50);
    const dayKey = mcpDayKey();
    await env.DB.prepare("INSERT INTO mcp_daily_quota VALUES(?,?,49)")
      .bind(userId, dayKey)
      .run();
    const [fiftieth] = await submit();
    expect(await quota()).toEqual([{ day_key: dayKey, used_count: 50 }]);
    await settle(fiftieth.id, null);
    await expect(submit([request], createId())).rejects.toMatchObject({
      status: 429,
    });
    expect(await quota()).toEqual([{ day_key: dayKey, used_count: 50 }]);
    expect(await counts()).toMatchObject({ jobs: 1, requests: 1, spends: 1 });
  });

  it("counts pass-holder usage above 50, but requires a pass strictly after task creation", async () => {
    await settings(1, 0, 50);
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const dayKey = mcpDayKey(now);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO mcp_daily_quota VALUES(?,?,50)").bind(
        userId,
        dayKey
      ),
      env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?").bind(
        now + 60_000,
        userId
      ),
    ]);
    const [passTask] = await submit();
    expect(await quota()).toEqual([{ day_key: dayKey, used_count: 51 }]);
    await settle(passTask.id, null);
    await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(Date.now(), userId)
      .run();
    await expect(submit([request], createId())).rejects.toMatchObject({
      status: 429,
    });
    expect(await quota()).toEqual([{ day_key: dayKey, used_count: 51 }]);
    await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(Date.now() + 60_000, userId)
      .run();
    await expect(submit([request], createId())).resolves.toHaveLength(1);
  });

  it("rolls back every quota, job, request key and spend if any item cannot fit", async () => {
    await settings(1, 0, 1);
    await expect(submit([request, request])).rejects.toMatchObject({
      status: 429,
    });
    await settings(1, 0, 100);
    await env.DB.prepare("UPDATE credit_account SET balance=3 WHERE user_id=?")
      .bind(userId)
      .run();
    await expect(submit([request, request])).rejects.toMatchObject({
      status: 402,
    });
    await expect(
      submit([request, { ...request, model: "missing" }])
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      submit(Array.from({ length: 6 }, () => request))
    ).rejects.toMatchObject({
      status: 400,
    });
    await expect(submit([])).rejects.toMatchObject({ status: 400 });
    await expect(submit([request], "bad")).rejects.toMatchObject({
      status: 400,
    });
    expect(await counts()).toEqual({
      jobs: 0,
      refunds: 0,
      requests: 0,
      spends: 0,
    });
    expect(await quota()).toEqual([]);
    expect(await getBalance(userId)).toBe(3);
  });

  it.each(["customer", "admin", "zenshi"])(
    "charges full model cost to an active-pass %s and rejects a batch above the total balance",
    async (pool) => {
      await settings(1, 0, 0);
      await env.DB.prepare(
        "UPDATE user SET mcp_access_expires_at=?,role=?,user_pool=? WHERE id=?"
      )
        .bind(
          Date.now() + 60_000,
          pool === "admin" ? "admin" : "customer",
          pool === "zenshi" ? "zenshi" : "local",
          userId
        )
        .run();
      await env.DB.prepare(
        "UPDATE credit_account SET balance=3 WHERE user_id=?"
      )
        .bind(userId)
        .run();
      await expect(submit([request, request])).rejects.toMatchObject({
        status: 402,
      });
      expect(await counts()).toEqual({
        jobs: 0,
        refunds: 0,
        requests: 0,
        spends: 0,
      });
      expect(await quota()).toEqual([]);
      expect(await getBalance(userId)).toBe(3);
      const rows = await submit();
      expect(rows[0].creditCost).toBe(2);
      expect(await getBalance(userId)).toBe(1);
      // Replays precede fresh balance/quota checks, even at insufficient balance.
      expect((await submit()).map((row) => row.id)).toEqual(
        rows.map((row) => row.id)
      );
      expect(await counts()).toMatchObject({ jobs: 1, spends: 1 });
    }
  );

  it("keeps the balance CHECK authoritative when funds change after pass-holder preflight", async () => {
    await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(Date.now() + 60_000, userId)
      .run();
    vi.mocked(getMcpQuotaSummary).mockImplementationOnce(async (...args) => {
      const summary = await summarize(...args);
      await env.DB.prepare(
        "UPDATE credit_account SET balance=3 WHERE user_id=?"
      )
        .bind(userId)
        .run();
      return summary;
    });
    await expect(submit([request, request])).rejects.toMatchObject({
      status: 402,
    });
    expect(await counts()).toEqual({
      jobs: 0,
      refunds: 0,
      requests: 0,
      spends: 0,
    });
    expect(await quota()).toEqual([]);
    expect(await getBalance(userId)).toBe(3);
  });

  it("keeps the atomic daily quota guard authoritative after a stale preflight", async () => {
    vi.mocked(getMcpQuotaSummary).mockImplementationOnce(async (...args) => {
      const summary = await summarize(...args);
      await env.DB.prepare("INSERT INTO mcp_daily_quota VALUES(?,?,49)")
        .bind(userId, summary.dayKey)
        .run();
      return summary;
    });
    await expect(submit([request, request])).rejects.toMatchObject({
      status: 429,
    });
    expect(await counts()).toEqual({
      jobs: 0,
      refunds: 0,
      requests: 0,
      spends: 0,
    });
    expect(await quota()).toMatchObject([{ used_count: 49 }]);
    expect(await getBalance(userId)).toBe(10);
  });

  it("rechecks pass expiry in the admission transaction even after exempt preflight", async () => {
    await settings(1, 0, 0);
    await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(Date.now() + 60_000, userId)
      .run();
    vi.mocked(getMcpQuotaSummary).mockImplementationOnce(async (...args) => {
      const summary = await summarize(...args);
      await env.DB.prepare("UPDATE user SET mcp_access_expires_at=0 WHERE id=?")
        .bind(userId)
        .run();
      return summary;
    });
    await expect(submit()).rejects.toMatchObject({ status: 429 });
    expect(await counts()).toEqual({
      jobs: 0,
      refunds: 0,
      requests: 0,
      spends: 0,
    });
    expect(await quota()).toEqual([]);
  });

  it("only admits one competing pass-holder batch and retains the five-image batch cap", async () => {
    await settings(1, 0, 0);
    await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(Date.now() + 60_000, userId)
      .run();
    await expect(
      submit(Array.from({ length: 6 }, () => request))
    ).rejects.toMatchObject({ status: 400 });
    const attempts = await Promise.allSettled([
      submit([request, request]),
      submit([request, request], createId()),
    ]);
    expect(
      attempts.filter((attempt) => attempt.status === "fulfilled")
    ).toHaveLength(1);
    expect(
      attempts.filter((attempt) => attempt.status === "rejected")
    ).toHaveLength(1);
    expect(await getBalance(userId)).toBe(6);
    expect(await quota()).toMatchObject([{ used_count: 2 }]);
  });

  it("checks owner, expiry, channel and ordered reference mappings without R2 reservations", async () => {
    const { resolveReferences } = await import("@/mcp/references");
    const id = `ref_${createId()}`;
    await env.DB.prepare("INSERT INTO mcp_reference_upload VALUES(?,?,?,?,?,?)")
      .bind(
        id,
        userId,
        "up_fixture",
        "channel",
        Date.now() + 10_000,
        Date.now()
      )
      .run();
    expect(
      (await resolveReferences(env.DB, userId, [id, id], "channel")).images
    ).toEqual(["up_fixture", "up_fixture"]);
    await expect(
      resolveReferences(env.DB, await fundedUser(1), [id])
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      resolveReferences(env.DB, userId, [id], "other")
    ).rejects.toMatchObject({ status: 400 });
    await env.DB.prepare(
      "UPDATE mcp_reference_upload SET expires_at=0 WHERE id=?"
    )
      .bind(id)
      .run();
    await expect(resolveReferences(env.DB, userId, [id])).rejects.toMatchObject(
      { status: 400 }
    );
    expect(
      await env.DB.prepare("SELECT count(*) AS n FROM image_reservation").first(
        "n"
      )
    ).toBe(0);
  });
  it("requires an explicit setting when claiming a paid model", async () => {
    const [task] = await submit();
    expect(
      await claimQueuedTask(env.DB, task.id, "channel", Date.now(), false)
    ).toBe(false);
    await env.DB.prepare(
      "INSERT INTO model_settings(id,label,cost,enabled) VALUES(?,?,2,1)"
    )
      .bind(task.model, "fixture")
      .run();
    expect(
      await claimQueuedTask(env.DB, task.id, "channel", Date.now(), false)
    ).toBe(true);
  });
  it("replays a just-committed batch instead of reporting a stale preflight error", async () => {
    vi.mocked(getMcpQuotaSummary).mockImplementationOnce(async (...args) => {
      await submit();
      return { ...(await summarize(...args)), balance: 0 };
    });
    const rows = await submit();
    expect(rows).toHaveLength(1);
    expect(await getBalance(userId)).toBe(8);
    expect(await counts()).toMatchObject({ jobs: 1, spends: 1 });
  });

  it("only admits one competing batch and only claims the next member, once", async () => {
    const attempts = await Promise.allSettled([
      submit([request, request]),
      submit([request, request], createId()),
    ]);
    const fulfilled = attempts.filter((a) => a.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    const [first, second] = fulfilled[0].value;
    const claim = (id: string) =>
      claimQueuedTask(env.DB, id, "channel", Date.now());
    expect(await claim(second.id)).toBe(false);
    expect(
      (await Promise.all([claim(first.id), claim(first.id)])).sort()
    ).toEqual([false, true]);
    expect(await claim(second.id)).toBe(false);
    await settle(first.id, null);
    expect(await claim(second.id)).toBe(true);
    expect(await quota()).toMatchObject([{ used_count: 2 }]);
    expect(await getBalance(userId)).toBe(6);
  });

  it("fails closed for settings, passes, owner or a revocation between lookup and write", async () => {
    await settings(0, 0, 100);
    await expect(submit()).rejects.toMatchObject({ status: 403 });
    await settings(1, 1, 100);
    await expect(submit()).rejects.toMatchObject({ status: 403 });
    await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(Date.now() - 1, userId)
      .run();
    await expect(submit()).rejects.toMatchObject({ status: 403 });
    await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(Date.now() + 60_000, userId)
      .run();
    await expect(
      startMcpGenerations({
        idempotencyKey,
        keyId,
        requests: [request],
        userId: await fundedUser(10),
      })
    ).rejects.toMatchObject({ status: 403 });
    const catalog = await availableModels();
    vi.mocked(availableModels).mockImplementationOnce(async () => {
      await env.DB.prepare("UPDATE mcp_api_key SET revoked_at=? WHERE id=?")
        .bind(Date.now(), keyId)
        .run();
      return catalog;
    });
    await expect(submit()).rejects.toMatchObject({ status: 403 });
    expect(await quota()).toEqual([]);
    expect(await getBalance(userId)).toBe(10);
    await env.DB.prepare("UPDATE mcp_api_key SET revoked_at=NULL WHERE id=?")
      .bind(keyId)
      .run();
    await submit();
    await env.DB.prepare("UPDATE mcp_api_key SET revoked_at=? WHERE id=?")
      .bind(Date.now(), keyId)
      .run();
    await expect(submit()).rejects.toMatchObject({ status: 403 });
  });

  it("refunds a technical failure only once on its original Beijing day; moderation keeps both charges", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T15:59:59.999Z"));
    const [rejected, timeout] = await submit([request, request]);
    vi.setSystemTime(new Date("2026-12-04T16:00:00.000Z"));
    await settle(rejected.id, "moderation");
    await Promise.all([
      settle(timeout.id, "timeout"),
      settle(timeout.id, "timeout"),
    ]);
    const [next] = await submit([request], createId());
    await settle(next.id, null);
    expect(await quota()).toEqual([
      { day_key: "2026-12-04", used_count: 1 },
      { day_key: "2026-12-05", used_count: 1 },
    ]);
    expect(await getBalance(userId)).toBe(6);
    expect(await counts()).toEqual({
      jobs: 3,
      refunds: 1,
      requests: 3,
      spends: 3,
    });
  });

  it("cancels and refunds all unclaimed batch members on ban, preserving the running member", async () => {
    const [first] = await submit([request, request, request]);
    expect(await claimQueuedTask(env.DB, first.id, "channel", Date.now())).toBe(
      true
    );
    const operator = await fundedUser(10);
    await setManagedUserBan(env.DB, operator, {
      banned: true,
      reason: "Test",
      userId,
    });
    await setManagedUserBan(env.DB, operator, {
      banned: true,
      reason: "Test",
      userId,
    });
    expect(await counts()).toEqual({
      jobs: 3,
      refunds: 2,
      requests: 3,
      spends: 3,
    });
    expect(await quota()).toMatchObject([{ used_count: 1 }]);
    expect(await getBalance(userId)).toBe(8);
    await expect(submit([request, request, request])).rejects.toMatchObject({
      status: 403,
    });
    await settle(first.id, "upstream");
    expect(await quota()).toMatchObject([{ used_count: 0 }]);
    expect(await getBalance(userId)).toBe(10);
  });
});

describe("MCP generation accounting", () => {
  let userId: string;
  beforeEach(async () => {
    userId = await fundedUser(10);
  });

  it("reserves once when the same request races with itself", async () => {
    const input = { idempotencyKey: createId(), request, userId };
    const [first, second] = await Promise.all([
      startGeneration(input),
      startGeneration(input),
    ]);
    expect(first.id).toBe(second.id);
    expect(first.mcpPhase).toBe("queued");
    expect(await getBalance(userId)).toBe(8);
    await expect(
      startGeneration({
        ...input,
        request: { ...request, prompt: "Different" },
      })
    ).rejects.toThrow(REUSED_REQUEST_ERROR);
  });

  it("isolates request keys and limits task concurrency per account", async () => {
    const other = await fundedUser(10);
    const idempotencyKey = createId();
    await startGeneration({ idempotencyKey, request, userId });
    await expect(
      startGeneration({ idempotencyKey, request, userId: other })
    ).resolves.toMatchObject({ userId: other });
    await expect(
      startGeneration({ idempotencyKey: createId(), request, userId })
    ).rejects.toThrow(PENDING_TASK_ERROR);
    expect(await getBalance(userId)).toBe(8);
  });

  it("admits only one task when distinct requests race for the same account", async () => {
    const attempts = await Promise.allSettled(
      [createId(), createId()].map((idempotencyKey) =>
        startGeneration({ idempotencyKey, request, userId })
      )
    );

    expect(
      attempts.filter((attempt) => attempt.status === "fulfilled")
    ).toHaveLength(1);
    expect(
      attempts.filter((attempt) => attempt.status === "rejected")
    ).toHaveLength(1);
    expect(await getBalance(userId)).toBe(8);
    const pending = await getDb().query.generations.findMany({
      where: (row, { and, eq }) =>
        and(eq(row.userId, userId), eq(row.status, "pending")),
    });
    expect(pending).toHaveLength(1);
  });

  it("rolls back the queued row if the account cannot afford it", async () => {
    const poor = await fundedUser(1);
    await expect(
      startGeneration({ idempotencyKey: createId(), request, userId: poor })
    ).rejects.toThrow(BALANCE_ERROR);
    expect(await getBalance(poor)).toBe(1);
    expect(
      await getDb().query.generations.findFirst({
        where: (row, { eq }) => eq(row.userId, poor),
      })
    ).toBeUndefined();
  });

  it("rejects model-size combinations the upstream does not advertise", async () => {
    await expect(
      startGeneration({
        idempotencyKey: createId(),
        request: { ...request, size: "119x119" },
        userId,
      })
    ).rejects.toThrow(INVALID_MODEL_ERROR);
    expect(await getBalance(userId)).toBe(10);
  });

  it("applies only one refund on concurrent terminal updates", async () => {
    const task = await startGeneration({
      idempotencyKey: createId(),
      request,
      userId,
    });
    const markFailure = () =>
      env.DB.prepare(
        "UPDATE generation SET status='failed', refunded_at=?, error_message='failed' WHERE id=? AND status='pending'"
      )
        .bind(Date.now(), task.id)
        .run();
    await Promise.all([markFailure(), markFailure()]);
    expect(await getBalance(userId)).toBe(10);
    const { results } = await env.DB.prepare(
      "SELECT id FROM credit_entry WHERE reason='refund' AND ref_id=?"
    )
      .bind(task.id)
      .all();
    expect(results).toHaveLength(1);
  });

  it("deletes expired images and history while preserving settled credits", async () => {
    const task = await startGeneration({
      idempotencyKey: createId(),
      request,
      userId,
    });
    const objectKey = `generations/${userId}/${task.id}.png`;
    const now = Date.now();
    await env.BUCKET.put(objectKey, "image");
    await env.DB.prepare(
      "UPDATE generation SET status='succeeded', object_key=?, completed_at=? WHERE id=?"
    )
      .bind(objectKey, now - IMAGE_RETENTION_MS + 1000, task.id)
      .run();
    await sweepExpiredImages(now);
    expect(await env.BUCKET.head(objectKey)).not.toBeNull();
    await sweepExpiredImages(now + 1001);
    expect(await env.BUCKET.head(objectKey)).toBeNull();
    const row = await getDb().query.generations.findFirst({
      where: (generation, operators) => operators.eq(generation.id, task.id),
    });
    expect(row).toBeUndefined();
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM generation_request WHERE generation_id=?"
      )
        .bind(task.id)
        .first<number>("count")
    ).toBe(0);
    expect(await getBalance(userId)).toBe(8);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM credit_entry WHERE user_id=? AND reason='spend'"
      )
        .bind(userId)
        .first<number>("count")
    ).toBe(1);
  });

  it("cleans expired shared images and history after three days", async () => {
    expect(IMAGE_RETENTION_MS).toBe(3 * 24 * 60 * 60 * 1000);
    const task = await startGeneration({
      idempotencyKey: createId(),
      request,
      userId,
    });
    const objectKey = `generations/${userId}/${task.id}.png`;
    const now = Date.now();
    await env.BUCKET.put(objectKey, "shared image");
    await env.DB.prepare(
      "UPDATE generation SET status='succeeded', object_key=?, completed_at=?, share_token=? WHERE id=?"
    )
      .bind(
        objectKey,
        now - IMAGE_RETENTION_MS - 1000,
        "share-retention-test",
        task.id
      )
      .run();

    await sweepExpiredImages(now);
    expect(await env.BUCKET.head(objectKey)).toBeNull();
    const cleaned = await getDb().query.generations.findFirst({
      where: (generation, operators) => operators.eq(generation.id, task.id),
    });
    expect(cleaned).toBeUndefined();
  });

  it("enforces per-user daily_generation_limit across non-failed jobs", async () => {
    await env.DB.prepare("UPDATE user SET daily_generation_limit=2 WHERE id=?")
      .bind(userId)
      .run();

    const first = await startGeneration({
      idempotencyKey: createId(),
      request,
      userId,
    });
    await env.DB.prepare("UPDATE generation SET status='succeeded' WHERE id=?")
      .bind(first.id)
      .run();

    const failed = await startGeneration({
      idempotencyKey: createId(),
      request,
      userId,
    });
    await env.DB.prepare(
      "UPDATE generation SET status='failed', error_code='upstream' WHERE id=?"
    )
      .bind(failed.id)
      .run();

    const second = await startGeneration({
      idempotencyKey: createId(),
      request,
      userId,
    });
    await env.DB.prepare("UPDATE generation SET status='succeeded' WHERE id=?")
      .bind(second.id)
      .run();

    const balanceBefore = await getBalance(userId);
    await expect(
      startGeneration({
        idempotencyKey: createId(),
        request,
        userId,
      })
    ).rejects.toThrow("今日生图次数已达上限");
    expect(await getBalance(userId)).toBe(balanceBefore);
  });
});
