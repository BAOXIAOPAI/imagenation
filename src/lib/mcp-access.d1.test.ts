import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { hashToken } from "@/lib/ids";
import {
  authenticateMcpKey,
  extendMcpPassStatement,
  getMcpQuotaSummary,
  grantMcpPass,
  issueMcpKey,
  listMcpKeys,
  readMcpSettings,
  revokeMcpKey,
  updateMcpSettings,
} from "@/lib/mcp-access";

const db = env.DB;
const now = Date.parse("2026-11-30T15:59:59.999Z");
const day = 86_400_000;
const invalidKey = { code: "invalid_key", status: 401 };
const keyShape = /^imcp_[A-Za-z0-9_-]{43}$/;
const defaults = { dailyLimit: 50, enabled: true, requirePass: false };

async function member(role = "customer") {
  const id = crypto.randomUUID();
  await getDb()
    .insert(users)
    .values({ email: `${id}@example.test`, id, name: role, role });
  return id;
}

beforeEach(async () => {
  await db
    .prepare(
      "UPDATE shop_settings SET mcp_enabled=1,mcp_require_pass=0,mcp_daily_limit=50 WHERE id=1"
    )
    .run();
});

it("stores only a digest and identifying prefix and lists only the owner's named keys", async () => {
  const owner = await member();
  const other = await member();
  const one = await issueMcpKey(db, owner, " laptop ", now);
  const two = await issueMcpKey(db, owner, "desktop", now + 1);
  await issueMcpKey(db, other, "other", now);
  expect(one.secret).toMatch(keyShape);
  expect(one.secret).not.toBe(two.secret);
  expect(one.secret.startsWith(one.prefix)).toBe(true);
  expect(one.prefix.length).toBeLessThan(one.secret.length);
  const stored = await db
    .prepare("SELECT * FROM mcp_api_key WHERE id=?")
    .bind(one.id)
    .first();
  expect(stored).toMatchObject({
    key_hash: await hashToken(one.secret),
    name: "laptop",
    prefix: one.prefix,
  });
  expect(JSON.stringify(stored)).not.toContain(one.secret);
  const listed = await listMcpKeys(db, owner);
  expect(listed.map((key) => key.name)).toEqual(["desktop", "laptop"]);
  expect(listed[1]).toEqual({
    createdAt: now,
    id: one.id,
    name: "laptop",
    prefix: one.prefix,
    revokedAt: null,
  });
  await expect(issueMcpKey(db, owner, " ")).rejects.toThrow();
  await expect(issueMcpKey(db, owner, "x".repeat(81))).rejects.toThrow();
});

it("binds each credential to the URL account and revokes it without affecting siblings", async () => {
  const owner = await member();
  const other = await member();
  const admin = await member("admin");
  const [one, two] = await Promise.all([
    issueMcpKey(db, owner, "one"),
    issueMcpKey(db, owner, "two"),
  ]);
  await updateMcpSettings(db, admin, {
    ...defaults,
    enabled: true,
    requirePass: false,
  });
  await expect(authenticateMcpKey(db, owner, one.secret)).resolves.toEqual({
    keyId: one.id,
    userId: owner,
    userPool: "local",
  });
  await expect(authenticateMcpKey(db, other, one.secret)).rejects.toMatchObject(
    invalidKey
  );
  await expect(authenticateMcpKey(db, owner, null)).rejects.toMatchObject(
    invalidKey
  );
  await expect(authenticateMcpKey(db, owner, one.prefix)).rejects.toMatchObject(
    invalidKey
  );
  await expect(revokeMcpKey(db, other, one.id)).rejects.toThrow();
  await expect(
    authenticateMcpKey(db, owner, one.secret)
  ).resolves.toMatchObject({ keyId: one.id });
  await revokeMcpKey(db, owner, one.id, now);
  await expect(authenticateMcpKey(db, owner, one.secret)).rejects.toMatchObject(
    invalidKey
  );
  await expect(
    authenticateMcpKey(db, owner, two.secret)
  ).resolves.toMatchObject({ keyId: two.id });
  expect(await listMcpKeys(db, owner)).toContainEqual(
    expect.objectContaining({ id: one.id, revokedAt: now })
  );
});

