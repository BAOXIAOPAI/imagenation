import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";

import { getDb } from "@/db";
import { accounts, users } from "@/db/schema";
import { getAuth, getFreshSession } from "@/lib/auth";
import {
  createInvitationBatch,
  reserveInvitationCode,
  withSignupInvitation,
} from "@/lib/invitations";

// These bindings are local to this test module. The D1 binding remains the
// isolated Miniflare database; no deployed configuration or secrets are read.
vi.mock("cloudflare:workers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("cloudflare:workers")>();
  return {
    ...actual,
    env: {
      ...actual.env,
      BETTER_AUTH_SECRET:
        "5b4a2c9f8d3e1f7a6b0c4e8d2a9f5b3c7d1e6a0b9c4f8d2e3a7b5c1d6e9f0a4b",
      BETTER_AUTH_URL: "https://imagenation-auth.example.test",
      TURNSTILE_SECRET_KEY: "synthetic-turnstile-secret",
    },
  };
});

// Raw auth handler tests have no TanStack request event. HTTP response cookies
// are still asserted below; this prevents its optional server-context mirror
// from importing React through the Workers test runner's CJS fallback.
vi.mock("@tanstack/react-start/server", () => ({ setCookie: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

function authRequest(path: string, body: unknown, cookie?: string) {
  const headers = new Headers({
    "content-type": "application/json",
    origin: "https://imagenation-auth.example.test",
    "x-captcha-response": "synthetic-one-time-token",
  });
  if (cookie) {
    headers.set("cookie", cookie);
  }
  return new Request(`https://imagenation-auth.example.test/api/auth/${path}`, {
    body: JSON.stringify(body),
    headers,
    method: "POST",
  });
}

it("rechecks the mutable invitation policy in the user hook and rejects expired explicit claims", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({
          action: "signup",
          hostname: "imagenation-auth.example.test",
          success: true,
        })
      )
    )
  );
  await env.DB.prepare(
    "INSERT INTO setup_metadata (id,key,value,created_at,updated_at) VALUES (?,'setup_completed','{}',?,?)"
  )
    .bind(crypto.randomUUID(), Date.now(), Date.now())
    .run();
  const auth = await getAuth();
  const signup = () =>
    auth.handler(
      authRequest("sign-up/email", {
        email: `${crypto.randomUUID()}@example.test`,
        name: "Open hook user",
        password: "Synthetic-password-123!",
      })
    );
  const open = await signup();
  expect(open.status).toBe(200);
  const { user } = await open.json<{ user: { id: string } }>();
  expect(
    await env.DB.prepare("SELECT signup_invitation_id FROM user WHERE id=?")
      .bind(user.id)
      .first("signup_invitation_id")
  ).toBeNull();
  await env.DB.prepare(
    "UPDATE shop_settings SET require_invitation=1 WHERE id=1"
  ).run();
  const closed = await signup();
  expect(closed.status).toBe(403);
  expect(await closed.json()).toMatchObject({ code: "INVITATION_REQUIRED" });
  await env.DB.prepare(
    "UPDATE shop_settings SET require_invitation=0 WHERE id=1"
  ).run();
  const batch = await createInvitationBatch({
    createdBy: user.id,
    note: "Expired hook reservation",
    totalCount: 1,
  });
  const reservation = await reserveInvitationCode(batch.codes[0]);
  if (!reservation) {
    throw new Error("Expected an invitation reservation");
  }
  await env.DB.prepare("UPDATE invitation_code SET reserved_until=1 WHERE id=?")
    .bind(reservation.codeId)
    .run();
  const expired = await withSignupInvitation(reservation, signup);
  expect(expired.status).toBe(403);
  expect(await expired.json()).toMatchObject({ code: "INVITATION_INVALID" });
  expect(
    await env.DB.prepare("SELECT count(*) AS n FROM user").first("n")
  ).toBe(1);
  expect((await signup()).status).toBe(200);
});

function responseCookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .join("; ");
}

it("uses hashed passwords, rejects wrong credentials and revokes signed-out sessions", async () => {
  // Only the remote Turnstile response is replaced. The production captcha
  // plugin, auth handler, password code and D1 adapter all execute unchanged.
  const verifyCaptcha = vi.fn<typeof fetch>((input) => {
    const url =
      typeof input === "string" || input instanceof URL
        ? input.toString()
        : input.url;
    expect(url).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify"
    );
    return Promise.resolve(
      Response.json({
        action: "signup",
        hostname: "imagenation-auth.example.test",
        success: true,
      })
    );
  });
  vi.stubGlobal("fetch", verifyCaptcha);

  const auth = await getAuth();
  const email = `${crypto.randomUUID()}@example.test`;
  const password = `Synthetic-test-${crypto.randomUUID()}!`;
  const signup = await auth.handler(
    authRequest("sign-up/email", {
      email,
      name: "Synthetic lifecycle test",
      password,
      role: "admin",
    })
  );
  expect(signup.status).toBe(200);
  expect(verifyCaptcha).toHaveBeenCalledOnce();

  const user = await getDb().query.user.findFirst({
    where: eq(users.email, email),
  });
  expect(user?.role).toBe("customer");
  expect(user).toBeDefined();
  if (!user) {
    throw new Error("Synthetic signup did not persist a user.");
  }
  const credential = await getDb().query.account.findFirst({
    where: eq(accounts.userId, user.id),
  });
  expect(credential?.providerId).toBe("credential");
  expect(credential?.password).toBeTruthy();
  expect(credential?.password).not.toBe(password);
  expect(credential?.password?.includes(password)).toBe(false);
  expect(credential?.password?.length).toBeGreaterThanOrEqual(64);

  const wrongLogin = await auth.handler(
    authRequest("sign-in/email", { email, password: `${password}-wrong` })
  );
  expect(wrongLogin.status).toBe(401);
  expect(responseCookies(wrongLogin)).not.toContain("session_token=");

  const login = await auth.handler(
    authRequest("sign-in/email", { email, password })
  );
  expect(login.status).toBe(200);
  const cookie = responseCookies(login);
  expect(cookie).toContain("session_token=");
  const headers = new Headers({ cookie });
  const session = await getFreshSession(headers);
  expect(session?.user.id).toBe(user.id);
  expect(session?.user.role).toBe("customer");

  const logout = await auth.handler(authRequest("sign-out", {}, cookie));
  expect(logout.status).toBe(200);
  // Reuse the original signed cookies to prove the D1 session was revoked,
  // rather than merely observing that the response cleared the browser cookie.
  expect(await getFreshSession(headers)).toBeNull();
});
