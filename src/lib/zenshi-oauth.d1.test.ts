import { env } from "cloudflare:workers";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";

import { getDb } from "@/db";
import { accounts, sessions, users } from "@/db/schema";
import { getAuth, getFreshSession, getFreshSessionStatus } from "@/lib/auth";
import { createMemberInvitation } from "@/lib/member-invitations";
import {
  getZenshiOAuthConfig,
  withZenshiOAuthSignup,
} from "@/lib/zenshi-oauth";

const ZENSHI_SYNTHETIC_EMAIL_RE = /@users\.zenshi\.invalid$/;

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
      ZENSHI_OAUTH_CLIENT_ID: "zc_synthetic_client_id",
      ZENSHI_OAUTH_CLIENT_SECRET: "zcs_synthetic_client_secret",
      ZENSHI_OAUTH_ISSUER: "https://zenshi.example.test",
    },
  };
});

vi.mock("@tanstack/react-start/server", () => ({ setCookie: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

function responseCookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .join("; ");
}

function mergeCookies(...cookies: string[]) {
  const jar = new Map<string, string>();
  for (const header of cookies) {
    for (const part of header.split("; ")) {
      if (!part.includes("=")) {
        continue;
      }
      const sep = part.indexOf("=");
      jar.set(part.slice(0, sep), part);
    }
  }
  return [...jar.values()].join("; ");
}

async function ensureSetupComplete() {
  await env.DB.prepare(
    `INSERT INTO setup_metadata (id, key, value, created_at, updated_at)
     VALUES (?, 'setup_completed', '{}', ?, ?)
     ON CONFLICT(key) DO NOTHING`
  )
    .bind(crypto.randomUUID(), Date.now(), Date.now())
    .run();
}

function requestUrl(input: RequestInfo | URL) {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

async function runOAuthFlow(options: {
  accessToken: string;
  profile: {
    email: string;
    email_verified?: boolean;
    name: string;
    picture?: string;
    preferred_username?: string;
    sub: string;
  };
  refreshToken: string;
}) {
  const auth = await getAuth();
  const signInRes = await auth.handler(
    new Request(
      "https://imagenation-auth.example.test/api/auth/sign-in/oauth2",
      {
        body: JSON.stringify({
          callbackURL: "/",
          errorCallbackURL: "/auth",
          providerId: "zenshi",
        }),
        headers: {
          "content-type": "application/json",
          origin: "https://imagenation-auth.example.test",
        },
        method: "POST",
      }
    )
  );
  const { url: authorizeUrlString } = await signInRes.json<{ url: string }>();
  const authorizeUrl = new URL(authorizeUrlString);
  const state = authorizeUrl.searchParams.get("state") ?? "";

  let capturedTokenParams = new URLSearchParams();
  let capturedUserInfoAuth = "";
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = requestUrl(input);
      if (url === "https://zenshi.example.test/api/oauth/token") {
        const rawBody =
          typeof init?.body === "string"
            ? init.body
            : new TextDecoder().decode(
                await new Response(init?.body).arrayBuffer()
              );
        capturedTokenParams = new URLSearchParams(rawBody);
        return Response.json({
          access_token: options.accessToken,
          expires_in: 3600,
          refresh_token: options.refreshToken,
          scope: "profile email",
          token_type: "Bearer",
        });
      }
      if (url === "https://zenshi.example.test/api/oauth/userinfo") {
        capturedUserInfoAuth =
          new Headers(
            init?.headers ??
              (input instanceof Request ? input.headers : undefined)
          ).get("authorization") ?? "";
        return Response.json(options.profile);
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    })
  );

  const stateCookies = responseCookies(signInRes);
  const callbackUrl = `https://imagenation-auth.example.test/api/auth/oauth2/callback/zenshi?code=auth-code-1&state=${encodeURIComponent(state)}`;
  const callbackRes = await withZenshiOAuthSignup(() =>
    auth.handler(
      new Request(callbackUrl, {
        headers: { cookie: stateCookies },
        method: "GET",
      })
    )
  );
  const sessionCookies = mergeCookies(
    stateCookies,
    responseCookies(callbackRes)
  );
  return {
    authorizeUrl,
    callbackRes,
    capturedTokenParams,
    capturedUserInfoAuth,
    sessionCookies,
    signInRes,
  };
}

it("completes PKCE S256 login, isolates Zenshi pool from local emails, and reuses same sub", async () => {
  await ensureSetupComplete();

  const localUserId = crypto.randomUUID();
  await getDb().insert(users).values({
    email: "shared@example.test",
    emailVerified: true,
    id: localUserId,
    name: "Local Alice",
    role: "customer",
    userPool: "local",
  });

  const flow = await runOAuthFlow({
    accessToken: "zenshi-access-token-1",
    profile: {
      email: "shared@example.test",
      email_verified: true,
      name: "Zenshi Alice",
      preferred_username: "zenshi_alice",
      sub: "zenshi-sub-1001",
    },
    refreshToken: "zenshi-refresh-token-1",
  });

  expect(flow.signInRes.status).toBe(200);
  expect(flow.authorizeUrl.origin).toBe("https://zenshi.example.test");
  expect(flow.authorizeUrl.pathname).toBe("/oauth/authorize");
  expect(flow.authorizeUrl.searchParams.get("code_challenge_method")).toBe(
    "S256"
  );
  expect(flow.authorizeUrl.searchParams.get("scope")).toBe("profile email");
  expect(flow.authorizeUrl.searchParams.get("redirect_uri")).toBe(
    "https://imagenation-auth.example.test/api/auth/oauth2/callback/zenshi"
  );
  expect(flow.capturedTokenParams.get("grant_type")).toBe("authorization_code");
  expect(flow.capturedTokenParams.get("client_id")).toBe(
    "zc_synthetic_client_id"
  );
  expect(flow.capturedTokenParams.get("client_secret")).toBe(
    "zcs_synthetic_client_secret"
  );
  const expectedChallenge = createHash("sha256")
    .update(flow.capturedTokenParams.get("code_verifier") ?? "")
    .digest("base64url");
  expect(expectedChallenge).toBe(
    flow.authorizeUrl.searchParams.get("code_challenge")
  );
  expect(flow.capturedUserInfoAuth).toBe("Bearer zenshi-access-token-1");
  expect(flow.callbackRes.status).toBe(302);
  expect(flow.callbackRes.headers.get("location")).toBe("/");
  expect(flow.sessionCookies).toContain("session_token=");

  const session = await getFreshSession(
    new Headers({ cookie: flow.sessionCookies })
  );
  expect(session).not.toBeNull();
  expect(session?.user.id).not.toBe(localUserId);
  expect(session?.user.userPool).toBe("zenshi");
  expect(session?.user.externalEmail).toBe("shared@example.test");
  expect(session?.user.externalUsername).toBe("zenshi_alice");
  expect(session?.user.email).toMatch(ZENSHI_SYNTHETIC_EMAIL_RE);

  const storedAccount = await getDb().query.account.findFirst({
    where: and(
      eq(accounts.providerId, "zenshi"),
      eq(accounts.accountId, "zenshi-sub-1001")
    ),
  });
  expect(storedAccount?.userId).toBe(session?.user.id);
  expect(storedAccount?.accessToken).toBeTruthy();
  expect(storedAccount?.accessToken).not.toBe("zenshi-access-token-1");
  expect(storedAccount?.refreshToken).toBeTruthy();
  expect(storedAccount?.refreshToken).not.toBe("zenshi-refresh-token-1");

  if (!session) {
    throw new Error("Expected Zenshi session");
  }
  await expect(createMemberInvitation(session.user.id)).rejects.toThrow(
    "Zenshi"
  );

  const repeatFlow = await runOAuthFlow({
    accessToken: "zenshi-access-token-2",
    profile: {
      email: "shared-updated@example.test",
      email_verified: true,
      name: "Zenshi Alice Updated",
      preferred_username: "zenshi_alice_v2",
      sub: "zenshi-sub-1001",
    },
    refreshToken: "zenshi-refresh-token-2",
  });
  const repeatSession = await getFreshSession(
    new Headers({ cookie: repeatFlow.sessionCookies })
  );
  expect(repeatSession?.user.id).toBe(session.user.id);
  expect(repeatSession?.user.name).toBe("Zenshi Alice Updated");
  expect(repeatSession?.user.externalEmail).toBe("shared-updated@example.test");
  expect(repeatSession?.user.externalUsername).toBe("zenshi_alice_v2");
});

it("clears sessions and tokens on 403 oauth_premium_required from userinfo or refresh", async () => {
  await ensureSetupComplete();
  const flow1 = await runOAuthFlow({
    accessToken: "zenshi-access-token-3",
    profile: {
      email: "vip@example.test",
      email_verified: true,
      name: "Zenshi VIP",
      preferred_username: "vip_user",
      sub: "zenshi-sub-vip",
    },
    refreshToken: "zenshi-refresh-token-3",
  });
  const headers = new Headers({ cookie: flow1.sessionCookies });
  const initial = await getFreshSessionStatus(headers, {
    verifyZenshi: "skip",
  });
  expect(initial.session).not.toBeNull();
  const userId = initial.session?.user.id ?? "";

  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json(
          {
            error: {
              code: "oauth_premium_required",
              message: "该登录服务目前仅限高级用户",
            },
          },
          { status: 403 }
        )
      )
    )
  );
  const revokedStatus = await getFreshSessionStatus(headers, {
    verifyZenshi: "force",
  });
  expect(revokedStatus).toEqual({
    reason: "oauth_premium_required",
    session: null,
  });
  expect(
    await getDb().query.session.findMany({ where: eq(sessions.userId, userId) })
  ).toHaveLength(0);
  const clearedAccount = await getDb().query.account.findFirst({
    where: and(eq(accounts.userId, userId), eq(accounts.providerId, "zenshi")),
  });
  expect(clearedAccount?.accessToken).toBeNull();
  expect(clearedAccount?.refreshToken).toBeNull();

  const flow2 = await runOAuthFlow({
    accessToken: "zenshi-access-token-4",
    profile: {
      email: "vip@example.test",
      email_verified: true,
      name: "Zenshi VIP",
      preferred_username: "vip_user",
      sub: "zenshi-sub-vip",
    },
    refreshToken: "zenshi-refresh-token-4",
  });
  await env.DB.prepare(
    "UPDATE account SET access_token_expires_at = ? WHERE user_id = ? AND provider_id = 'zenshi'"
  )
    .bind(Date.now() - 60_000, userId)
    .run();

  let refreshRequestUrl = "";
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((input) => {
      refreshRequestUrl = requestUrl(input);
      return Promise.resolve(
        Response.json({ error: "oauth_premium_required" }, { status: 403 })
      );
    })
  );
  const refreshRevoked = await getFreshSessionStatus(
    new Headers({ cookie: flow2.sessionCookies }),
    { verifyZenshi: "force" }
  );
  expect(refreshRequestUrl).toBe("https://zenshi.example.test/api/oauth/token");
  expect(refreshRevoked).toEqual({
    reason: "oauth_premium_required",
    session: null,
  });
  expect(
    await getDb().query.session.findMany({ where: eq(sessions.userId, userId) })
  ).toHaveLength(0);
});

