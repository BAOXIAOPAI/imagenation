import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { createBatch, exportBatch, redeemCard, voidCard } from "@/lib/cards";
import { getBalance } from "@/lib/credits";

const VOID_ERROR = /已作废/;
const HOUR_MS = 3_600_000;
const CSV_HEADER = "code,credits,mcp_pass_hours";

async function createUser() {
  const userId = crypto.randomUUID();
  await getDb()
    .insert(users)
    .values({ email: `${userId}@example.test`, id: userId, name: "Demo user" });
  return userId;
}

async function createPackage(credits: number, mcpPassHours: number) {
  const packageId = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO credit_package
    (id,name,display_price,credits,mcp_pass_hours,enabled,created_at)
    VALUES(?,?,?,?,?,1,?)`)
    .bind(packageId, "测试套餐", "¥9.90", credits, mcpPassHours, Date.now())
    .run();
  return packageId;
}

async function getCodes(batchId: string) {
  const csv = await exportBatch(batchId);
  return (
    csv
      ?.trim()
      .split("\r\n")
      .slice(1)
      .map((line) => line.split(",")) ?? []
  );
}

function getExpiry(userId: string) {
  return env.DB.prepare("SELECT mcp_access_expires_at FROM user WHERE id=?")
    .bind(userId)
    .first<number | null>("mcp_access_expires_at");
}

function getRedemption(batchId: string) {
  return env.DB.prepare(`SELECT redeemed_at AS redeemedAt,redeemed_by AS redeemedBy
    FROM redeem_code WHERE batch_id=? AND state='redeemed'`)
    .bind(batchId)
    .first<{ redeemedAt: number; redeemedBy: string }>();
}

async function getRedemptionEntries(userId: string) {
  const { results } = await env.DB.prepare(`SELECT delta,ref_id AS refId
    FROM credit_entry WHERE user_id=? AND ref_type='redeem' ORDER BY delta`)
    .bind(userId)
    .all<{ delta: number; refId: string }>();
  return results;
}

it("exports only live cards and grants each card's saved credit value exactly once", async () => {
  const packageId = await createPackage(20, 0);
  const userId = await createUser();
  const batchId = await createBatch(packageId, 2);
  await env.DB.prepare(
    "UPDATE credit_package SET credits=100,mcp_pass_hours=48 WHERE id=?"
  )
    .bind(packageId)
    .run();
  const rows = await getCodes(batchId);
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.slice(1))).toEqual([
    ["20", "0"],
    ["20", "0"],
  ]);
  const codes = rows.map(([code]) => code);
  const results = await Promise.allSettled([
    redeemCard(userId, codes[0]),
    redeemCard(userId, codes[0].toLowerCase()),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toEqual([
    {
      status: "fulfilled",
      value: {
        balance: 20,
        credits: 20,
        mcpAccessExpiresAt: null,
        mcpPassHours: 0,
      },
    },
  ]);
  expect(await getBalance(userId)).toBe(20);
  expect(await getRedemptionEntries(userId)).toEqual([
    { delta: 20, refId: expect.any(String) },
  ]);
  const unused = await env.DB.prepare(
    "SELECT id FROM redeem_code WHERE batch_id=? AND state='unused'"
  )
    .bind(batchId)
    .first<string>("id");
  expect(unused).toBeTruthy();
  await env.DB.prepare("UPDATE user SET banned=1 WHERE id=?")
    .bind(userId)
    .run();
  await expect(redeemCard(userId, codes[1])).rejects.toThrow();
  expect(await getBalance(userId)).toBe(20);
  expect(await voidCard(unused ?? "")).toBe(true);
  await env.DB.prepare("UPDATE user SET banned=0 WHERE id=?")
    .bind(userId)
    .run();
  await expect(redeemCard(userId, codes[1])).rejects.toThrow(VOID_ERROR);
  expect(await exportBatch(batchId)).toBe(`${CSV_HEADER}\r\n`);
});

it("redeems a pure pass once without creating a credit account or zero-value ledger entry", async () => {
  const userId = await createUser();
  const packageId = await createPackage(0, 24);
  const batchId = await createBatch(packageId, 1);
  const [[code, credits, hours]] = await getCodes(batchId);
  expect([credits, hours]).toEqual(["0", "24"]);
  const results = await Promise.allSettled([
    redeemCard(userId, ` ${code.toLowerCase()} `),
    redeemCard(userId, code),
  ]);
  const redeemed = await getRedemption(batchId);
  expect(redeemed).not.toBeNull();
  const expiresAt = (redeemed?.redeemedAt ?? 0) + 24 * HOUR_MS;
  expect(results.filter((result) => result.status === "fulfilled")).toEqual([
    {
      status: "fulfilled",
      value: {
        balance: 0,
        credits: 0,
        mcpAccessExpiresAt: expiresAt,
        mcpPassHours: 24,
      },
    },
  ]);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(
    1
  );
  expect(await getExpiry(userId)).toBe(expiresAt);
  expect(
    await env.DB.prepare("SELECT user_id FROM credit_account WHERE user_id=?")
      .bind(userId)
      .first()
  ).toBeNull();
  expect(await getRedemptionEntries(userId)).toEqual([]);
  expect(await exportBatch(batchId)).toBe(`${CSV_HEADER}\r\n`);
});

it("grants a mixed card to only one of two users racing for the same code", async () => {
  const owners = [await createUser(), await createUser()];
  const packageId = await createPackage(12, 24);
  const batchId = await createBatch(packageId, 1);
  const [[code]] = await getCodes(batchId);
  const results = await Promise.allSettled(
    owners.map((userId) => redeemCard(userId, code))
  );
  expect(
    results.filter((result) => result.status === "fulfilled")
  ).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(
    1
  );
  const redeemed = await getRedemption(batchId);
  expect(redeemed).not.toBeNull();
  const winnerIndex = results.findIndex(
    (result) => result.status === "fulfilled"
  );
  expect(redeemed?.redeemedBy).toBe(owners[winnerIndex]);
  const states = await Promise.all(
    owners.map(async (userId) => ({
      balance: await getBalance(userId),
      entries: await getRedemptionEntries(userId),
      expiresAt: await getExpiry(userId),
    }))
  );
  for (const [index, state] of states.entries()) {
    const won = index === winnerIndex;
    expect(state.balance).toBe(won ? 12 : 0);
    expect(state.expiresAt).toBe(
      won ? (redeemed?.redeemedAt ?? 0) + 24 * HOUR_MS : null
    );
    expect(state.entries).toHaveLength(won ? 1 : 0);
  }
});

it("snapshots both benefits and extends an active pass from its existing expiry", async () => {
  const userId = await createUser();
  const oldExpiry = Date.now() + 48 * HOUR_MS;
  await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
    .bind(oldExpiry, userId)
    .run();
  const packageId = await createPackage(15, 24);
  const batchId = await createBatch(packageId, 1);
  await env.DB.prepare(
    "UPDATE credit_package SET credits=0,mcp_pass_hours=72 WHERE id=?"
  )
    .bind(packageId)
    .run();
  const [[code, credits, hours]] = await getCodes(batchId);
  expect([credits, hours]).toEqual(["15", "24"]);
  expect(await redeemCard(userId, code)).toEqual({
    balance: 15,
    credits: 15,
    mcpAccessExpiresAt: oldExpiry + 24 * HOUR_MS,
    mcpPassHours: 24,
  });
  expect(await getExpiry(userId)).toBe(oldExpiry + 24 * HOUR_MS);
  expect(await getRedemptionEntries(userId)).toEqual([
    { delta: 15, refId: expect.any(String) },
  ]);
  const laterBatch = await createBatch(packageId, 1);
  const [[laterCode, laterCredits, laterHours]] = await getCodes(laterBatch);
  expect([laterCredits, laterHours]).toEqual(["0", "72"]);
  expect(await redeemCard(userId, laterCode)).toEqual({
    balance: 15,
    credits: 0,
    mcpAccessExpiresAt: oldExpiry + 96 * HOUR_MS,
    mcpPassHours: 72,
  });
  expect(await getRedemptionEntries(userId)).toHaveLength(1);
});

it("restarts an expired pass at redemption time and stacks subsequent cards", async () => {
  const userId = await createUser();
  await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
    .bind(Date.now() - 48 * HOUR_MS, userId)
    .run();
  const packageId = await createPackage(0, 24);
  const firstBatch = await createBatch(packageId, 1);
  const secondBatch = await createBatch(packageId, 1);
  const [[firstCode]] = await getCodes(firstBatch);
  const [[secondCode]] = await getCodes(secondBatch);
  const firstReceipt = await redeemCard(userId, firstCode);
  const redeemed = await getRedemption(firstBatch);
  expect(redeemed).not.toBeNull();
  const firstExpiry = (redeemed?.redeemedAt ?? 0) + 24 * HOUR_MS;
  expect(firstReceipt).toEqual({
    balance: 0,
    credits: 0,
    mcpAccessExpiresAt: firstExpiry,
    mcpPassHours: 24,
  });
  expect(await redeemCard(userId, secondCode)).toEqual({
    balance: 0,
    credits: 0,
    mcpAccessExpiresAt: firstExpiry + 24 * HOUR_MS,
    mcpPassHours: 24,
  });
  expect(await getExpiry(userId)).toBe(firstExpiry + 24 * HOUR_MS);
  expect(await getRedemptionEntries(userId)).toEqual([]);
});

it("adds both mixed-card benefits atomically when different codes redeem concurrently", async () => {
  const userId = await createUser();
  const oldExpiry = Date.now() + 48 * HOUR_MS;
  await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
    .bind(oldExpiry, userId)
    .run();
  const packageId = await createPackage(12, 24);
  const batchId = await createBatch(packageId, 2);
  const rows = await getCodes(batchId);
  const results = await Promise.all(
    rows.map(([code]) => redeemCard(userId, code))
  );
  expect(results.sort((left, right) => left.balance - right.balance)).toEqual([
    {
      balance: 12,
      credits: 12,
      mcpAccessExpiresAt: oldExpiry + 24 * HOUR_MS,
      mcpPassHours: 24,
    },
    {
      balance: 24,
      credits: 12,
      mcpAccessExpiresAt: oldExpiry + 48 * HOUR_MS,
      mcpPassHours: 24,
    },
  ]);
  expect(await getBalance(userId)).toBe(24);
  expect(await getExpiry(userId)).toBe(oldExpiry + 48 * HOUR_MS);
  const entries = await getRedemptionEntries(userId);
  expect(entries.map((entry) => entry.delta)).toEqual([12, 12]);
  expect(new Set(entries.map((entry) => entry.refId)).size).toBe(2);
  await expect(redeemCard(userId, rows[0][0])).rejects.toThrow(VOID_ERROR);
  expect(await getExpiry(userId)).toBe(oldExpiry + 48 * HOUR_MS);
  expect(await getRedemptionEntries(userId)).toHaveLength(2);
});

it.each(["active", "expired"])(
  "preserves an %s pass when redeeming credits only",
  async (state) => {
    const userId = await createUser();
    const oldExpiry = Date.now() + (state === "active" ? 24 : -24) * HOUR_MS;
    await env.DB.prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(oldExpiry, userId)
      .run();
    const packageId = await createPackage(10, 0);
    const batchId = await createBatch(packageId, 1);
    const [[code]] = await getCodes(batchId);
    expect(await redeemCard(userId, code)).toEqual({
      balance: 10,
      credits: 10,
      mcpAccessExpiresAt: oldExpiry,
      mcpPassHours: 0,
    });
    expect(await getExpiry(userId)).toBe(oldExpiry);
  }
);
