import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  CookieJar,
  createHttpWorker,
  readServerFn,
  signUp,
} from "./http-worker.mjs";

const POST = "POST";
const keyId = "key-1";
const sessionMissing = /请先登录/;
const mfaRequired = /需要.*管理员权限|请先在账号安全设置/;
const csvAttachment = /^attachment;.+\.csv/;
const csvContentType = /^text\/csv/;
const lineBreak = /\r?\n/;
const byteBits = /.{8}/g;
const signInHeading = />欢迎回来<\//u;
const signupHeading = />创建账号<\//u;
const verificationHeading = />验证管理员身份<\//u;
const adminHeading = />管理后台<\//u;
const freeGenerationLabel = /管理员免积分/u;
const findOwnAccountLabel = /查找我的账号/u;
const ownAccountBadge = /当前账号/u;
const refundedLabel = /预留积分已退还/u;
const sha256Pattern = /^[a-f0-9]{64}$/;

test("announcement stays private until published and generation spend unlocks invitations", async () => {
  const worker = await createHttpWorker();
  try {
    const admin = await adminSessions(worker);
    const member = await signUp(worker, "Synthetic inviter");
    const draft = {
      body: "Synthetic announcement text for HTTP verification.",
      title: "公告测试",
    };
    const readResult = (response) =>
      readServerFn(response).then(({ result }) => result);
    const readNotice = () =>
      worker.serverFn("getSiteAnnouncement").then(readResult);

    assert.equal(await readNotice(), null);
    const unprivileged = await worker.serverFn("saveSiteAnnouncement", {
      cookie: member.jar.header,
      data: { ...draft, publish: true },
      method: POST,
    });
    const denied = await readServerFn(unprivileged);
    assert.equal(denied.result, undefined);
    assert.match(denied.error?.message ?? "", mfaRequired);
    assert.equal(await readNotice(), null);

    const saved = await worker.serverFn("saveSiteAnnouncement", {
      cookie: admin.verified,
      data: { ...draft, publish: false },
      method: POST,
    });
    assert.equal(saved.status, 200);
    assert.equal(await readNotice(), null);
    assert.equal(
      (
        await worker.serverFn("saveSiteAnnouncement", {
          cookie: admin.verified,
          data: { ...draft, publish: true },
          method: POST,
        })
      ).status,
      200
    );
    const published = await readNotice();
    assert.equal(published.title, draft.title);
    assert.equal(published.body, draft.body);
    assert.ok(published.revision);
    assert.equal(
      (
        await worker.serverFn("saveSiteAnnouncement", {
          cookie: admin.verified,
          data: { ...draft, publish: false, title: "下一稿" },
          method: POST,
        })
      ).status,
      200
    );
    assert.deepEqual(await readNotice(), published);
    assert.equal(
      (
        await worker.serverFn("unpublishSiteAnnouncement", {
          cookie: admin.verified,
          method: POST,
        })
      ).status,
      200
    );
    assert.equal(await readNotice(), null);
    const health = await worker
      .serverFn("checkGenerationAvailability")
      .then(readResult);
    assert.equal(health.status, "mock");
    assert.deepEqual(Object.keys(health).sort(), [
      "checkedAt",
      "lastSuccessAt",
      "status",
    ]);

    const eligibility = await worker
      .serverFn("loadMemberInvitation", { cookie: member.jar.header })
      .then(readResult);
    assert.equal(eligibility.eligible, false);
    // Simulate a settled task whose history already expired.
    await worker.db
      .prepare(`INSERT INTO credit_entry
      (id,user_id,delta,reason,ref_type,ref_id,created_at,updated_at)
      VALUES(?,?,-10,'spend','generation',?,?,?)`)
      .bind(
        crypto.randomUUID(),
        member.user.id,
        crypto.randomUUID(),
        Date.now(),
        Date.now()
      )
      .run();
    const invitation = await worker
      .serverFn("issueMemberInvitation", {
        cookie: member.jar.header,
        method: POST,
      })
      .then(readResult);
    assert.ok(invitation.code);
    const invited = await signUp(worker, "Synthetic invitee", {
      "x-invitation-code": invitation.code,
    });
    const inviterBalance = await worker
      .serverFn("getBalanceSummary", { cookie: member.jar.header })
      .then(readResult);
    const inviteeBalance = await worker
      .serverFn("getBalanceSummary", { cookie: invited.jar.header })
      .then(readResult);
    assert.equal(inviterBalance.balance, 100);
    assert.equal(inviteeBalance.balance, 100);
  } finally {
    await worker.dispose();
  }
});

const invitationInput = /<input\b[^>]*id="auth-invitation-code"[^>]*>/u;
const requiredAttribute = /\brequired(?:="[^"]*")?(?:\s|\/>)/u;

test("admin registration toggle is live, MFA protected, audited and preserves signup credits", async () => {
  const worker = await createHttpWorker();
  try {
    const admin = await adminSessions(worker);
    const readConfig = async () =>
      (await readServerFn(await worker.serverFn("getSignupConfig"))).result;
    const settings = async () =>
      (
        await readServerFn(
          await worker.serverFn("getAdminSettings", { cookie: admin.verified })
        )
      ).result.settings;
    const save = (requireInvitation) =>
      worker
        .serverFn("saveSettings", {
          cookie: admin.verified,
          data: {
            enabled: true,
            requireInvitation,
            shopUrl: "",
            signupCredits: 0,
          },
          method: POST,
        })
        .then(readServerFn);
    const checkPage = async (required) => {
      const response = await worker.request("/auth");
      assert.equal(response.status, 200);
      const html = await response.text();
      const input = html.match(invitationInput)?.[0];
      assert.ok(input);
      assert.equal(requiredAttribute.test(input), required);
      assert.ok(
        html.includes(required ? "当前开启邀请制注册" : "邮箱注册现已开放")
      );
    };
    assert.equal((await readConfig()).requireInvitation, false);
    assert.equal((await settings()).require_invitation, 0);
    await checkPage(false);
    // A registration-policy update is not a signup-credit reset, even for
    // historical nonzero settings. This is isolated fixture data only.
    await worker.db
      .prepare("UPDATE shop_settings SET signup_credits=37 WHERE id=1")
      .run();
    const checkToggle = async (requireInvitation) => {
      assert.equal((await save(requireInvitation)).result?.ok, true);
      assert.equal((await readConfig()).requireInvitation, requireInvitation);
      const stored = await settings();
      assert.equal(stored.require_invitation, Number(requireInvitation));
      assert.equal(stored.signup_credits, 37);
      await checkPage(requireInvitation);
      if (requireInvitation) {
        const denied = await worker.request("/api/auth/sign-up/email", {
          body: {
            email: "toggle-denied@example.test",
            name: "Denied",
            password: "Synthetic-password-123!",
          },
          headers: {
            "CF-Connecting-IP": "198.51.100.180",
            "x-captcha-response": worker.captchaToken(),
          },
        });
        assert.equal(denied.status, 403);
        assert.equal((await denied.json()).code, "INVITATION_REQUIRED");
        await signUp(worker, "Invited after toggle", {
          "CF-Connecting-IP": "198.51.100.181",
          "x-invitation-code": await worker.invitationCode(),
        });
      } else {
        await signUp(worker, "Open after toggle", {
          "CF-Connecting-IP": "198.51.100.182",
        });
      }
    };
    await checkToggle(true);
    await checkToggle(false);
    assert.ok(
      (await save("true")).error,
      "string values cannot enable the policy"
    );
    await worker.db
      .prepare(
        "CREATE TRIGGER fixture_fail_settings_audit BEFORE INSERT ON admin_audit_log WHEN NEW.action='settings.updated' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END"
      )
      .run();
    assert.ok((await save(true)).error);
    assert.equal(
      (await readConfig()).requireInvitation,
      false,
      "audit failure rolls the policy back"
    );
    await worker.db.prepare("DROP TRIGGER fixture_fail_settings_audit").run();
    const audit = await worker.db
      .prepare(
        "SELECT actor_user_id, action FROM admin_audit_log WHERE action='settings.updated'"
      )
      .all();
    assert.deepEqual(
      audit.results,
      [0, 1].map(() => ({
        action: "settings.updated",
        actor_user_id: admin.id,
      }))
    );
    assert.equal((await settings()).signup_credits, 37);
  } finally {
    await worker.dispose();
  }
});

