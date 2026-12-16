import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Response as WorkerResponse } from "miniflare";
import {
  CookieJar,
  createHttpWorker,
  readServerFn,
  signUp,
} from "./http-worker.mjs";

const ZENSHI_ISSUER = "https://zenshi.example.test";
const ZENSHI_CLIENT_ID = "zc_http_fixture_id";
const ZENSHI_ERROR_RE = /Zenshi/;

for (const requireInvitation of [false, true]) {
  test(`zenshi OAuth HTTP: required=${requireInvitation}, PKCE, pool isolation, check-in, generate, premium loss and revoke`, async () => {
    let premiumActive = true;
    const revokedTokens = [];
    const profile = {
      email: "shared-http@example.test",
      email_verified: true,
      name: "Zenshi HTTP VIP",
      preferred_username: "zenshi_http_vip",
      sub: "zenshi-http-sub-1",
    };

    const worker = await createHttpWorker({
      zenshiOAuth: {
        clientId: ZENSHI_CLIENT_ID,
        async handle(request) {
          const url = new URL(request.url);
          if (url.pathname === "/api/oauth/token") {
            const params = new URLSearchParams(await request.text());
            assert.equal(params.get("client_id"), ZENSHI_CLIENT_ID);
            assert.equal(params.get("client_secret"), null);
            if (!premiumActive) {
              return WorkerResponse.json(
                {
                  error: {
                    code: "oauth_premium_required",
                    message: "该登录服务目前仅限高级用户",
                  },
                },
                { status: 403 }
              );
            }
            return WorkerResponse.json({
              access_token: "zenshi-http-access-1",
              expires_in: 3600,
              refresh_token: "zenshi-http-refresh-1",
              scope: "profile email",
              token_type: "Bearer",
            });
          }
          if (url.pathname === "/api/oauth/userinfo") {
            if (!premiumActive) {
              return WorkerResponse.json(
                {
                  error: {
                    code: "oauth_premium_required",
                    message: "该登录服务目前仅限高级用户",
                  },
                },
                { status: 403 }
              );
            }
            return WorkerResponse.json(profile);
          }
          if (url.pathname === "/api/oauth/revoke") {
            const params = new URLSearchParams(await request.text());
            assert.equal(params.get("client_secret"), null);
            revokedTokens.push(params.get("token"));
            return new WorkerResponse(null, { status: 200 });
          }
          throw new Error(`Unexpected Zenshi endpoint: ${url.pathname}`);
        },
        issuer: ZENSHI_ISSUER,
      },
    });

    try {
      // 1. Auth page displays Zenshi login button & premium-only hint.
      const authHtmlRes = await worker.request("/auth");
      assert.equal(authHtmlRes.status, 200);
      const authHtml = await authHtmlRes.text();
      assert.ok(authHtml.includes("使用 Zenshi 登录"));
      assert.ok(authHtml.includes("仅限 Zenshi 高级用户"));

      // 2. access_denied callback redirects to /auth?error=access_denied and renders required message.
      const deniedRes = await worker.request(
        "/api/auth/oauth2/callback/zenshi?error=access_denied&state=fixture-state"
      );
      assert.equal(deniedRes.status, 302);
      assert.equal(
        new URL(deniedRes.headers.get("location")).pathname +
          new URL(deniedRes.headers.get("location")).search,
        "/auth?error=access_denied"
      );
      const deniedPage = await worker.request("/auth?error=access_denied");
      assert.equal(deniedPage.status, 200);
      assert.ok(
        (await deniedPage.text()).includes("该登录服务目前仅限高级用户")
      );

      // 3. Create a local account with the same email first to assert pool separation.
      const localAccount = await signUp(worker, "Local User");
      await worker.db
        .prepare("UPDATE user SET email = ? WHERE id = ?")
        .bind(profile.email, localAccount.user.id)
        .run();

      await worker.db
        .prepare("UPDATE shop_settings SET require_invitation=? WHERE id=1")
        .bind(Number(requireInvitation))
        .run();

      // 4. First OAuth signup bypasses the email-only invitation policy.
      const startRes = await worker.request("/api/auth/sign-in/oauth2", {
        body: {
          callbackURL: "/",
          errorCallbackURL: "/auth",
          providerId: "zenshi",
        },
        headers: { "CF-Connecting-IP": "198.51.100.120" },
      });
      assert.equal(startRes.status, 200);
      const { url: authorizeUrlString } = await startRes.json();
      const authorizeUrl = new URL(authorizeUrlString);
      assert.equal(
        authorizeUrl.searchParams.get("code_challenge_method"),
        "S256"
      );

      const jar = new CookieJar();
      jar.add(startRes);
      const callbackRes = await worker.request(
        `/api/auth/oauth2/callback/zenshi?code=http-code-1&state=${encodeURIComponent(authorizeUrl.searchParams.get("state") ?? "")}`,
        {
          cookie: jar.header,
          headers: { "CF-Connecting-IP": "198.51.100.120" },
        }
      );
      assert.equal(callbackRes.status, 302);
      jar.add(callbackRes);
      assert.ok(jar.header.includes("session_token="));

      const sessionRes = await worker.request("/api/auth/get-session", {
        cookie: jar.header,
      });
      assert.equal(sessionRes.status, 200);
      const sessionBody = await sessionRes.json();
      assert.equal(sessionBody.user.userPool, "zenshi");
      assert.equal(
        await worker.db
          .prepare("SELECT signup_invitation_id FROM user WHERE id=?")
          .bind(sessionBody.user.id)
          .first("signup_invitation_id"),
        null
      );
      assert.equal(
        await worker.db
          .prepare(
            "SELECT count(*) AS n FROM credit_entry WHERE user_id=? AND ref_type LIKE 'invitation-%'"
          )
          .bind(sessionBody.user.id)
          .first("n"),
        0
      );
      assert.notEqual(sessionBody.user.id, localAccount.user.id);
      assert.equal(sessionBody.user.externalEmail, profile.email);
      assert.equal(
        sessionBody.user.externalUsername,
        profile.preferred_username
      );

      // 5. Account linking is disabled between local and Zenshi pools.
      const linkAttempt = await worker.request("/api/auth/oauth2/link", {
        body: { callbackURL: "/", providerId: "zenshi" },
        cookie: localAccount.jar.header,
      });
      assert.equal(linkAttempt.status, 403);

      // 6. Zenshi user cannot generate local invitation codes.
      const inviteRes = await worker.serverFn("issueMemberInvitation", {
        cookie: jar.header,
        method: "POST",
      });
      const invitePayload = await readServerFn(inviteRes);
      assert.match(invitePayload.error?.message ?? "", ZENSHI_ERROR_RE);

      // 7. Zenshi user can claim daily check-in and submit generation.
      const checkInRes = await worker.serverFn("claimDailyCheckIn", {
        cookie: jar.header,
        method: "POST",
      });
      assert.equal(checkInRes.status, 200);
      const checkInPayload = await readServerFn(checkInRes);
      assert.equal(checkInPayload.result.applied, true);

      const generateRes = await worker.request("/api/generate", {
        body: {
          model: "mock-general",
          prompt: "A minimalist studio lamp",
          size: "1024x1024",
        },
        cookie: jar.header,
        headers: {
          "CF-Connecting-IP": "198.51.100.121",
          "Idempotency-Key": randomUUID(),
        },
      });
      assert.equal(generateRes.status, 202);

      // 8. Sign-out revokes Zenshi tokens and clears stored tokens.
      const signOutRes = await worker.request("/api/auth/sign-out", {
        body: {},
        cookie: jar.header,
      });
      assert.equal(signOutRes.status, 200);
      assert.ok(revokedTokens.includes("zenshi-http-refresh-1"));

      // 9. Re-login, then lose premium status mid-session -> /api/generate returns 401 and clears session (no redirect loop).
      const startRes2 = await worker.request("/api/auth/sign-in/oauth2", {
        body: {
          callbackURL: "/",
          errorCallbackURL: "/auth",
          providerId: "zenshi",
        },
        headers: { "CF-Connecting-IP": "198.51.100.122" },
      });
      const authorizeUrl2 = new URL((await startRes2.json()).url);
      const jar2 = new CookieJar();
      jar2.add(startRes2);
      const callbackRes2 = await worker.request(
        `/api/auth/oauth2/callback/zenshi?code=http-code-2&state=${encodeURIComponent(authorizeUrl2.searchParams.get("state") ?? "")}`,
        {
          cookie: jar2.header,
          headers: { "CF-Connecting-IP": "198.51.100.122" },
        }
      );
      assert.equal(callbackRes2.status, 302);
      jar2.add(callbackRes2);

      premiumActive = false;
      const lostPremiumGenerate = await worker.request("/api/generate", {
        body: {
          model: "mock-general",
          prompt: "Should be blocked after premium loss",
          size: "1024x1024",
        },
        cookie: jar2.header,
        headers: {
          "CF-Connecting-IP": "198.51.100.123",
          "Idempotency-Key": randomUUID(),
        },
      });
      assert.equal(lostPremiumGenerate.status, 401);
      const lostBody = await lostPremiumGenerate.json();
      assert.equal(lostBody.code, "oauth_premium_required");

      const afterLostSession = await worker.request("/api/auth/get-session", {
        cookie: jar2.header,
      });
      assert.equal(afterLostSession.status, 200);
      assert.equal(await afterLostSession.json(), null);
    } finally {
      await worker.dispose();
    }
  });
}