it("enforces site, live pass and ban on each authenticated request", async () => {
  const owner = await member();
  const admin = await member("admin");
  const { secret } = await issueMcpKey(db, owner, "test", now);
  const authenticate = (timestamp: number) =>
    authenticateMcpKey(db, owner, secret, timestamp);
  await updateMcpSettings(db, admin, { ...defaults, enabled: false });
  await expect(authenticate(now)).rejects.toMatchObject({
    code: "mcp_disabled",
    status: 403,
  });
  await updateMcpSettings(db, admin, { ...defaults, requirePass: true });
  await expect(authenticate(now)).rejects.toMatchObject({
    code: "pass_required",
    status: 403,
  });
  const expiresAt = await grantMcpPass(db, owner, admin, now);
  await expect(authenticate(expiresAt - 1)).resolves.toMatchObject({
    userId: owner,
  });
  await expect(authenticate(expiresAt)).rejects.toMatchObject({
    code: "pass_required",
  });
  await db.prepare("UPDATE user SET banned=1 WHERE id=?").bind(owner).run();
  await expect(authenticate(now)).rejects.toMatchObject({
    code: "account_banned",
    status: 403,
  });
  await expect(authenticateMcpKey(db, owner, "wrong")).rejects.toMatchObject(
    invalidKey
  );
  await expect(issueMcpKey(db, owner, "banned")).rejects.toThrow();
});

it("extends existing passes atomically and starts expired passes from now with an audited target", async () => {
  const owner = await member();
  const admin = await member("admin");
  expect(await grantMcpPass(db, owner, admin, now)).toBe(now + day);
  const expiry = await Promise.all([
    grantMcpPass(db, owner, admin, now),
    grantMcpPass(db, owner, admin, now),
  ]);
  expect(expiry.sort((a, b) => a - b)).toEqual([now + 2 * day, now + 3 * day]);
  expect(await grantMcpPass(db, owner, admin, now + 4 * day)).toBe(
    now + 5 * day
  );
  const { results } = await db
    .prepare(
      "SELECT actor_user_id,detail FROM admin_audit_log WHERE target_id=? AND target_type='user' AND action='mcp.pass_granted'"
    )
    .bind(owner)
    .all<{ actor_user_id: string; detail: string }>();
  expect(results.map((r) => r.actor_user_id)).toEqual([
    admin,
    admin,
    admin,
    admin,
  ]);
  expect(results.some((r) => r.detail.includes(String(now + 5 * day)))).toBe(
    true
  );
  await db.prepare("UPDATE user SET banned=1 WHERE id=?").bind(owner).run();
  await expect(grantMcpPass(db, owner, admin, now)).rejects.toThrow();
});

it("can compose a pass extension with another D1 write without an admin actor", async () => {
  const owner = await member();
  await expect(
    db.batch([
      extendMcpPassStatement(db, owner, now),
      db
        .prepare("INSERT INTO mcp_daily_quota VALUES(?,?,-1)")
        .bind(owner, "2026-11-30"),
    ])
  ).rejects.toThrow();
  expect((await getMcpQuotaSummary(db, owner, now)).expiresAt).toBeNull();
  await expect(extendMcpPassStatement(db, owner, now).first()).resolves.toEqual(
    { expiresAt: now + day }
  );
});

it("rolls back settings and grants when their audit cannot be persisted", async () => {
  const owner = await member();
  const admin = await member("admin");
  const setting = { dailyLimit: 0, enabled: true, requirePass: false };
  await expect(
    updateMcpSettings(db, "missing-admin", setting)
  ).rejects.toThrow();
  expect(await readMcpSettings(db)).toEqual(defaults);
  await expect(grantMcpPass(db, owner, "missing-admin", now)).rejects.toThrow();
  expect((await getMcpQuotaSummary(db, owner, now)).expiresAt).toBeNull();
  await updateMcpSettings(db, admin, setting);
  expect(await readMcpSettings(db)).toEqual(setting);
  const audit = await db
    .prepare(
      "SELECT detail FROM admin_audit_log WHERE actor_user_id=? AND action='mcp.settings_saved' AND target_type='shop_settings'"
    )
    .bind(admin)
    .first<string>("detail");
  expect(JSON.parse(audit ?? "null")).toEqual(setting);
  await expect(
    updateMcpSettings(db, admin, { ...setting, dailyLimit: -1 })
  ).rejects.toThrow();
});