function precondition(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function totpCode(secret) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret]
    .map((char) => chars.indexOf(char).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(
    (bits.match(byteBits) ?? []).map((s) => Number.parseInt(s, 2))
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) % 16;
  return String((digest.readUInt32BE(offset) % 2 ** 31) % 1_000_000).padStart(
    6,
    "0"
  );
}

async function adminSessions(worker) {
  const { jar, user, password } = await signUp(worker, "Gate admin");
  await worker.db
    .prepare("UPDATE user SET role='admin' WHERE id=?")
    .bind(user.id)
    .run();
  const auth = async (actor, path, body) => {
    const response = await worker.request(`/api/auth/${path}`, {
      body,
      cookie: actor.header,
      method: POST,
    });
    precondition(
      response.status === 200,
      `Synthetic ${path} returned ${response.status}`
    );
    actor.add(response);
    return response;
  };
  const credentials = { email: user.email, password };
  const oldJar = new CookieJar();
  await auth(oldJar, "sign-in/email", credentials);
  const preMfa = oldJar.header;
  const enabled = await auth(jar, "two-factor/enable", { password });
  const { totpURI } = await enabled.json();
  const secret = new URL(totpURI).searchParams.get("secret");
  precondition(secret, "Synthetic TOTP enrollment generated a secret");
  await auth(jar, "two-factor/verify-totp", { code: totpCode(secret) });

  const historicalJar = new CookieJar();
  const signIn = await auth(historicalJar, "sign-in/email", credentials);
  precondition(
    (await signIn.json()).twoFactorRedirect === true,
    "Synthetic MFA challenge is pending"
  );
  const challengePending = historicalJar.header;
  const pendingAdmin = await worker.request("/admin", {
    cookie: challengePending,
  });
  const challengePage = await worker.request("/auth/two-factor?next=%2Fadmin", {
    cookie: challengePending,
  });

  await auth(historicalJar, "two-factor/verify-totp", {
    code: totpCode(secret),
  });
  const verifiedAdmin = await worker.request("/admin", {
    cookie: historicalJar.header,
  });
  const revoked = historicalJar.header;
  await auth(historicalJar, "sign-out", {});

  const fresh = await worker.db
    .prepare(
      "SELECT mfa_verified,count(*) AS sessions FROM session WHERE user_id=? GROUP BY mfa_verified ORDER BY mfa_verified"
    )
    .bind(user.id)
    .all();
  precondition(
    fresh.results.length === 2 &&
      fresh.results.every(
        (row, i) => row.mfa_verified === i && row.sessions === 1
      ),
    "Synthetic session set contains both the unverified and verified states"
  );
  return {
    challengePage,
    challengePending,
    id: user.id,
    pendingAdmin,
    preMfa,
    revoked,
    verified: jar.header,
    verifiedAdmin,
  };
}

// biome-ignore lint/style/noDoneCallback: Node supplies a test context for fixture cleanup.
test("MCP settings and pass grants require session MFA, audit and extend exactly 24h", async (t) => {
  const w = await createHttpWorker();
  t.after(w.dispose);
  const admin = await adminSessions(w);
  const member = await signUp(w, "MCP pass fixture");
  const settings = { dailyLimit: 100, enabled: true, requirePass: true };
  const target = { userId: member.user.id };
  const mutate = async (cookie, name, data) =>
    readServerFn(await w.serverFn(name, { cookie, data, method: POST }));
  const denied = await Promise.all(
    [admin.preMfa, member.jar.header].flatMap((cookie) => [
      mutate(cookie, "saveAdminMcpSettings", settings),
      mutate(cookie, "grantAdminMcpPass", target),
    ])
  );
  assert.ok(denied.every((response) => response.error));
  assert.equal(
    await w.db
      .prepare("SELECT mcp_access_expires_at FROM user WHERE id=?")
      .bind(member.user.id)
      .first("mcp_access_expires_at"),
    null
  );
  assert.deepEqual(
    (await mutate(admin.verified, "saveAdminMcpSettings", settings)).result,
    { ok: true }
  );
  const before = Date.now();
  const first = (await mutate(admin.verified, "grantAdminMcpPass", target))
    .result;
  const second = (await mutate(admin.verified, "grantAdminMcpPass", target))
    .result;
  assert.ok(first.expiresAt >= before + 86_400_000);
  assert.equal(second.expiresAt - first.expiresAt, 86_400_000);
  assert.equal(
    await w.db
      .prepare(
        "SELECT COUNT(*) AS n FROM admin_audit_log WHERE actor_user_id=? AND action='mcp.pass_granted'"
      )
      .bind(admin.id)
      .first("n"),
    2
  );
});

