import { and, desc, eq, sql } from "drizzle-orm";

import type { BatchStatement } from "@/db";
import { getDb, runBatch } from "@/db";
import type { CREDIT_REASON } from "@/db/schema";
import { creditAccounts, creditEntries, generations } from "@/db/schema";
import { ConflictError } from "@/lib/errors";
import { createId } from "@/lib/ids";

export type CreditReason = (typeof CREDIT_REASON)[number];

export const DAILY_CHECK_IN_CREDITS = 10;
export const DAILY_CHECK_IN_REF_TYPE = "daily-check-in" as const;
const beijingDate = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "Asia/Shanghai",
  year: "numeric",
});

export type LedgerEntryInput = {
  /** Positive adds credits, negative spends them. Never zero. */
  delta: number;
  idrValue?: number;
  note?: string;
  reason: CreditReason;
  refId: string;
  refType: string;
  userId: string;
};

/**
 * Creates the balance row if it is missing.
 *
 * Every spend batch begins with this. Without it a decrement against a missing
 * row would match nothing and succeed quietly, which is the exact failure the
 * batch comment in `src/db/index.ts` warns about — the CHECK can only guard a
 * row that exists.
 */
export function ensureAccountStatement(userId: string): BatchStatement {
  return getDb()
    .insert(creditAccounts)
    .values({ balance: 0, userId })
    .onConflictDoNothing();
}

/**
 * The two statements that move credits: the append-only entry, then the
 * balance cache. Both belong to one batch, so the ledger and the balance can
 * never disagree.
 *
 * A repeat of the same (refType, refId, reason) violates the unique index and
 * aborts the whole batch. That is what makes a replayed webhook and a double
 * refund harmless.
 */
export function ledgerStatements(input: LedgerEntryInput): BatchStatement[] {
  const db = getDb();

  return [
    db.insert(creditEntries).values({
      delta: input.delta,
      id: createId(),
      idrValue: input.idrValue ?? null,
      note: input.note ?? null,
      reason: input.reason,
      refId: input.refId,
      refType: input.refType,
      userId: input.userId,
    }),
    db
      .update(creditAccounts)
      .set({
        // Written as SQL rather than a read-then-write, so two concurrent
        // spends cannot both read the same balance and both succeed.
        balance: sql`${creditAccounts.balance} + ${input.delta}`,
        updatedAt: new Date(),
      })
      .where(eq(creditAccounts.userId, input.userId)),
  ];
}

export async function getBalance(userId: string) {
  const row = await getDb().query.creditAccounts.findFirst({
    where: eq(creditAccounts.userId, userId),
  });

  return row?.balance ?? 0;
}

function dailyCheckInRef(userId: string, now: number) {
  return JSON.stringify([userId, beijingDate.format(now)]);
}

function findDailyCheckIn(userId: string, refId: string) {
  return getDb().query.creditEntries.findFirst({
    columns: { id: true },
    where: and(
      eq(creditEntries.refType, DAILY_CHECK_IN_REF_TYPE),
      eq(creditEntries.refId, refId),
      eq(creditEntries.reason, "grant"),
      eq(creditEntries.userId, userId)
    ),
  });
}

export async function hasDailyCheckIn(userId: string, now = Date.now()) {
  return Boolean(await findDailyCheckIn(userId, dailyCheckInRef(userId, now)));
}

export async function grantDailyCheckIn(userId: string, now = Date.now()) {
  const refId = dailyCheckInRef(userId, now);
  if (await findDailyCheckIn(userId, refId)) {
    return false;
  }

  try {
    await runBatch([
      ensureAccountStatement(userId),
      ...ledgerStatements({
        delta: DAILY_CHECK_IN_CREDITS,
        note: "每日签到",
        reason: "grant",
        refId,
        refType: DAILY_CHECK_IN_REF_TYPE,
        userId,
      }),
    ]);
    return true;
  } catch (error) {
    // The ledger's unique index rolls back the balance update on a replay.
    if (await findDailyCheckIn(userId, refId)) {
      return false;
    }
    throw error;
  }
}

export function listEntries(userId: string, limit = 50) {
  return getDb()
    .select({ entry: creditEntries, generationStatus: generations.status })
    .from(creditEntries)
    .leftJoin(
      generations,
      and(
        eq(creditEntries.refType, "generation"),
        eq(creditEntries.refId, generations.id),
        eq(creditEntries.userId, generations.userId)
      )
    )
    .where(eq(creditEntries.userId, userId))
    .orderBy(desc(creditEntries.createdAt))
    .limit(limit);
}

/**
 * An operator moving credits by hand, from the admin. It is a normal ledger
 * entry with a reason, never an UPDATE on the balance, so support decisions
 * stay auditable.
 */
export async function adjustCredits(input: {
  actorUserId: string;
  credits: number;
  note: string;
  requestId: string;
  userId: string;
}) {
  const refId = JSON.stringify([input.actorUserId, input.requestId]);
  const db = getDb();
  const existing = await db.query.creditEntries.findFirst({
    where: and(
      eq(creditEntries.refType, "manual"),
      eq(creditEntries.refId, refId),
      eq(creditEntries.reason, "adjustment")
    ),
  });

  function confirmReplay(entry: typeof existing) {
    if (!entry) {
      return false;
    }
    if (
      entry.userId !== input.userId ||
      entry.delta !== input.credits ||
      entry.note !== input.note
    ) {
      throw new ConflictError(
        "此请求编号已用于不同的积分调整，请刷新后重新提交。"
      );
    }
    return true;
  }

  if (confirmReplay(existing)) {
    return { applied: false };
  }

  try {
    await runBatch([
      ensureAccountStatement(input.userId),
      ...ledgerStatements({
        delta: input.credits,
        note: input.note,
        reason: "adjustment",
        refId,
        refType: "manual",
        userId: input.userId,
      }),
    ]);
    return { applied: true };
  } catch (error) {
    // A concurrent request with the same key may have committed between the
    // lookup and this batch. Treat only an exact payload match as a replay.
    const racedEntry = await db.query.creditEntries.findFirst({
      where: and(
        eq(creditEntries.refType, "manual"),
        eq(creditEntries.refId, refId),
        eq(creditEntries.reason, "adjustment")
      ),
    });
    if (confirmReplay(racedEntry)) {
      return { applied: false };
    }
    throw error;
  }
}