it("persists rotated refresh tokens when refreshing an expired access token", async () => {
  await ensureSetupComplete();
  const flow = await runOAuthFlow({
    accessToken: "zenshi-access-old",
    profile: {
      email: "rotate@example.test",
      email_verified: true,
      name: "Rotate User",
      preferred_username: "rotate_user",
      sub: "zenshi-sub-rotate",
    },
    refreshToken: "zenshi-refresh-old",
  });
  const headers = new Headers({ cookie: flow.sessionCookies });
  const current = await getFreshSessionStatus(headers, {
    verifyZenshi: "skip",
  });
  const userId = current.session?.user.id ?? "";
  const beforeAccount = await getDb().query.account.findFirst({
    where: and(eq(accounts.userId, userId), eq(accounts.providerId, "zenshi")),
  });

  await env.DB.prepare(
    "UPDATE account SET access_token_expires_at = ? WHERE user_id = ? AND provider_id = 'zenshi'"
  )
    .bind(Date.now() - 10_000, userId)
    .run();

  let capturedGrantType = "";
  let capturedOldRefresh = "";
  let capturedRotatedAuth = "";
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = requestUrl(input);
      if (url === "https://zenshi.example.test/api/oauth/token") {
        const body =
          typeof init?.body === "string"
            ? init.body
            : new TextDecoder().decode(
                await new Response(init?.body).arrayBuffer()
              );
        const params = new URLSearchParams(body);
        capturedGrantType = params.get("grant_type") ?? "";
        capturedOldRefresh = params.get("refresh_token") ?? "";
        return Response.json({
          access_token: "zenshi-access-rotated",
          expires_in: 3600,
          refresh_token: "zenshi-refresh-rotated",
          token_type: "Bearer",
        });
      }
      if (url === "https://zenshi.example.test/api/oauth/userinfo") {
        capturedRotatedAuth =
          new Headers(init?.headers).get("authorization") ?? "";
        return Response.json({
          email: "rotate@example.test",
          email_verified: true,
          name: "Rotate User",
          preferred_username: "rotate_user",
          sub: "zenshi-sub-rotate",
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    })
  );

  const refreshed = await getFreshSessionStatus(headers, {
    verifyZenshi: "force",
  });
  expect(capturedGrantType).toBe("refresh_token");
  expect(capturedOldRefresh).toBe("zenshi-refresh-old");
  expect(capturedRotatedAuth).toBe("Bearer zenshi-access-rotated");
  expect(refreshed.session?.user.id).toBe(userId);
  const afterAccount = await getDb().query.account.findFirst({
    where: and(eq(accounts.userId, userId), eq(accounts.providerId, "zenshi")),
  });
  expect(afterAccount?.accessToken).not.toBe(beforeAccount?.accessToken);
  expect(afterAccount?.refreshToken).not.toBe(beforeAccount?.refreshToken);
});

it("supports public OAuth clients without client_secret and defaults issuer to zenshi.cc.cd", () => {
  const publicConfig = getZenshiOAuthConfig({
    ZENSHI_OAUTH_CLIENT_ID: "zc_public_only",
  });
  expect(publicConfig).toEqual({
    authorizationUrl: "https://zenshi.cc.cd/oauth/authorize",
    clientId: "zc_public_only",
    issuer: "https://zenshi.cc.cd",
    revocationUrl: "https://zenshi.cc.cd/api/oauth/revoke",
    scopes: ["profile", "email"],
    tokenUrl: "https://zenshi.cc.cd/api/oauth/token",
    userInfoUrl: "https://zenshi.cc.cd/api/oauth/userinfo",
  });
});
