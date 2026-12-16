import { beforeEach, describe, expect, it } from "vitest";

import { getDb, runBatch } from "@/db";
import { users } from "@/db/schema";
import {
  adjustCredits,
  ensureAccountStatement,
  grantDailyCheckIn,
  hasDailyCheckIn,
  ledgerStatements,
} from "@/lib/credits";
import { createId } from "@/lib/ids";

async function createUser(balance: number) {
  const id = createId();

  await getDb()
    .insert(users)
    .values({
      email: `${id}@example.test`,
      id,
      name: "Test person",
    });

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

function spend(userId: string, credits: number, refId: string) {
  return runBatch([
    ensureAccountStatement(userId),
    ...ledgerStatements({
      delta: -credits,
      reason: "spend",
      refId,
      refType: "generation",
      userId,
    }),
  ]);
}

async function readState(userId: string) {
  const db = getDb();
  const account = await db.query.creditAccounts.findFirst({
    where: (row, { eq }) => eq(row.userId, userId),
  });
  const entries = await db.query.creditEntries.findMany({
    where: (row, { eq }) => eq(row.userId, userId),
  });

  return {
    balance: account?.balance ?? 0,
    ledgerSum: entries.reduce((total, entry) => total + entry.delta, 0),
  };
}

describe("the credit ledger", () => {
  let userId: string;

  beforeEach(async () => {
    userId = await createUser(5);
  });

  it("credits concurrent check-ins only once per account and day", async () => {
    const now = Date.parse("2026-11-23T08:00:00Z");
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () => grantDailyCheckIn(userId, now))
    );

    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect(await hasDailyCheckIn(userId, now)).toBe(true);
    expect(await readState(userId)).toEqual({ balance: 15, ledgerSum: 15 });
  });

  it("starts a new check-in day at Beijing midnight", async () => {
    const before = Date.parse("2026-11-23T15:59:59.999Z");
    const after = before + 1;
    const anotherUser = await createUser(5);

    expect(await grantDailyCheckIn(userId, before)).toBe(true);
    expect(await hasDailyCheckIn(userId, after)).toBe(false);
    expect(await grantDailyCheckIn(userId, after)).toBe(true);
    expect(await grantDailyCheckIn(anotherUser, after)).toBe(true);
    expect(await readState(userId)).toEqual({ balance: 25, ledgerSum: 25 });
    expect(await readState(anotherUser)).toEqual({
      balance: 15,
      ledgerSum: 15,
    });
  });

  it("refuses to let concurrent spends take the balance below zero", async () => {
    // Five simultaneous two-credit spends against a five-credit balance. At
    // most two can succeed. The guard is the CHECK constraint, not the
    // application: a read-then-write would let all five read the same balance.
    const attempts = await Promise.allSettled(
      Array.from({ length: 5 }, (_, index) =>
        spend(userId, 2, `generation-${index}`)
      )
    );

    const succeeded = attempts.filter(
      (attempt) => attempt.status === "fulfilled"
    ).length;
    const state = await readState(userId);

    expect(succeeded).toBeLessThanOrEqual(2);
    expect(state.balance).toBeGreaterThanOrEqual(0);
    expect(state.balance).toBe(5 - succeeded * 2);
    // The cache and the append-only ledger must never disagree.
    expect(state.ledgerSum).toBe(state.balance);
  });

  it("refuses a second entry for the same reference and reason", async () => {
    await spend(userId, 2, "generation-a");

    await expect(spend(userId, 2, "generation-a")).rejects.toThrow();

    const state = await readState(userId);

    expect(state.balance).toBe(3);
    expect(state.ledgerSum).toBe(3);
  });

  it("allows a refund of a spend it already recorded", async () => {
    await spend(userId, 2, "generation-b");

    await runBatch(
      ledgerStatements({
        delta: 2,
        reason: "refund",
        refId: "generation-b",
        refType: "generation",
        userId,
      })
    );

    const state = await readState(userId);

    expect(state.balance).toBe(5);
    expect(state.ledgerSum).toBe(5);
  });

  it("never rewrites an entry, so history survives a refund", async () => {
    await spend(userId, 2, "generation-c");
    await runBatch(
      ledgerStatements({
        delta: 2,
        reason: "refund",
        refId: "generation-c",
        refType: "generation",
        userId,
      })
    );

    const entries = await getDb().query.creditEntries.findMany({
      where: (row, { eq }) => eq(row.userId, userId),
    });

    expect(entries).toHaveLength(3);
    expect(entries.map((entry) => entry.reason).sort()).toEqual([
      "grant",
      "refund",
      "spend",
    ]);
  });
});