async function snapshot(
  db,
  userId,
  generationId,
  packId,
  batchId,
  codeId,
  modelId
) {
  const result = await db
    .prepare(`SELECT
    (SELECT count(*) FROM admin_audit_log) AS audit,
    (SELECT count(*) FROM credit_entry WHERE user_id=?1) AS entries,
    coalesce((SELECT balance FROM credit_account WHERE user_id=?1), 0) AS balance,
    (SELECT status FROM generation WHERE id=?2) AS task,
    (SELECT name FROM credit_package WHERE id=?3) AS pack,
    (SELECT count(*) FROM redeem_batch WHERE package_id=?3 AND id<>?4) AS new_batches,
    (SELECT state FROM redeem_code WHERE id=?5) AS code,
    (SELECT cost FROM model_settings WHERE id=?6) AS model,
    (SELECT generation_enabled FROM shop_settings WHERE id=1) AS generation_enabled,
    (SELECT require_invitation FROM shop_settings WHERE id=1) AS require_invitation,
    (SELECT shop_url FROM shop_settings WHERE id=1) AS shop_url,
    (SELECT signup_credits FROM shop_settings WHERE id=1) AS signup_credits`)
    .bind(userId, generationId, packId, batchId, codeId, modelId)
    .first();
  return result;
}

