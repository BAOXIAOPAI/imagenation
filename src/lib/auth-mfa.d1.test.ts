import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { getDb } from "@/db";
import { sessions, users } from "@/db/schema";
import { isAdminMfaReady } from "@/lib/admin-policy";
import { markSessionMfaVerified } from "@/lib/auth-session";
import { createId } from "@/lib/ids";

it("only marks the session that completed the administrator MFA challenge", async () => {
  const userId = createId();
  const oldSessionId = createId();
  const verifiedSessionId = createId();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

  await getDb()
    .insert(users)
    .values({
      email: `${userId}@example.test`,
      id: userId,
      name: "MFA session test",
      role: "admin",
      twoFactorEnabled: true,
    });
  await getDb()
    .insert(sessions)
    .values([
      {
        expiresAt,
        id: oldSessionId,
        mfaVerified: false,
        token: "old-session-token",
        userId,
      },
      {
        expiresAt,
        id: verifiedSessionId,
        mfaVerified: false,
        token: "verified-session-token",
        userId,
      },
    ]);

  const oldSession = await getDb().query.session.findFirst({
    where: eq(sessions.id, oldSessionId),
  });
  expect(
    isAdminMfaReady(
      { role: "admin", twoFactorEnabled: true },
      oldSession?.mfaVerified === true
    )
  ).toBe(false);

  await markSessionMfaVerified(env.DB, "verified-session-token");
  const verifiedSession = await getDb().query.session.findFirst({
    where: eq(sessions.id, verifiedSessionId),
  });
  expect(
    isAdminMfaReady(
      { role: "admin", twoFactorEnabled: true },
      verifiedSession?.mfaVerified === true
    )
  ).toBe(true);
  expect(
    isAdminMfaReady(
      { role: "admin", twoFactorEnabled: true },
      oldSession?.mfaVerified === true
    )
  ).toBe(false);

  await getDb().delete(sessions).where(eq(sessions.userId, userId));
  await getDb().delete(users).where(eq(users.id, userId));
});