describe("the balance guard", () => {
  it("cannot be bypassed by spending against an account that does not exist", async () => {
    const ghost = createId();

    // The account row is created by the same batch, so the decrement always
    // has a row to hit and the CHECK always applies. A bare UPDATE would match
    // nothing and succeed silently.
    await expect(
      runBatch([
        ensureAccountStatement(ghost),
        ...ledgerStatements({
          delta: -2,
          reason: "spend",
          refId: "generation-ghost",
          refType: "generation",
          userId: ghost,
        }),
      ])
    ).rejects.toThrow();

    const account = await getDb().query.creditAccounts.findFirst({
      where: (row, { eq }) => eq(row.userId, ghost),
    });

    expect(account).toBeUndefined();
  });
});

describe("account isolation", () => {
  it("keeps one account's spending off another's balance", async () => {
    const first = await createUser(4);
    const second = await createUser(4);

    await spend(first, 4, "generation-first");

    expect((await readState(first)).balance).toBe(0);
    expect((await readState(second)).balance).toBe(4);
  });
});

describe("administrator credit adjustments", () => {
  it("records a selected user's additions and deductions in the ledger", async () => {
    const selected = await createUser(5);
    const other = await createUser(4);

    await adjustCredits({
      actorUserId: "admin-one",
      credits: 12,
      note: "后台测试加分",
      requestId: crypto.randomUUID(),
      userId: selected,
    });
    expect(await readState(selected)).toEqual({ balance: 17, ledgerSum: 17 });
    expect(await readState(other)).toEqual({ balance: 4, ledgerSum: 4 });

    const entry = await getDb().query.creditEntries.findFirst({
      where: (row, { and, eq }) =>
        and(eq(row.userId, selected), eq(row.reason, "adjustment")),
    });
    expect(entry).toMatchObject({
      delta: 12,
      note: "后台测试加分",
      refType: "manual",
    });

    await adjustCredits({
      actorUserId: "admin-one",
      credits: -3,
      note: "后台测试回滚",
      requestId: crypto.randomUUID(),
      userId: selected,
    });
    expect(await readState(selected)).toEqual({ balance: 14, ledgerSum: 14 });
  });

  it("rolls back an adjustment that would make the selected balance negative", async () => {
    const selected = await createUser(2);

    await expect(
      adjustCredits({
        actorUserId: "admin-one",
        credits: -3,
        note: "后台测试扣分",
        requestId: crypto.randomUUID(),
        userId: selected,
      })
    ).rejects.toThrow();
    expect(await readState(selected)).toEqual({ balance: 2, ledgerSum: 2 });
  });

  it("applies concurrent retries with the same actor and request id only once", async () => {
    const selected = await createUser(5);
    const request = {
      actorUserId: "admin-one",
      credits: 12,
      note: "同一请求重试",
      requestId: crypto.randomUUID(),
      userId: selected,
    };

    const results = await Promise.all([
      adjustCredits(request),
      adjustCredits(request),
    ]);
    const entries = await getDb().query.creditEntries.findMany({
      where: (row, { and, eq }) =>
        and(eq(row.userId, selected), eq(row.reason, "adjustment")),
    });

    expect(results.map((result) => result.applied).sort()).toEqual([
      false,
      true,
    ]);
    expect(entries).toHaveLength(1);
    expect(await readState(selected)).toEqual({ balance: 17, ledgerSum: 17 });
  });

  it("accepts an exact replay but rejects reuse with a different payload", async () => {
    const selected = await createUser(5);
    const other = await createUser(4);
    const requestId = crypto.randomUUID();
    const request = {
      actorUserId: "admin-one",
      credits: 3,
      note: "精确重试",
      requestId,
      userId: selected,
    };

    expect(await adjustCredits(request)).toEqual({ applied: true });
    expect(await adjustCredits(request)).toEqual({ applied: false });
    await expect(adjustCredits({ ...request, credits: 4 })).rejects.toThrow(
      "此请求编号已用于不同的积分调整"
    );
    await expect(
      adjustCredits({ ...request, note: "其他调整" })
    ).rejects.toThrow("此请求编号已用于不同的积分调整");
    await expect(adjustCredits({ ...request, userId: other })).rejects.toThrow(
      "此请求编号已用于不同的积分调整"
    );

    expect(await readState(selected)).toEqual({ balance: 8, ledgerSum: 8 });
    expect(await readState(other)).toEqual({ balance: 4, ledgerSum: 4 });
  });

  it("scopes identical request ids to the administrator who made the change", async () => {
    const selected = await createUser(5);
    const requestId = crypto.randomUUID();

    await adjustCredits({
      actorUserId: "admin-one",
      credits: 2,
      note: "不同管理员",
      requestId,
      userId: selected,
    });
    await adjustCredits({
      actorUserId: "admin-two",
      credits: 2,
      note: "不同管理员",
      requestId,
      userId: selected,
    });

    expect(await readState(selected)).toEqual({ balance: 9, ledgerSum: 9 });
  });
});