// biome-ignore lint/style/noDoneCallback: Node's first test argument is its context; tests complete when the Promise settles.
test("admin HTTP: business RPCs, invitation management, session gate, and CSV export", async (t) => {
  const worker = await createHttpWorker();
  t.after(() => worker.dispose());
  const { db } = worker;
  const a = await signUp(worker, "Gate customer A");
  const b = await signUp(worker, "Gate customer B");
  const admin = await adminSessions(worker);
  await t.test(
    "admin login renders the MFA form and requires verification",
    async () => {
      assert.equal(admin.pendingAdmin.status, 307);
      const loginUrl = new URL(
        admin.pendingAdmin.headers.get("location"),
        "https://imagenation-gate.example.test"
      );
      assert.equal(loginUrl.pathname, "/auth");
      assert.equal(loginUrl.searchParams.get("next"), "/admin");

      const loginPage = await worker.request(
        `${loginUrl.pathname}${loginUrl.search}`
      );
      assert.equal(loginPage.status, 200);
      assert.match(await loginPage.text(), signInHeading);
      const signupPage = await worker.request("/auth");
      assert.equal(signupPage.status, 200);
      assert.match(await signupPage.text(), signupHeading);
      assert.equal(admin.challengePage.status, 200);
      const challengeHtml = await admin.challengePage.text();
      assert.match(challengeHtml, verificationHeading);
      assert.doesNotMatch(challengeHtml, signupHeading);
      assert.equal(admin.verifiedAdmin.status, 200);
      assert.match(await admin.verifiedAdmin.text(), adminHeading);

      const customerAdmin = await worker.request("/admin", {
        cookie: a.jar.header,
      });
      assert.equal(customerAdmin.status, 307);
      assert.equal(
        new URL(customerAdmin.headers.get("location"), loginUrl).pathname,
        "/account"
      );
    }
  );
  const deniedActors = [
    ["anonymous", undefined, sessionMissing, 401],
    ["customer A", a.jar.header, mfaRequired, 403],
    ["customer B", b.jar.header, mfaRequired, 403],
    ["admin session without proof", admin.preMfa, mfaRequired, 403],
    ["outstanding MFA challenge", admin.challengePending, sessionMissing, 401],
    ["signed-out admin session", admin.revoked, sessionMissing, 401],
  ];

  const packId = crypto.randomUUID();
  const generationId = crypto.randomUUID();
  const modelId = "mock-general";
  const requestId = crypto.randomUUID();
  await db
    .prepare(`INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at)
    VALUES (?,'Gate initial pack','1.00',3,1,?)`)
    .bind(packId, Date.now())
    .run();

  const setupBatch = await worker.serverFn("generateBatch", {
    cookie: admin.verified,
    data: { count: 1, packageId: packId },
    method: POST,
  });
  const setupBatchResult = await readServerFn(setupBatch);
  assert.ok(
    setupBatchResult.result?.id,
    "verified admin created test fixture batch over HTTP"
  );
  const batchId = setupBatchResult.result.id;
  const codeId = await db
    .prepare("SELECT id FROM redeem_code WHERE batch_id=?")
    .bind(batchId)
    .first("id");
  assert.ok(codeId);
  await db
    .prepare(`INSERT INTO generation (id,user_id,status,model,prompt,credit_cost,
    aspect_ratio,resolution,mcp_phase,mcp_due,created_at,updated_at)
    VALUES (?,?,'pending',?,'Synthetic admin HTTP fixture',2,'1:1','1024x1024','queued',?,?,?)`)
    .bind(
      generationId,
      a.user.id,
      modelId,
      Date.now() + 3_600_000,
      Date.now(),
      Date.now()
    )
    .run();

  const reads = [
    ["listInvitationBatches", undefined, (value) => Array.isArray(value.rows)],
    ["ensureAdmin", undefined, (value) => value.user.role === "admin"],
    [
      "listAccounts",
      { q: "Gate customer B" },
      (value) => value.rows.some((row) => row.id === b.user.id),
    ],
    [
      "listAdminTasks",
      { state: "queued" },
      (value) => value.rows.some((row) => row.id === generationId),
    ],
    [
      "listAdminLedger",
      { reason: "adjustment" },
      (value) => Array.isArray(value.rows),
    ],
    ["listModelsForAdmin", undefined, (value) => Array.isArray(value)],
    [
      "getCardAdmin",
      undefined,
      (value) => value.cards.some((row) => row.id === codeId),
    ],
    ["getAdminOverview", "today", (value) => value.range === "today"],
    [
      "getAdminSettings",
      undefined,
      (value) =>
        value.settings.generation_enabled === 1 &&
        value.settings.require_invitation === 0,
    ],
    [
      "getAdminKeyPool",
      undefined,
      (value) => value.keys?.some((key) => key.id === keyId && key.enabled),
    ],
  ];
  const writes = [
    [
      "generateInvitationBatch",
      { count: 3, note: "HTTP invitations" },
      "invitation.batch.generated",
    ],
    [
      "adjustAccountCredits",
      { credits: 8, note: "Synthetic HTTP gate", requestId, userId: a.user.id },
      "credits.adjusted",
    ],
    ["cancelAdminTask", generationId, "generation.cancelled"],
    ["recheckChannel", keyId, "channel.rechecked"],
    ["toggleKey", { enabled: false, id: keyId }, "channel.toggled"],
    [
      "saveModel",
      { cost: 13, enabled: true, id: modelId, label: "Gate model" },
      "model.saved",
    ],
    [
      "savePack",
      {
        credits: 5,
        enabled: true,
        id: packId,
        name: "Gate updated pack",
        price: "2.00",
      },
      "pack.saved",
    ],
    ["generateBatch", { count: 1, packageId: packId }, "redeem.batch.created"],
    ["invalidateCode", codeId, "redeem.code.voided"],
    [
      "saveSettings",
      {
        enabled: false,
        requireInvitation: true,
        shopUrl: "https://shop.example.test/",
        signupCredits: 0,
      },
      "settings.updated",
    ],
    ["wakeQueue", undefined, "queue.woken"],
  ];

  const before = await snapshot(
    db,
    a.user.id,
    generationId,
    packId,
    batchId,
    codeId,
    modelId
  );
  for (const [name, data, method] of [
    ...reads.map(([route, input]) => [route, input, "GET"]),
    ...writes.map(([route, input]) => [route, input, POST]),
    ["viewInvitationBatchCodes", { batchId }, POST],
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: Serial subtests keep each HTTP endpoint's result readable in TAP evidence.
    await t.test(`${method} ${name}: six denied identities`, async () => {
      await Promise.all(
        deniedActors.map(async ([label, cookie, error]) => {
          const response = await worker.serverFn(name, {
            cookie,
            data,
            method,
          });
          const rpc = await readServerFn(response);
          assert.equal(
            rpc.result,
            undefined,
            `${label}: no RPC result (HTTP ${response.status})`
          );
          assert.match(
            rpc.error?.message ?? "",
            error,
            `${label}: expected application denial (HTTP ${response.status})`
          );
        })
      );
    });
  }
  const afterDenials = await snapshot(
    db,
    a.user.id,
    generationId,
    packId,
    batchId,
    codeId,
    modelId
  );
  assert.deepEqual(
    afterDenials,
    before,
    "denied writes did not change synthetic business state or audit count"
  );

  await t.test(
    "GET /api/admin/batches/$id: six denied identities and approved private CSV",
    async () => {
      const path = `/api/admin/batches/${batchId}`;
      await Promise.all(
        deniedActors.map(async ([label, cookie, , status]) => {
          const response = await worker.request(path, { cookie });
          assert.equal(response.status, status, label);
          assert.equal(
            response.headers.get("content-disposition"),
            null,
            label
          );
        })
      );
      const response = await worker.request(path, { cookie: admin.verified });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.match(
        response.headers.get("content-disposition") ?? "",
        csvAttachment
      );
      assert.match(response.headers.get("content-type") ?? "", csvContentType);
      const lines = (await response.text()).trim().split(lineBreak);
      assert.equal(lines[0], "code,credits,mcp_pass_hours");
      assert.equal(lines.length, 2);
      assert.deepEqual(lines[1].split(",").slice(1), ["3", "0"]);
    }
  );

  for (const [name, data, verify] of reads) {
    // biome-ignore lint/performance/noAwaitInLoops: Keep named, serial endpoint evidence.
    await t.test(`GET ${name}: MFA-verified admin`, async () => {
      const response = await worker.serverFn(name, {
        cookie: admin.verified,
        data,
      });
      const rpc = await readServerFn(response);
      assert.equal(response.status, 200);
      assert.equal(rpc.error, undefined);
      assert.ok(rpc.result !== undefined && verify(rpc.result));
    });
  }

  for (const [name, data, action] of writes) {
    // biome-ignore lint/performance/noAwaitInLoops: Use serial writes; the channel recheck must precede toggling it off.
    await t.test(`POST ${name}: MFA-verified admin and audit row`, async () => {
      const response = await worker.serverFn(name, {
        cookie: admin.verified,
        data,
        method: POST,
      });
      const rpc = await readServerFn(response);
      assert.equal(response.status, 200);
      assert.equal(rpc.error, undefined);
      assert.ok(rpc.result?.ok || rpc.result?.id || rpc.result?.batchId);
      if (name === "generateInvitationBatch") {
        assert.equal(rpc.result.codes.length, data.count);
        assert.equal(new Set(rpc.result.codes).size, data.count);
        assert.equal(
          rpc.result.csv,
          `邀请码\n${rpc.result.codes.join("\n")}\n`
        );
        const stored = await db
          .prepare("SELECT code_hash FROM invitation_code WHERE batch_id=?")
          .bind(rpc.result.batchId)
          .all();
        assert.equal(stored.results.length, data.count);
        assert.ok(
          stored.results.every((row) => sha256Pattern.test(row.code_hash))
        );
        const invitationBatchId = rpc.result.batchId;
        const list = await worker.serverFn("listInvitationBatches", {
          cookie: admin.verified,
        });
        const summary = (await readServerFn(list)).result.rows.find(
          (row) => row.id === invitationBatchId
        );
        assert.equal(summary.recoverable, true);
        assert.equal(summary.codes, undefined);
        assert.equal(summary.encryptedCodes, undefined);

        const reveal = await worker.serverFn("viewInvitationBatchCodes", {
          cookie: admin.verified,
          data: { batchId: invitationBatchId },
          method: POST,
        });
        assert.equal(reveal.status, 200);
        assert.equal(reveal.headers.get("cache-control"), "private, no-store");
        assert.deepEqual((await readServerFn(reveal)).result, rpc.result);
        const viewed = await db
          .prepare(
            "SELECT target_id FROM admin_audit_log WHERE actor_user_id=? AND action='invitation.batch.viewed'"
          )
          .bind(admin.id)
          .first("target_id");
        assert.equal(viewed, invitationBatchId);
      }
      const count = await db
        .prepare(
          "SELECT count(*) AS n FROM admin_audit_log WHERE actor_user_id=? AND action=?"
        )
        .bind(admin.id, action)
        .first("n");
      assert.equal(count, action === "redeem.batch.created" ? 2 : 1);
    });
  }

  await t.test(
    "MCP channel toggle is visible via authorized status RPC",
    async () => {
      const response = await worker.serverFn("getAdminKeyPool", {
        cookie: admin.verified,
      });
      const rpc = await readServerFn(response);
      assert.equal(response.status, 200);
      const channel = rpc.result?.keys?.find((key) => key.id === keyId);
      assert.equal(channel?.enabled, false);
    }
  );

  await t.test(
    "POST saveSettings: signup grants remain disabled before mailbox verification",
    async () => {
      const response = await worker.serverFn("saveSettings", {
        cookie: admin.verified,
        data: {
          enabled: false,
          requireInvitation: true,
          shopUrl: "https://shop.example.test/",
          signupCredits: 1,
        },
        method: POST,
      });
      const rpc = await readServerFn(response);
      assert.equal(rpc.result, undefined);
      assert.ok(rpc.error);
      const grants = await db
        .prepare("SELECT signup_credits FROM shop_settings WHERE id=1")
        .first("signup_credits");
      assert.equal(grants, 0);
    }
  );

  const settled = await snapshot(
    db,
    a.user.id,
    generationId,
    packId,
    batchId,
    codeId,
    modelId
  );
  assert.deepEqual(settled, {
    audit: before.audit + writes.length + 1, // Includes reopening the invitation batch.
    balance: before.balance + 10,
    code: "void",
    entries: before.entries + 2,
    generation_enabled: 0,
    model: 13,
    new_batches: 1,
    pack: "Gate updated pack",
    require_invitation: 1,
    shop_url: "https://shop.example.test/",
    signup_credits: 0,
    task: "failed",
  });
  const replay = await worker.serverFn("adjustAccountCredits", {
    cookie: admin.verified,
    data: writes.find(([name]) => name === "adjustAccountCredits")[1],
    method: POST,
  });
  assert.ok((await readServerFn(replay)).result?.ok);
  assert.deepEqual(
    await snapshot(
      db,
      a.user.id,
      generationId,
      packId,
      batchId,
      codeId,
      modelId
    ),
    settled
  );
});

test("admin HTTP: MFA-protected day-card creation, edits, benefit snapshots, CSV exports and redemption", async () => {
  const worker = await createHttpWorker();
  try {
    const admin = await adminSessions(worker);
    const member = await signUp(worker, "Admin day-card customer");
    const pack = {
      credits: 0,
      enabled: true,
      mcpPassHours: 24,
      name: "HTTP day card",
      price: "1.00",
    };
    const mutate = async (cookie, name, data) =>
      readServerFn(await worker.serverFn(name, { cookie, data, method: POST }));
    const load = async () =>
      (
        await readServerFn(
          await worker.serverFn("getCardAdmin", { cookie: admin.verified })
        )
      ).result;
    const packageCount = await worker.db
      .prepare("SELECT COUNT(*) AS n FROM credit_package")
      .first("n");
    const denied = await Promise.all(
      [admin.preMfa, member.jar.header].map((cookie) =>
        mutate(cookie, "savePack", pack)
      )
    );
    assert.ok(
      denied.every(
        (response) => response.result === undefined && response.error
      )
    );
    for (const response of denied) {
      assert.match(response.error.message, mfaRequired);
    }
    assert.equal(
      await worker.db
        .prepare("SELECT COUNT(*) AS n FROM credit_package")
        .first("n"),
      packageCount
    );
    assert.deepEqual((await mutate(admin.verified, "savePack", pack)).result, {
      ok: true,
    });
    const created = (await load()).packs.find(({ name }) => name === pack.name);
    assert.ok(created?.id);
    assert.equal(created.credits, 0);
    assert.equal(created.mcp_pass_hours, 24);
    assert.equal(created.enabled, 1);
    const update = { ...pack, id: created.id };
    const invalidBenefits = [
      { credits: 0, mcpPassHours: 0 },
      { credits: 1, mcpPassHours: -1 },
      { credits: 1, mcpPassHours: 0.5 },
      { credits: 1, mcpPassHours: 8761 },
      { credits: 1, mcpPassHours: "24" },
      { credits: 1, mcpPassHours: null },
    ];
    const invalid = await Promise.all(
      invalidBenefits.map((benefits) =>
        mutate(admin.verified, "savePack", { ...update, ...benefits })
      )
    );
    assert.ok(
      invalid.every(
        (response) => response.result === undefined && response.error
      )
    );
    assert.deepEqual(
      (await load()).packs.find(({ id }) => id === created.id),
      created
    );
    assert.equal(
      await worker.db
        .prepare(
          "SELECT COUNT(*) AS n FROM admin_audit_log WHERE action='pack.saved' AND target_id=?"
        )
        .bind(created.id)
        .first("n"),
      1,
      "invalid benefit writes do not persist or create a success audit"
    );
    const pureBatch = await mutate(admin.verified, "generateBatch", {
      count: 2,
      packageId: created.id,
    });
    assert.equal(pureBatch.error, undefined);
    assert.ok(pureBatch.result?.id);
    const batchPath = `/api/admin/batches/${pureBatch.result.id}`;
    const noMfaExport = await worker.request(batchPath, {
      cookie: admin.preMfa,
    });
    assert.equal(noMfaExport.status, 403);
    assert.equal(noMfaExport.headers.get("content-disposition"), null);
    const pureExport = await worker.request(batchPath, {
      cookie: admin.verified,
    });
    assert.equal(pureExport.status, 200);
    assert.equal(pureExport.headers.get("cache-control"), "private, no-store");
    assert.match(pureExport.headers.get("content-type") ?? "", csvContentType);
    assert.match(
      pureExport.headers.get("content-disposition") ?? "",
      csvAttachment
    );
    const pureCsv = await pureExport.text();
    const [header, ...pureRows] = pureCsv
      .trim()
      .split(lineBreak)
      .map((line) => line.split(","));
    assert.deepEqual(header, ["code", "credits", "mcp_pass_hours"]);
    assert.equal(pureRows.length, 2);
    assert.equal(new Set(pureRows.map(([code]) => code)).size, 2);
    assert.ok(pureRows.every((row) => row[1] === "0" && row[2] === "24"));
    const cardSnapshot = (await load()).cards.filter(
      (card) => card.batch_id === pureBatch.result.id
    );
    assert.equal(cardSnapshot.length, 2);
    assert.ok(
      cardSnapshot.every(
        (card) => card.credits === 0 && card.mcp_pass_hours === 24
      )
    );

    const mixed = { ...update, credits: 5, mcpPassHours: 48, price: "2.00" };
    const noMfaEdit = await mutate(admin.preMfa, "savePack", mixed);
    assert.equal(noMfaEdit.result, undefined);
    assert.match(noMfaEdit.error?.message ?? "", mfaRequired);
    assert.deepEqual(
      (await load()).packs.find(({ id }) => id === created.id),
      created
    );
    assert.deepEqual((await mutate(admin.verified, "savePack", mixed)).result, {
      ok: true,
    });
    const edited = (await load()).packs.find(({ id }) => id === created.id);
    assert.equal(edited.credits, 5);
    assert.equal(edited.mcp_pass_hours, 48);
    assert.equal(edited.display_price, "2.00");
    assert.deepEqual(
      (await load()).cards.filter(
        (card) => card.batch_id === pureBatch.result.id
      ),
      cardSnapshot,
      "editing the package must not rewrite existing card benefits"
    );
    const unchangedExport = await worker.request(batchPath, {
      cookie: admin.verified,
    });
    assert.equal(unchangedExport.status, 200);
    assert.equal(await unchangedExport.text(), pureCsv);
    const mixedBatch = await mutate(admin.verified, "generateBatch", {
      count: 1,
      packageId: created.id,
    });
    assert.equal(mixedBatch.error, undefined);
    assert.ok(mixedBatch.result?.id);
    const mixedExport = await worker.request(
      `/api/admin/batches/${mixedBatch.result.id}`,
      { cookie: admin.verified }
    );
    assert.equal(mixedExport.status, 200);
    const mixedLines = (await mixedExport.text()).trim().split(lineBreak);
    assert.equal(mixedLines[0], "code,credits,mcp_pass_hours");
    assert.equal(mixedLines.length, 2);
    const [mixedCode, ...mixedBenefits] = mixedLines[1].split(",");
    assert.deepEqual(mixedBenefits, ["5", "48"]);
    const firstRedeem = await worker.request("/api/redeem", {
      body: { code: pureRows[0][0] },
      cookie: member.jar.header,
    });
    assert.equal(firstRedeem.status, 200);
    const first = await firstRedeem.json();
    const redeemedAt = await worker.db
      .prepare(
        "SELECT redeemed_at FROM redeem_code WHERE batch_id=? AND state='redeemed'"
      )
      .bind(pureBatch.result.id)
      .first("redeemed_at");
    assert.deepEqual(first, {
      balance: 0,
      credits: 0,
      mcpAccessExpiresAt: redeemedAt + 86_400_000,
      mcpPassHours: 24,
    });
    const secondRedeem = await worker.request("/api/redeem", {
      body: { code: mixedCode },
      cookie: member.jar.header,
    });
    assert.equal(secondRedeem.status, 200);
    const second = await secondRedeem.json();
    assert.deepEqual(second, {
      balance: 5,
      credits: 5,
      mcpAccessExpiresAt: first.mcpAccessExpiresAt + 2 * 86_400_000,
      mcpPassHours: 48,
    });
    assert.equal(
      await worker.db
        .prepare("SELECT mcp_access_expires_at FROM user WHERE id=?")
        .bind(member.user.id)
        .first("mcp_access_expires_at"),
      second.mcpAccessExpiresAt
    );
    assert.deepEqual(
      (
        await worker.db
          .prepare("SELECT delta FROM credit_entry WHERE user_id=?")
          .bind(member.user.id)
          .all()
      ).results,
      [{ delta: 5 }]
    );
    const remainingExport = await worker.request(batchPath, {
      cookie: admin.verified,
    });
    assert.equal(remainingExport.status, 200);
    assert.deepEqual((await remainingExport.text()).trim().split(lineBreak), [
      "code,credits,mcp_pass_hours",
      pureRows[1].join(","),
    ]);
    assert.equal(
      await worker.db
        .prepare(
          "SELECT COUNT(*) AS n FROM admin_audit_log WHERE actor_user_id=? AND action='pack.saved' AND target_id=?"
        )
        .bind(admin.id, created.id)
        .first("n"),
      2
    );
  } finally {
    await worker.dispose();
  }
});

test("MFA-verified admins can save, validate and clear a package purchase URL", async () => {
  const worker = await createHttpWorker();
  try {
    const { verified: cookie } = await adminSessions(worker);
    const pack = {
      credits: 100,
      enabled: false,
      name: "购买链接测试",
      price: "¥9.90",
    };
    const purchaseUrl = "https://shop.example.test/goods/100";
    const save = async (data) => {
      const response = await worker.serverFn("savePack", {
        cookie,
        data,
        method: POST,
      });
      return readServerFn(response);
    };
    const loadPack = async () => {
      const response = await worker.serverFn("getCardAdmin", { cookie });
      assert.equal(response.status, 200);
      const { result } = await readServerFn(response);
      return result.packs.find(({ name }) => name === pack.name);
    };

    assert.deepEqual(
      (await save({ ...pack, purchaseUrl: ` ${purchaseUrl} ` })).result,
      { ok: true }
    );
    const created = await loadPack();
    assert.equal(created.purchaseUrl, purchaseUrl);
    assert.equal(created.enabled, 0);
    const update = { ...pack, id: created.id };

    await Promise.all(
      [
        "javascript:alert(1)",
        "http://shop.example.test",
        "https://user:pass@shop.example.test",
        "https:///shop.example.test",
        "not a url",
      ].map(async (unsafe) => {
        const rpc = await save({ ...update, purchaseUrl: unsafe });
        assert.equal(rpc.result, undefined);
        assert.ok(rpc.error?.message.includes("请填写有效的 HTTPS 购买链接"));
      })
    );
    assert.equal((await loadPack()).purchaseUrl, purchaseUrl);

    const replacement = "https://shop.example.test/goods/replacement";
    assert.deepEqual(
      (await save({ ...update, purchaseUrl: replacement })).result,
      { ok: true }
    );
    assert.deepEqual((await save(update)).result, { ok: true });
    assert.equal((await loadPack()).purchaseUrl, replacement);
    assert.deepEqual((await save({ ...update, purchaseUrl: "" })).result, {
      ok: true,
    });
    assert.equal((await loadPack()).purchaseUrl, "");
  } finally {
    await worker.dispose();
  }
});

async function waitForGeneration(worker, id, cookie) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: Poll the same job as the scheduler advances.
    const response = await worker.request(`/api/generations/${id}`, { cookie });
    precondition(
      response.ok,
      `Synthetic generation poll returned ${response.status}`
    );
    const result = await response.json();
    if (["failed", "succeeded"].includes(result.generation.status)) {
      return result;
    }
    await sleep(250);
  }
  throw new Error("Synthetic generation did not settle");
}

