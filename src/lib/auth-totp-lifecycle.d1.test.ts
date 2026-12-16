import { env } from "cloudflare:workers";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { twoFactor, users } from "@/db/schema";
import { getAuth, getFreshSession } from "@/lib/auth";
import { guardAdminFactorManagement } from "@/lib/auth-factor-guard";
import {
  markSessionMfaVerified,
  sessionTokenFromSetCookie,
} from "@/lib/auth-session";
import { normalizeTotpInput } from "@/lib/totp-input";

vi.mock("cloudflare:workers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("cloudflare:workers")>();
  return {
    ...actual,
    env: {
      ...actual.env,
      BETTER_AUTH_SECRET:
        "31cc1765d61240929c5c5c6c45dcab7fa72c69c807ae9c338bb157f37594ad51",
      BETTER_AUTH_URL: "https://imagenation-mfa.example.test",
      TURNSTILE_SECRET_KEY: "synthetic-turnstile-secret",
    },
  };
});
// These direct HTTP tests consume Better Auth's real Set-Cookie responses.
// TanStack's additional server-function cookie mirror has no request context.
vi.mock("better-auth/tanstack-start", () => ({
  tanstackStartCookies: () => ({ id: "test-server-function-cookie-mirror" }),
}));
afterEach(() => vi.unstubAllGlobals());

const origin = "https://imagenation-mfa.example.test";

// Compose the production factor guard with the real Better Auth handler.
// The route's unrelated Turnstile/rate-limit wrapper is tested separately.
async function guardedAuth(incoming: Request) {
  return (
    (await guardAdminFactorManagement(incoming)) ??
    (await getAuth()).handler(incoming)
  );
}

function request(path: string, body: unknown, cookie?: string) {
  return new Request(`${origin}/api/auth/${path}`, {
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      cookie: cookie ?? "",
      origin,
      "x-captcha-response": "synthetic-token",
    },
    method: "POST",
  });
}

class CookieJar {
  private readonly values = new Map<string, string>();
  add(response: Response) {
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(";", 1);
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (value) {
        this.values.set(name, value);
      } else {
        this.values.delete(name);
      }
    }
  }
  get header() {
    return [...this.values]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }
}

async function proveMfaSession(response: Response) {
  const token = sessionTokenFromSetCookie(response);
  const body = await response.clone().json<{ token?: string }>();
  await Promise.all(
    [...new Set([token, body.token])].map((candidate) =>
      candidate ? markSessionMfaVerified(env.DB, candidate) : Promise.resolve()
    )
  );
}

// RFC 4648 Base32 and RFC 6238 HMAC-SHA1, independent of Better Auth's
// OTP implementation. This only handles synthetic fixture secrets.
function authenticatorCode(encodedSecret: string, now = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let buffer = 0;
  const bytes: number[] = [];
  for (const character of encodedSecret) {
    const value = alphabet.indexOf(character);
    if (value < 0) {
      throw new Error("Invalid synthetic Base32 secret");
    }
    buffer = buffer * 32 + value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(Math.floor(buffer / 2 ** bits) % 256);
      buffer %= 2 ** bits;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const digest = createHmac("sha1", Buffer.from(bytes))
    .update(counter)
    .digest();
  const offset = (digest.at(-1) ?? 0) % 16;
  const truncated = digest.readUInt32BE(offset) % 2 ** 31;
  return String(truncated % 1_000_000).padStart(6, "0");
}

it("matches the public RFC 6238 SHA-1 reference vector", () => {
  expect(authenticatorCode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000)).toBe(
    "287082"
  );
});