it("defaults to ordinary access with 50 shared images and resets at Beijing midnight", async () => {
  const owner = await member();
  const { secret } = await issueMcpKey(db, owner, "ordinary", now);
  expect(await readMcpSettings(db)).toEqual(defaults);
  await expect(
    authenticateMcpKey(db, owner, secret, now)
  ).resolves.toMatchObject({ userId: owner });
  await db
    .prepare("INSERT INTO mcp_daily_quota VALUES(?,?,?)")
    .bind(owner, "2026-11-30", 50)
    .run();
  expect(await getMcpQuotaSummary(db, owner, now)).toMatchObject({
    dailyLimit: 50,
    dailyLimitExempt: false,
    limit: 50,
    remaining: 0,
    used: 50,
  });
  expect(await getMcpQuotaSummary(db, owner, now + 1)).toMatchObject({
    dayKey: "2026-12-01",
    limit: 50,
    remaining: 50,
    used: 0,
  });
});

it("ends quota exemption exactly at expiry and keeps counted usage beyond the baseline", async () => {
  const owner = await member();
  const expiry = now - 10;
  await db.batch([
    db
      .prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(expiry, owner),
    db
      .prepare("INSERT INTO mcp_daily_quota VALUES(?,?,?)")
      .bind(owner, "2026-11-30", 51),
  ]);
  expect(await getMcpQuotaSummary(db, owner, expiry - 1)).toMatchObject({
    dailyLimit: 50,
    dailyLimitExempt: true,
    limit: null,
    remaining: null,
    used: 51,
  });
  const expiredSummaries = await Promise.all(
    [expiry, expiry + 1].map((timestamp) =>
      getMcpQuotaSummary(db, owner, timestamp)
    )
  );
  for (const summary of expiredSummaries) {
    expect(summary).toMatchObject({
      dailyLimit: 50,
      dailyLimitExempt: false,
      limit: 50,
      remaining: 0,
      used: 51,
    });
  }
});

it("summarizes per-account usage, credits and pass across Beijing midnight without charging", async () => {
  const owner = await member();
  const other = await member();
  const admin = await member("admin");
  const expiresAt = await grantMcpPass(db, owner, admin, now);
  await updateMcpSettings(db, admin, {
    dailyLimit: 4,
    enabled: true,
    requirePass: true,
  });
  await db.batch([
    db
      .prepare("INSERT INTO mcp_daily_quota VALUES(?,?,?),(?,?,?)")
      .bind(owner, "2026-11-30", 8, other, "2026-12-01", 2),
    db
      .prepare(
        "INSERT INTO credit_account(user_id,balance,created_at,updated_at) VALUES(?,23,?,?)"
      )
      .bind(owner, now, now),
  ]);
  const summary = await getMcpQuotaSummary(db, owner, now);
  expect(summary).toEqual({
    balance: 23,
    dailyLimit: 4,
    dailyLimitExempt: true,
    dayKey: "2026-11-30",
    enabled: true,
    expiresAt,
    limit: null,
    passActive: true,
    remaining: null,
    requirePass: true,
    used: 8,
  });
  expect(await getMcpQuotaSummary(db, owner, now)).toEqual(summary);
  expect(await getMcpQuotaSummary(db, owner, now + 1)).toMatchObject({
    dailyLimitExempt: true,
    dayKey: "2026-12-01",
    remaining: null,
    used: 0,
  });
  expect(await getMcpQuotaSummary(db, owner, expiresAt)).toMatchObject({
    dailyLimitExempt: false,
    expiresAt,
    limit: 4,
    passActive: false,
    remaining: 4,
  });
  expect(await getMcpQuotaSummary(db, other, now + 1)).toMatchObject({
    balance: 0,
    dailyLimit: 4,
    dailyLimitExempt: false,
    expiresAt: null,
    limit: 4,
    passActive: false,
    remaining: 2,
    used: 2,
  });
});