test("verified admins generate at zero balance and can adjust their own credits", async () => {
  const worker = await createHttpWorker();
  try {
    const { db } = worker;
    const admin = await adminSessions(worker);
    const model = "mock-general";
    await db
      .prepare(
        "INSERT INTO model_settings(id,label,cost,enabled) VALUES(?,?,?,1)"
      )
      .bind(model, "Synthetic", 2)
      .run();

    const home = await worker.request("/", { cookie: admin.verified });
    assert.equal(home.status, 200);
    assert.match(await home.text(), freeGenerationLabel);
    const unverifiedHome = await worker.request("/", { cookie: admin.preMfa });
    assert.doesNotMatch(await unverifiedHome.text(), freeGenerationLabel);
    const accounts = await worker.request("/admin/accounts", {
      cookie: admin.verified,
    });
    assert.equal(accounts.status, 200);
    const accountsHtml = await accounts.text();
    assert.match(accountsHtml, findOwnAccountLabel);
    assert.match(accountsHtml, ownAccountBadge);

    function generate(cookie, prompt, key = crypto.randomUUID()) {
      return worker.request("/api/generate", {
        body: { model, prompt, size: "1024x1024" },
        cookie,
        headers: { "Idempotency-Key": key },
      });
    }

    const blocked = await generate(admin.preMfa, "unverified session");
    assert.equal(blocked.status, 402);
    const retryKey = crypto.randomUUID();
    const successPrompt = "synthetic free generation";
    const accepted = await generate(admin.verified, successPrompt, retryKey);
    assert.equal(accepted.status, 202);
    const { balance, generation } = await accepted.json();
    assert.equal(balance, 0);
    assert.equal(generation.creditCost, 0);

    const replay = await generate(admin.verified, successPrompt, retryKey);
    assert.equal((await replay.json()).generation.id, generation.id);
    const rendered = await waitForGeneration(
      worker,
      generation.id,
      admin.verified
    );
    assert.equal(rendered.generation.status, "succeeded");
    assert.equal(rendered.balance, 0);

    const rejectedJob = await generate(admin.verified, "synthetic [fail]");
    assert.equal(rejectedJob.status, 202);
    const failedId = (await rejectedJob.json()).generation.id;
    const failed = await waitForGeneration(worker, failedId, admin.verified);
    assert.equal(failed.generation.status, "failed");
    assert.equal(failed.generation.refunded, false);
    assert.doesNotMatch(failed.generation.errorMessage, refundedLabel);
    assert.equal(failed.balance, 0);
    const freeLedger = await db
      .prepare("SELECT count(*) AS count FROM credit_entry WHERE user_id=?")
      .bind(admin.id)
      .first("count");
    assert.equal(freeLedger, 0);

    const selfAdjustment = await worker.serverFn("adjustAccountCredits", {
      cookie: admin.verified,
      data: {
        credits: 15,
        note: "Synthetic self-adjustment",
        requestId: crypto.randomUUID(),
        userId: admin.id,
      },
      method: POST,
    });
    assert.ok((await readServerFn(selfAdjustment)).result?.ok);
    const summary = await worker.serverFn("getBalanceSummary", {
      cookie: admin.verified,
    });
    assert.deepEqual((await readServerFn(summary)).result, {
      balance: 15,
      creditExempt: true,
      signedIn: true,
    });
    const audit = await db
      .prepare(
        "SELECT actor_user_id, target_id FROM admin_audit_log WHERE action='credits.adjusted'"
      )
      .first();
    assert.deepEqual(audit, { actor_user_id: admin.id, target_id: admin.id });
  } finally {
    await worker.dispose();
  }
});