it("enables TOTP only after the login password and verifies a new sign-in challenge", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({
          action: "signup",
          hostname: "imagenation-mfa.example.test",
          success: true,
        })
      )
    )
  );
  const email = `${crypto.randomUUID()}@example.test`;
  const password = `Synthetic-MFA-${crypto.randomUUID()}!`;
  const jar = new CookieJar();
  const signup = await guardedAuth(
    request("sign-up/email", { email, name: "Synthetic MFA test", password })
  );
  expect(signup.status).toBe(200);
  jar.add(signup);

  const user = await getDb().query.user.findFirst({
    where: eq(users.email, email),
  });
  if (!user) {
    throw new Error("Synthetic MFA user missing");
  }
  await getDb()
    .update(users)
    .set({ role: "admin" })
    .where(eq(users.id, user.id));

  const oldJar = new CookieJar();
  const oldLogin = await guardedAuth(
    request("sign-in/email", { email, password })
  );
  expect(oldLogin.status).toBe(200);
  oldJar.add(oldLogin);

  const incorrectPassword = await guardedAuth(
    request("two-factor/enable", { password: "123456" }, jar.header)
  );
  expect(incorrectPassword.status).toBe(400);
  expect((await incorrectPassword.json<{ code: string }>()).code).toBe(
    "INVALID_PASSWORD"
  );

  const firstEnable = await guardedAuth(
    request("two-factor/enable", { password }, jar.header)
  );
  expect(firstEnable.status).toBe(200);
  jar.add(firstEnable);
  // Regenerating an unfinished enrollment remains available.
  const enable = await guardedAuth(
    request("two-factor/enable", { password }, jar.header)
  );
  expect(enable.status).toBe(200);
  jar.add(enable);
  const binding = await enable.json<{
    backupCodes: string[];
    totpURI: string;
  }>();
  expect(binding.backupCodes.length).toBeGreaterThan(0);
  const encodedSecret = new URL(binding.totpURI).searchParams.get("secret");
  if (!encodedSecret) {
    throw new Error("Synthetic TOTP URI missing secret");
  }
  // Synthetic test secret stays in memory; no production token is accessed.
  const generated = authenticatorCode(encodedSecret);
  const grouped = `${generated.slice(0, 3)} ${generated.slice(3)}`;
  const rejectedGrouping = await guardedAuth(
    request("two-factor/verify-totp", { code: grouped }, jar.header)
  );
  expect(rejectedGrouping.status).toBe(401);
  expect((await rejectedGrouping.json<{ code: string }>()).code).toBe(
    "INVALID_CODE"
  );
  const confirm = await guardedAuth(
    request(
      "two-factor/verify-totp",
      { code: normalizeTotpInput(grouped) },
      jar.header
    )
  );
  expect(confirm.status).toBe(200);
  await proveMfaSession(confirm);
  jar.add(confirm);
  const enrolled = await getFreshSession(new Headers({ cookie: jar.header }));
  expect(enrolled?.user.twoFactorEnabled).toBe(true);
  expect(enrolled?.session.mfaVerified).toBe(true);

  const oldSession = await getFreshSession(
    new Headers({ cookie: oldJar.header })
  );
  expect(oldSession?.user.twoFactorEnabled).toBe(true);
  expect(oldSession?.session.mfaVerified).toBe(false);
  const factorBefore = await getDb().query.twoFactor.findFirst({
    where: eq(twoFactor.userId, user.id),
  });
  await Promise.all(
    [
      "two-factor/enable",
      "two-factor/get-totp-uri",
      "two-factor/generate-backup-codes",
    ].map(async (path) => {
      const denied = await guardedAuth(
        request(path, { password }, oldJar.header)
      );
      expect(denied.status).toBe(403);
      expect((await denied.json<{ code: string }>()).code).toBe("MFA_REQUIRED");
    })
  );
  const factorAfter = await getDb().query.twoFactor.findFirst({
    where: eq(twoFactor.userId, user.id),
  });
  // Compare only; never print fixture secrets or backup code material.
  expect(factorAfter?.secret === factorBefore?.secret).toBe(true);
  expect(factorAfter?.backupCodes === factorBefore?.backupCodes).toBe(true);

  const readOwnSetup = await guardedAuth(
    request("two-factor/get-totp-uri", { password }, jar.header)
  );
  expect(readOwnSetup.status).toBe(200);
  const renewBackup = await guardedAuth(
    request("two-factor/generate-backup-codes", { password }, jar.header)
  );
  expect(renewBackup.status).toBe(200);

  const revokedCookie = jar.header;
  const logout = await guardedAuth(request("sign-out", {}, jar.header));
  expect(logout.status).toBe(200);
  jar.add(logout);
  expect(
    await getFreshSession(new Headers({ cookie: revokedCookie }))
  ).toBeNull();
  await Promise.all(
    [
      "two-factor/enable",
      "two-factor/disable",
      "two-factor/get-totp-uri",
      "two-factor/generate-backup-codes",
    ].map(async (path) => {
      const denied = await guardedAuth(
        request(path, { password }, revokedCookie)
      );
      expect(denied.status).toBe(401);
      expect((await denied.json<{ code: string }>()).code).toBe("UNAUTHORIZED");
    })
  );
  const login = await guardedAuth(
    request("sign-in/email", { email, password }, jar.header)
  );
  expect(login.status).toBe(200);
  expect(
    (await login.clone().json<{ twoFactorRedirect: boolean }>())
      .twoFactorRedirect
  ).toBe(true);
  jar.add(login);
  expect(await getFreshSession(new Headers({ cookie: jar.header }))).toBeNull();

  const challenge = await guardedAuth(
    request(
      "two-factor/verify-totp",
      { code: authenticatorCode(encodedSecret) },
      jar.header
    )
  );
  expect(challenge.status).toBe(200);
  await proveMfaSession(challenge);
  jar.add(challenge);
  const verified = await getFreshSession(new Headers({ cookie: jar.header }));
  expect(verified?.user.id).toBe(user.id);
  expect(verified?.session.mfaVerified).toBe(true);
});
