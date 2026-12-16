import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { createHttpWorker, signUp } from "./http-worker.mjs";

// These are virtual dispatch origins in an isolated Miniflare Worker. The
// helper's closed outbound fixture prevents contact with the production site.
const ORIGIN = "https://imagenation.us.ci";
const OLD_ORIGIN = "https://imagenation-mcp-test.baoxiaopai.workers.dev";
const HOSTNAME = new URL(ORIGIN).hostname;

function signupBody() {
  return {
    email: `${randomUUID()}@example.test`,
    name: "Synthetic domain migration",
    password: randomBytes(24).toString("base64url"),
  };
}

test("custom domain HTTP: trusted origin, host-only cookies and Turnstile binding", async () => {
  const worker = await createHttpWorker({ origin: ORIGIN });
  try {
    const actor = await signUp(worker, "Synthetic domain user", {
      "CF-Connecting-IP": "198.51.100.70",
    });
    const cookies = actor.response.headers.getSetCookie();
    assert.ok(cookies.some((cookie) => cookie.includes("session_token=")));
    for (const cookie of cookies) {
      const attributes = new Map(
        cookie
          .split(";")
          .slice(1)
          .map((attribute) => {
            const [name, ...value] = attribute.trim().split("=");
            return [name.toLowerCase(), value.join("=")];
          })
      );
      assert.ok(attributes.has("secure"), "auth cookie requires Secure");
      assert.ok(attributes.has("httponly"), "auth cookie requires HttpOnly");
      assert.equal(attributes.get("samesite")?.toLowerCase(), "lax");
      assert.equal(attributes.get("path"), "/");
      assert.equal(attributes.has("domain"), false, "auth cookie is host-only");
    }
    const initialSession = await worker.request("/api/auth/get-session", {
      cookie: actor.jar.header,
    });
    assert.equal(initialSession.status, 200);
    assert.equal((await initialSession.json()).user.id, actor.user.id);

    await Promise.all(
      [OLD_ORIGIN, "https://attacker.example.test"].map(
        async (rejectedOrigin, index) => {
          const headers = {
            "CF-Connecting-IP": `198.51.100.${71 + index}`,
            origin: rejectedOrigin,
          };
          const signup = await worker.request("/api/auth/sign-up/email", {
            body: signupBody(),
            headers: {
              ...headers,
              "x-captcha-response": worker.captchaToken(),
            },
          });
          assert.equal(signup.status, 403);
          assert.equal(signup.headers.getSetCookie().length, 0);
          const login = await worker.request("/api/auth/sign-in/email", {
            body: { email: actor.email, password: actor.password },
            headers,
          });
          assert.equal(login.status, 403);
          assert.equal(login.headers.getSetCookie().length, 0);
          const logout = await worker.request("/api/auth/sign-out", {
            body: {},
            cookie: actor.jar.header,
            headers,
          });
          assert.equal(logout.status, 403);
          assert.equal(logout.headers.getSetCookie().length, 0);
          const session = await worker.request("/api/auth/get-session", {
            cookie: actor.jar.header,
          });
          assert.equal((await session.json()).user.id, actor.user.id);
        }
      )
    );

    await Promise.all(
      [
        { action: "signup", hostname: new URL(OLD_ORIGIN).hostname },
        { action: "signup", hostname: "attacker.example.test" },
        { action: "login", hostname: HOSTNAME },
      ].map(async (verification) => {
        const response = await worker.request("/api/auth/sign-up/email", {
          body: signupBody(),
          headers: {
            "CF-Connecting-IP": "198.51.100.73",
            "x-captcha-response": worker.captchaToken(verification),
          },
        });
        assert.equal(response.status, 403);
        assert.equal(response.headers.getSetCookie().length, 0);
      })
    );

    const users = await worker.db
      .prepare('SELECT COUNT(*) AS count FROM "user"')
      .first();
    const sessions = await worker.db
      .prepare('SELECT COUNT(*) AS count FROM "session"')
      .first();
    assert.equal(users.count, 1);
    assert.equal(sessions.count, 1);
    const logout = await worker.request("/api/auth/sign-out", {
      body: {},
      cookie: actor.jar.header,
    });
    assert.equal(logout.status, 200);
    const revokedSession = await worker.request("/api/auth/get-session", {
      cookie: actor.jar.header,
    });
    assert.equal(await revokedSession.json(), null);
  } finally {
    await worker.dispose();
  }
});