// biome-ignore lint/style/noDoneCallback: Node's test context carries serial HTTP subtests.
test("admin user controls: exact history, private images, bans, revocation and deletion", async (t) => {
  const worker = await createHttpWorker();
  t.after(() => worker.dispose());
  const a = await signUp(worker, "Managed customer");
  const b = await signUp(worker, "Other customer");
  const admin = await adminSessions(worker);
  const now = Date.now();
  const recentId = crypto.randomUUID();
  const expiredId = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  const key = `generations/${a.user.id}/${recentId}.png`;
  await worker.db.batch([
    ...[
      [recentId, a.user.id, now, key],
      [expiredId, a.user.id, now - 3 * 86_400_000 - 1000, key],
      [otherId, b.user.id, now, null],
    ].map(([id, userId, completed, objectKey]) =>
      worker.db
        .prepare(`INSERT INTO generation
        (id,user_id,prompt,model,aspect_ratio,resolution,credit_cost,status,object_key,created_at,updated_at,completed_at)
        VALUES(?,?,'Synthetic customer prompt','mock-art','1:1','1024x1024',0,'succeeded',?,?,?,?)`)
        .bind(id, userId, objectKey, completed, completed, completed)
    ),
    worker.db
      .prepare(
        "INSERT INTO image_reservation(generation_id,object_key,bytes) VALUES(?,?,5)"
      )
      .bind(recentId, key),
  ]);
  await worker.bucket.put(key, "image", {
    httpMetadata: { contentType: "image/png" },
  });
  const rpc = async (
    name,
    data,
    { cookie = admin.verified, method = "GET" } = {}
  ) => {
    const response = await worker.serverFn(name, { cookie, data, method });
    return readServerFn(response);
  };
  const mutate = async (name, data) => {
    const result = await rpc(name, data, { method: POST });
    assert.equal(result.error, undefined, result.error?.message);
    return result.result;
  };

  await t.test(
    "all new RPCs and images reject anonymous, customers, pending MFA and revoked admins",
    async () => {
      const actors = [
        [undefined, 401],
        [a.jar.header, 403],
        [b.jar.header, 403],
        [admin.preMfa, 403],
        [admin.challengePending, 401],
        [admin.revoked, 401],
      ];
      const endpoints = [
        ["getAdminUser", a.user.id, "GET"],
        [
          "setAdminUserBan",
          { banned: true, reason: "Denied ban", userId: a.user.id },
          POST,
        ],
        ["revokeAdminUserSessions", a.user.id, POST],
        ["deleteAdminUser", { email: a.email, userId: a.user.id }, POST],
      ];
      await Promise.all(
        actors.map(async ([cookie, status]) => {
          await Promise.all(
            endpoints.map(async ([name, data, method]) => {
              // Pass cookie explicitly to keep anonymous distinct from the helper's default.
              const result = await readServerFn(
                await worker.serverFn(name, { cookie, data, method })
              );
              assert.equal(result.result, undefined);
              assert.ok(result.error);
            })
          );
          const response = await worker.request(
            `/api/admin/images/${recentId}`,
            { cookie }
          );
          assert.equal(response.status, status);
        })
      );
      assert.equal(
        await worker.db
          .prepare("SELECT COUNT(*) AS n FROM admin_audit_log")
          .first("n"),
        0
      );
      assert.equal(
        await worker.db
          .prepare("SELECT banned FROM user WHERE id=?")
          .bind(a.user.id)
          .first("banned"),
        0
      );
    }
  );

  await t.test(
    "verified administrator sees exact owner history and audited private images within three days",
    async () => {
      const details = (await rpc("getAdminUser", a.user.id)).result;
      assert.equal(details.user.id, a.user.id);
      assert.equal(details.user.sessions, 1);
      assert.deepEqual(
        details.tasks.map((task) => task.id),
        [recentId]
      );
      assert.equal(details.tasks[0].prompt, "Synthetic customer prompt");
      assert.equal(details.tasks[0].imageUrl, `/api/admin/images/${recentId}`);
      assert.equal(details.user.password, undefined);
      const tasks = (await rpc("listAdminTasks", { userId: a.user.id })).result;
      assert.deepEqual(
        tasks.rows.map((task) => task.id),
        [recentId]
      );
      const accounts = (await rpc("listAccounts", { q: a.email })).result;
      assert.equal(accounts.rows[0].banned, false);
      const page = await worker.request(`/admin/users/${a.user.id}`, {
        cookie: admin.verified,
      });
      assert.equal(page.status, 200);
      assert.ok((await page.text()).includes("最近生图记录"));
      const preview = await worker.request(`/api/admin/images/${recentId}`, {
        cookie: admin.verified,
      });
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get("cache-control"), "private, no-store");
      assert.equal(preview.headers.get("content-type"), "image/png");
      assert.equal(preview.headers.get("x-content-type-options"), "nosniff");
      assert.equal(await preview.text(), "image");
      const download = await worker.request(
        `/api/admin/images/${recentId}?download=1`,
        { cookie: admin.verified }
      );
      assert.equal(download.status, 200);
      assert.ok(
        download.headers.get("content-disposition").includes(`${recentId}.png`)
      );
      const expired = await worker.request(`/api/admin/images/${expiredId}`, {
        cookie: admin.verified,
      });
      assert.equal(expired.status, 404);
      const ordinaryRoute = await worker.request(`/images/${key}`, {
        cookie: admin.verified,
      });
      assert.equal(ordinaryRoute.status, 404);
      const unrelated = await worker.request(`/images/${key}`, {
        cookie: b.jar.header,
      });
      assert.equal(unrelated.status, 404);
      const audit = await worker.db
        .prepare(
          "SELECT action FROM admin_audit_log WHERE target_id=? ORDER BY action"
        )
        .bind(recentId)
        .all();
      assert.deepEqual(
        audit.results.map((event) => event.action),
        ["image.downloaded", "image.viewed"]
      );
    }
  );

  await t.test(
    "administrator accounts reject all destructive controls",
    async () => {
      for (const [name, data] of [
        [
          "setAdminUserBan",
          { banned: true, reason: "Cannot ban self", userId: admin.id },
        ],
        ["revokeAdminUserSessions", admin.id],
        ["deleteAdminUser", { email: "admin@example.test", userId: admin.id }],
      ]) {
        // biome-ignore lint/performance/noAwaitInLoops: Serial mutations verify each independent account protection.
        const result = await rpc(name, data, { method: POST });
        assert.ok(result.error?.message.includes("受保护"));
      }
    }
  );

  let currentCookie = a.jar.header;
  const login = () =>
    worker.request("/api/auth/sign-in/email", {
      body: { email: a.email, password: a.password },
      headers: { "CF-Connecting-IP": "192.0.2.201" },
    });
  await t.test(
    "session revocation is immediate and allows a later fresh login",
    async () => {
      await mutate("revokeAdminUserSessions", a.user.id);
      const stale = await worker.request("/api/auth/get-session", {
        cookie: currentCookie,
      });
      assert.equal(await stale.json(), null);
      const response = await login();
      assert.equal(response.status, 200);
      const jar = new CookieJar();
      jar.add(response);
      currentCookie = jar.header;
    }
  );

  await t.test(
    "ban immediately invalidates old login and blocks login, generation and redemption",
    async () => {
      await mutate("setAdminUserBan", {
        banned: true,
        reason: "Synthetic policy test",
        userId: a.user.id,
      });
      const stale = await worker.request("/api/auth/get-session", {
        cookie: currentCookie,
      });
      assert.equal(await stale.json(), null);
      const denied = await login();
      assert.equal(denied.status, 403);
      const generated = await worker.request("/api/generate", {
        body: {
          model: "mock-art",
          prompt: "Should be denied",
          size: "1024x1024",
        },
        cookie: currentCookie,
        headers: { "Idempotency-Key": crypto.randomUUID() },
      });
      assert.equal(generated.status, 401);
      const redeemed = await worker.request("/api/redeem", {
        body: { code: "TEST-NOT-REAL" },
        cookie: currentCookie,
      });
      assert.equal(redeemed.status, 401);
      assert.ok((await redeemed.json()).error.includes("登录"));
      const details = (await rpc("getAdminUser", a.user.id)).result;
      assert.equal(details.user.banned, 1);
      assert.equal(details.user.sessions, 0);
      assert.ok(
        details.audit.some(
          (entry) =>
            entry.action === "user.banned" &&
            entry.detail === "Synthetic policy test"
        )
      );
      await mutate("setAdminUserBan", {
        banned: false,
        reason: "Synthetic unban",
        userId: a.user.id,
      });
      assert.equal((await login()).status, 200);
    }
  );

  await t.test(
    "deletion checks email, removes user data and leaves durable audit and cleanup reservation",
    async () => {
      const wrong = await rpc(
        "deleteAdminUser",
        { email: b.email, userId: a.user.id },
        { method: POST }
      );
      assert.ok(wrong.error?.message.includes("邮箱"));
      await mutate("deleteAdminUser", { email: a.email, userId: a.user.id });
      assert.equal(
        await worker.db
          .prepare("SELECT COUNT(*) AS n FROM user WHERE id=?")
          .bind(a.user.id)
          .first("n"),
        0
      );
      assert.equal(
        await worker.db
          .prepare("SELECT COUNT(*) AS n FROM generation WHERE user_id=?")
          .bind(a.user.id)
          .first("n"),
        0
      );
      assert.equal(
        await worker.db
          .prepare("SELECT COUNT(*) AS n FROM session WHERE user_id=?")
          .bind(a.user.id)
          .first("n"),
        0
      );
      assert.equal(
        await worker.db
          .prepare(
            "SELECT COUNT(*) AS n FROM admin_audit_log WHERE target_id=? AND action='user.deleted'"
          )
          .bind(a.user.id)
          .first("n"),
        1
      );
      assert.equal(
        await worker.db
          .prepare(
            "SELECT COUNT(*) AS n FROM image_reservation WHERE generation_id=?"
          )
          .bind(recentId)
          .first("n"),
        1
      );
      const image = await worker.request(`/api/admin/images/${recentId}`, {
        cookie: admin.verified,
      });
      assert.equal(image.status, 404);
      const missing = await rpc("getAdminUser", a.user.id);
      assert.ok(missing.error?.message.includes("不存在"));
      assert.equal((await login()).status, 401);
    }
  );
});
