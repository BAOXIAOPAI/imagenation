import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createHttpWorker, signUp } from "./http-worker.mjs";

const password = "Synthetic-invitation-test-123!";

function signup(worker, code, options = {}) {
  return worker.request(options.path ?? "/api/auth/sign-up/email", {
    body: {
      email: options.email ?? `${randomUUID()}@example.test`,
      name: "Invitation HTTP user",
      password: options.password ?? password,
      ...options.extra,
    },
    headers: {
      "CF-Connecting-IP": `198.51.100.${options.ip ?? 90}`,
      "x-captcha-response": worker.captchaToken(),
      ...(code === undefined ? {} : { "x-invitation-code": code }),
    },
  });
}

for (const requireInvitation of [false, true]) {
  test(`invitation HTTP: required=${requireInvitation}, one-time concurrency and failed registration recovery`, async () => {
    const worker = await createHttpWorker();
    try {
      await worker.db
        .prepare("UPDATE shop_settings SET require_invitation=? WHERE id=1")
        .bind(Number(requireInvitation))
        .run();
      if (requireInvitation) {
        const absent = await signup(worker);
        assert.equal(absent.status, 403);
        assert.equal((await absent.json()).code, "INVITATION_REQUIRED");
        const invalid = await signup(worker, "ABCD-EFGH-JKMN-2345");
        assert.equal(invalid.status, 403);
        assert.equal((await invalid.json()).code, "INVITATION_INVALID");
        const slash = await signup(worker, undefined, {
          path: "/api/auth/sign-up/email/",
        });
        assert.ok(
          slash.status >= 400,
          "a trailing slash must not bypass the invitation gate"
        );
        const forged = await signup(worker, undefined, {
          extra: { role: "admin", signupInvitationId: randomUUID() },
        });
        assert.equal(forged.status, 403);
        assert.equal(
          await worker.db
            .prepare("SELECT count(*) FROM user")
            .first("count(*)"),
          0
        );
      }
      const invalidOptional = await signup(worker, "not-an-invitation");
      assert.equal(invalidOptional.status, 403);
      assert.equal((await invalidOptional.json()).code, "INVITATION_INVALID");

      const retryCode = await worker.invitationCode();
      const validationFailure = await signup(worker, retryCode, {
        password: "short",
      });
      assert.equal(validationFailure.status, 400);
      const invited = await signUp(worker, "Invited HTTP user", {
        "CF-Connecting-IP": "198.51.100.91",
        "x-invitation-code": retryCode.toLowerCase(),
      });
      assert.equal(invited.user.role, "customer");
      assert.equal(
        invited.user.signupInvitationId,
        undefined,
        "internal invitation binding is not public"
      );
      const consumed = await worker.db
        .prepare("SELECT state,used_by FROM invitation_code WHERE used_by=?")
        .bind(invited.user.id)
        .first();
      assert.deepEqual(consumed, { state: "used", used_by: invited.user.id });

      const replay = await signup(worker, retryCode, { ip: 92 });
      assert.equal(replay.status, 403);
      assert.equal(replay.headers.getSetCookie().length, 0);

      const duplicateCode = await worker.invitationCode();
      const duplicate = await signup(worker, duplicateCode, {
        email: invited.email,
        ip: 93,
      });
      assert.equal(duplicate.status, 422);
      assert.equal(
        (await signup(worker, duplicateCode, { ip: 93 })).status,
        200
      );

      const concurrentCode = await worker.invitationCode();
      const concurrentEmails = [0, 1].map(() => `${randomUUID()}@example.test`);
      const outcomes = await Promise.all(
        concurrentEmails.map((email, index) =>
          signup(worker, concurrentCode, { email, ip: 94 + index })
        )
      );
      assert.deepEqual(
        outcomes.map((response) => response.status).sort(),
        [200, 403]
      );
      const created = await worker.db
        .prepare("SELECT count(*) AS n FROM user WHERE email IN (?,?)")
        .bind(...concurrentEmails)
        .first("n");
      assert.equal(created, 1);

      // Fail after the user INSERT: the D1 trigger must already have consumed
      // the invitation even when Better Auth cannot return a successful session.
      const partialCode = await worker.invitationCode();
      const partialEmail = `${randomUUID()}@example.test`;
      await worker.db
        .prepare(
          "CREATE TRIGGER fixture_fail_account BEFORE INSERT ON account BEGIN SELECT RAISE(ABORT, 'synthetic account failure'); END"
        )
        .run();
      const partial = await signup(worker, partialCode, {
        email: partialEmail,
        ip: 96,
      });
      assert.ok(partial.status >= 400);
      await worker.db.prepare("DROP TRIGGER fixture_fail_account").run();
      const partialUser = await worker.db
        .prepare("SELECT id FROM user WHERE email=?")
        .bind(partialEmail)
        .first("id");
      assert.ok(partialUser);
      const partialState = await worker.db
        .prepare("SELECT state FROM invitation_code WHERE used_by=?")
        .bind(partialUser)
        .first("state");
      assert.equal(partialState, "used");
      assert.equal((await signup(worker, partialCode, { ip: 97 })).status, 403);

      const login = await worker.request("/api/auth/sign-in/email", {
        body: { email: invited.email, password: invited.password },
        headers: { "CF-Connecting-IP": "198.51.100.98" },
      });
      assert.equal(
        login.status,
        200,
        "existing users can still log in without an invitation"
      );
    } finally {
      await worker.dispose();
    }
  });
}

test("open signup accepts absent or blank invitations but never trusts internal fields", async () => {
  const worker = await createHttpWorker();
  try {
    await Promise.all(
      [undefined, "", "   "].map(async (code) => {
        const response = await signup(worker, code, {
          extra: {
            role: "admin",
            userPool: "zenshi",
          },
        });
        assert.equal(response.status, 200);
        const { user } = await response.json();
        assert.equal(user.signupInvitationId, undefined);
        assert.equal(user.role, "customer");
        assert.equal(user.userPool, "local");
        assert.deepEqual(
          await worker.db
            .prepare(
              "SELECT role,user_pool,signup_invitation_id FROM user WHERE id=?"
            )
            .bind(user.id)
            .first(),
          {
            role: "customer",
            signup_invitation_id: null,
            user_pool: "local",
          }
        );
        assert.ok(
          response.headers
            .getSetCookie()
            .some((cookie) => cookie.includes("session_token="))
        );
      })
    );
    const forged = await signup(worker, undefined, {
      extra: { signupInvitationId: randomUUID() },
    });
    assert.equal(forged.status, 400);
    assert.equal((await forged.json()).code, "FIELD_NOT_ALLOWED");
    assert.equal(
      await worker.db.prepare("SELECT count(*) AS n FROM user").first("n"),
      3
    );
    assert.equal(
      await worker.db
        .prepare("SELECT count(*) AS n FROM invitation_code")
        .first("n"),
      0
    );
    assert.equal(
      await worker.db
        .prepare(
          "SELECT count(*) AS n FROM credit_entry WHERE ref_type LIKE 'invitation-%'"
        )
        .first("n"),
      0
    );
  } finally {
    await worker.dispose();
  }
});
