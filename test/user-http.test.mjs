import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { createHttpWorker, readServerFn, signUp } from "./http-worker.mjs";

const ORIGIN = "https://imagenation-gate.example.test";
const DOWNLOAD_NAME_PATTERN = /^attachment; filename="[a-f0-9-]+\.png"$/;

test("history HTTP: hides terminal tasks older than three days and keeps in-flight work", async () => {
  const worker = await createHttpWorker();
  try {
    const actor = await signUp(worker, "Retention HTTP");
    const now = Date.now();
    const old = now - 3 * 24 * 60 * 60 * 1000 - 60_000;
    const rows = [
      { age: old, id: randomUUID(), status: "succeeded" },
      { age: old, id: randomUUID(), status: "failed" },
      { age: old, id: randomUUID(), status: "pending" },
      { age: now, id: randomUUID(), status: "succeeded" },
    ];
    await worker.db.batch(
      rows.map((row) =>
        worker.db
          .prepare(`INSERT INTO generation
        (id,user_id,status,model,prompt,credit_cost,aspect_ratio,resolution,
          object_key,completed_at,created_at,updated_at)
        VALUES (?,?,?,'mock-general','retention fixture',0,'1:1','1024x1024',?,?,?,?)`)
          .bind(
            row.id,
            actor.user.id,
            row.status,
            `generations/${actor.user.id}/${row.id}.png`,
            row.status === "pending" ? null : row.age,
            old,
            now
          )
      )
    );
    const history = await call(worker, "listGenerations", actor);
    assert.equal(history.response.status, 200);
    assert.deepEqual(
      history.value.result.map((row) => row.id).sort(),
      rows
        .slice(2)
        .map((row) => row.id)
        .sort()
    );
    const key = `generations/${actor.user.id}/${rows[0].id}.png`;
    await worker.bucket.put(key, "expired image");
    const image = await worker.request(`/images/${key}`, {
      cookie: actor.jar.header,
    });
    assert.equal(image.status, 404);
    const page = await worker.request("/history", { cookie: actor.jar.header });
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes("保留 3 天"));
  } finally {
    await worker.dispose();
  }
});

async function call(worker, name, actor, data, method = "GET") {
  const response = await worker.serverFn(name, {
    cookie: actor?.jar?.header,
    data,
    method,
  });
  return { response, value: await readServerFn(response) };
}

test("redeem HTTP: zero-credit day cards, concurrent pass stacking, mixed benefits and expired passes", async () => {
  const worker = await createHttpWorker();
  try {
    const actor = await signUp(worker, "Pass redemption fixture");
    const { db } = worker;
    const day = 86_400_000;
    const issue = async (credits, hours) => {
      const packageId = randomUUID();
      const batchId = randomUUID();
      const id = randomUUID();
      const code = randomUUID().replaceAll("-", "").toUpperCase();
      await db.batch([
        db
          .prepare(`INSERT INTO credit_package
          (id,name,display_price,credits,mcp_pass_hours,enabled,created_at)
          VALUES(?,'HTTP pass fixture','1.00',?,?,1,?)`)
          .bind(packageId, credits, hours, Date.now()),
        db
          .prepare(`INSERT INTO redeem_batch(id,package_id,package_name,created_at)
          VALUES(?,?,'HTTP pass fixture',?)`)
          .bind(batchId, packageId, Date.now()),
        db
          .prepare(`INSERT INTO redeem_code
          (id,batch_id,digest,ciphertext,iv,hint,credits,mcp_pass_hours)
          VALUES(?,?,?,'','',?,?,?)`)
          .bind(
            id,
            batchId,
            createHash("sha256").update(code).digest("hex"),
            code.slice(-4),
            credits,
            hours
          ),
      ]);
      return { code, id };
    };
    const redeem = (card) =>
      worker.request("/api/redeem", {
        body: { code: card.code },
        cookie: actor.jar.header,
      });
    const expiresAt = () =>
      db
        .prepare("SELECT mcp_access_expires_at FROM user WHERE id=?")
        .bind(actor.user.id)
        .first("mcp_access_expires_at");
    const firstCard = await issue(0, 24);
    const firstResponse = await redeem(firstCard);
    assert.equal(firstResponse.status, 200);
    const first = await firstResponse.json();
    const firstRedeemedAt = await db
      .prepare("SELECT redeemed_at FROM redeem_code WHERE id=?")
      .bind(firstCard.id)
      .first("redeemed_at");
    assert.deepEqual(first, {
      balance: 0,
      credits: 0,
      mcpAccessExpiresAt: firstRedeemedAt + day,
      mcpPassHours: 24,
    });
    assert.equal(await expiresAt(), first.mcpAccessExpiresAt);
    assert.equal(
      await db
        .prepare("SELECT COUNT(*) AS n FROM credit_entry WHERE user_id=?")
        .bind(actor.user.id)
        .first("n"),
      0,
      "a pure pass must not create a zero-delta credit entry"
    );
    const pass = (await call(worker, "loadAccountMcp", actor)).value.result
      .quota;
    assert.equal(pass.passActive, true);
    assert.equal(pass.dailyLimit, 50);
    assert.equal(pass.dailyLimitExempt, true);
    assert.equal(pass.limit, null);
    assert.equal(pass.remaining, null);
    assert.equal(pass.balance, 0);

    const stackCards = await Promise.all([issue(0, 24), issue(7, 24)]);
    const stackedResponses = await Promise.all(stackCards.map(redeem));
    assert.ok(stackedResponses.every((response) => response.status === 200));
    const stacked = await Promise.all(
      stackedResponses.map((response) => response.json())
    );
    assert.deepEqual(
      stacked.map((receipt) => receipt.credits),
      [0, 7]
    );
    assert.ok(stacked.every((receipt) => receipt.mcpPassHours === 24));
    assert.deepEqual(
      stacked
        .map((receipt) => receipt.mcpAccessExpiresAt)
        .sort((a, b) => a - b),
      [first.mcpAccessExpiresAt + day, first.mcpAccessExpiresAt + 2 * day]
    );
    const extended = first.mcpAccessExpiresAt + 2 * day;
    assert.equal(await expiresAt(), extended);
    assert.equal(
      (await call(worker, "getBalanceSummary", actor)).value.result.balance,
      7
    );
    assert.deepEqual(
      (
        await db
          .prepare(
            "SELECT delta,reason,ref_id FROM credit_entry WHERE user_id=?"
          )
          .bind(actor.user.id)
          .all()
      ).results,
      [{ delta: 7, reason: "purchase", ref_id: stackCards[1].id }]
    );
    const duplicateResponses = await Promise.all([
      redeem(firstCard),
      redeem(stackCards[1]),
    ]);
    assert.ok(duplicateResponses.every((response) => response.status === 400));
    assert.equal(await expiresAt(), extended);
    assert.equal(
      (await call(worker, "getBalanceSummary", actor)).value.result.balance,
      7
    );

    const creditsOnly = await redeem(await issue(3, 0));
    assert.equal(creditsOnly.status, 200);
    assert.deepEqual(await creditsOnly.json(), {
      balance: 10,
      credits: 3,
      // The receipt reports the current account expiry, not a per-code expiry.
      mcpAccessExpiresAt: extended,
      mcpPassHours: 0,
    });
    assert.equal(
      await expiresAt(),
      extended,
      "credits-only redemption does not alter the active pass"
    );

    await db
      .prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
      .bind(Date.now() - day, actor.user.id)
      .run();
    const renewedCard = await issue(0, 24);
    const renewedResponse = await redeem(renewedCard);
    assert.equal(renewedResponse.status, 200);
    const renewed = await renewedResponse.json();
    const renewedAt = await db
      .prepare("SELECT redeemed_at FROM redeem_code WHERE id=?")
      .bind(renewedCard.id)
      .first("redeemed_at");
    assert.deepEqual(renewed, {
      balance: 10,
      credits: 0,
      mcpAccessExpiresAt: renewedAt + day,
      mcpPassHours: 24,
    });
    assert.equal(await expiresAt(), renewedAt + day);
    assert.equal(
      await db
        .prepare("SELECT COUNT(*) AS n FROM credit_entry WHERE user_id=?")
        .bind(actor.user.id)
        .first("n"),
      2
    );
  } finally {
    await worker.dispose();
  }
});

test("user HTTP: identity, ownership, credits, generation, redeem and image gates", async () => {
  const worker = await createHttpWorker();
  try {
    const { db } = worker;
    const missingCaptcha = await worker.request("/api/auth/sign-up/email", {
      body: {
        email: "missing-captcha@example.test",
        name: "Missing captcha",
        password: "Synthetic-password-123!",
      },
      headers: {
        "CF-Connecting-IP": "198.51.100.31",
      },
    });
    assert.equal(missingCaptcha.status, 400);

    const replayToken = worker.captchaToken();
    const signupHeaders = { "CF-Connecting-IP": "198.51.100.32" };
    const firstSignup = await worker.request("/api/auth/sign-up/email", {
      body: {
        email: "first-captcha@example.test",
        name: "First captcha",
        password: "Synthetic-password-123!",
      },
      headers: {
        ...signupHeaders,
        "x-captcha-response": replayToken,
      },
    });
    assert.equal(firstSignup.status, 200);
    const replaySignup = await worker.request("/api/auth/sign-up/email", {
      body: {
        email: "replayed-captcha@example.test",
        name: "Replayed captcha",
        password: "Synthetic-password-123!",
      },
      headers: {
        ...signupHeaders,
        "x-captcha-response": replayToken,
      },
    });
    assert.equal(replaySignup.status, 403);

    const signupRateLimitedIp = "198.51.100.36";
    const signupAttempts = await Promise.all(
      Array.from({ length: 10 }, (_, attempt) =>
        worker.request("/api/auth/sign-up/email", {
          body: {
            email: `blocked-signup-${attempt}@example.test`,
            name: "Blocked signup",
            password: "Synthetic-password-123!",
          },
          headers: {
            "CF-Connecting-IP": signupRateLimitedIp,
            "X-Forwarded-For": `203.0.113.${attempt + 1}`,
          },
        })
      )
    );
    assert.ok(signupAttempts.every((response) => response.status === 400));
    const overLimitSignup = await worker.request("/api/auth/sign-up/email", {
      body: {
        email: "over-limit-signup@example.test",
        name: "Over limit signup",
        password: "Synthetic-password-123!",
      },
      headers: {
        "CF-Connecting-IP": signupRateLimitedIp,
        "X-Forwarded-For": "203.0.113.200",
      },
    });
    assert.equal(overLimitSignup.status, 429);

    const a = await signUp(worker, "HTTP user A", {
      "CF-Connecting-IP": "198.51.100.33",
    });
    const b = await signUp(worker, "HTTP user B", {
      "CF-Connecting-IP": "198.51.100.34",
    });

    const anonymousSession = await call(worker, "getSession");
    assert.equal(anonymousSession.response.status, 200);
    assert.equal(anonymousSession.value.result, null);

    const ownSession = await call(worker, "getSession", a);
    assert.equal(ownSession.response.status, 200);
    assert.equal(ownSession.value.result.user.email, a.email);

    const ownTaskId = randomUUID();
    const ownObjectKey = `generations/${a.user.id}/${ownTaskId}.png`;
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO credit_account(user_id,balance,created_at,updated_at)
       VALUES(?,5,?,?)`
      )
      .bind(a.user.id, now, now)
      .run();
    await db
      .prepare(
        `INSERT INTO credit_entry(id,user_id,delta,reason,ref_type,ref_id,note,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)`
      )
      .bind(
        randomUUID(),
        a.user.id,
        5,
        "grant",
        "signup",
        a.user.id,
        "synthetic fixture",
        now,
        now
      )
      .run();
    await db
      .prepare(
        `INSERT INTO generation
       (id,user_id,status,model,prompt,credit_cost,aspect_ratio,resolution,object_key,completed_at,created_at,updated_at)
       VALUES (?,?,'succeeded','mock-general','synthetic prompt',2,'1:1','1024x1024',?,?,?,?)`
      )
      .bind(ownTaskId, a.user.id, ownObjectKey, now, now, now)
      .run();
    await worker.bucket.put(ownObjectKey, "synthetic-image", {
      httpMetadata: { contentType: "image/png" },
    });

    const history = await call(worker, "listGenerations", a);
    assert.equal(history.response.status, 200);
    assert.equal(history.value.result[0].id, ownTaskId);
    const otherHistory = await call(worker, "listGenerations", b);
    assert.deepEqual(otherHistory.value.result, []);
    const ledger = await call(worker, "listCreditHistory", a);
    assert.equal(ledger.response.status, 200);
    assert.ok(ledger.value.result.some((entry) => entry.delta === 5));
    const otherLedger = await call(worker, "listCreditHistory", b);
    assert.deepEqual(otherLedger.value.result, []);
    const balance = await call(worker, "getBalanceSummary", a);
    assert.deepEqual(balance.value.result, {
      balance: 5,
      creditExempt: false,
      signedIn: true,
    });
    const otherBalance = await call(worker, "getBalanceSummary", b);
    assert.deepEqual(otherBalance.value.result, {
      balance: 0,
      creditExempt: false,
      signedIn: true,
    });

    const ownTask = await worker.request(`/api/generations/${ownTaskId}`, {
      cookie: a.jar.header,
    });
    assert.equal(ownTask.status, 200);
    const crossTask = await worker.request(`/api/generations/${ownTaskId}`, {
      cookie: b.jar.header,
    });
    assert.equal(crossTask.status, 404);
    const anonymousTask = await worker.request(`/api/generations/${ownTaskId}`);
    assert.equal(anonymousTask.status, 401);

    const ownImage = await worker.request(`/images/${ownObjectKey}`, {
      cookie: a.jar.header,
    });
    assert.equal(ownImage.status, 200);
    assert.equal(ownImage.headers.get("content-type"), "image/png");
    assert.equal(ownImage.headers.get("x-content-type-options"), "nosniff");
    assert.equal(ownImage.headers.get("cache-control"), "private, no-store");
    const downloadImage = await worker.request(
      `/images/${ownObjectKey}?download=1`,
      { cookie: a.jar.header }
    );
    assert.match(
      downloadImage.headers.get("content-disposition") ?? "",
      DOWNLOAD_NAME_PATTERN
    );
    const crossImage = await worker.request(`/images/${ownObjectKey}`, {
      cookie: b.jar.header,
    });
    assert.equal(crossImage.status, 404);

    const packageId = randomUUID();
    const code = "0123456789ABCDEF0123456789ABCDEF";
    const digest = createHash("sha256").update(code).digest("hex");
    const batchId = randomUUID();
    const codeId = randomUUID();
    await db
      .prepare(
        "INSERT INTO credit_package(id,name,display_price,credits,enabled,created_at) VALUES(?,?,?,?,1,?)"
      )
      .bind(packageId, "Synthetic pack", "1.00", 3, now)
      .run();
    await db
      .prepare(
        "INSERT INTO redeem_batch(id,package_id,package_name,created_at) VALUES(?,?,?,?)"
      )
      .bind(batchId, packageId, "Synthetic pack", now)
      .run();
    await db
      .prepare(
        "INSERT INTO redeem_code(id,batch_id,digest,ciphertext,iv,hint,credits) VALUES(?,?,?,?,?,?,?)"
      )
      .bind(codeId, batchId, digest, "", "", code.slice(-4), 3)
      .run();
    const anonymousRedeem = await worker.request("/api/redeem", {
      body: { code },
      headers: { origin: ORIGIN },
    });
    assert.equal(anonymousRedeem.status, 401);
    assert.ok((await anonymousRedeem.json()).error.includes("登录"));
    const crossOriginRedeem = await worker.request("/api/redeem", {
      body: { code },
      cookie: a.jar.header,
      headers: { origin: "https://attacker.example" },
    });
    assert.equal(crossOriginRedeem.status, 403);
    const redeem = (actor, text) =>
      worker.request("/api/redeem", {
        body: { code: text },
        cookie: actor.jar.header,
      });
    const attempts = await Promise.all([
      redeem(a, code),
      redeem(a, " 01234567-89abcdef-01234567-89abcdef "),
    ]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 400]);
    assert.deepEqual(
      await attempts.find(({ status }) => status === 200).json(),
      { balance: 8, credits: 3, mcpAccessExpiresAt: null, mcpPassHours: 0 }
    );
    const replayByOtherUser = await redeem(b, code);
    assert.equal(replayByOtherUser.status, 400);
    assert.ok((await replayByOtherUser.json()).error.includes("已核销"));
    assert.equal(
      await db
        .prepare(
          "SELECT redeemed_by FROM redeem_code WHERE id=? AND state='redeemed'"
        )
        .bind(codeId)
        .first("redeemed_by"),
      a.user.id
    );
    const voidCode = randomUUID().replaceAll("-", "").toUpperCase();
    await db
      .prepare(
        "INSERT INTO redeem_code(id,batch_id,digest,ciphertext,iv,hint,credits,state) VALUES(?,?,?,'','',?,3,'void')"
      )
      .bind(
        randomUUID(),
        batchId,
        createHash("sha256").update(voidCode).digest("hex"),
        voidCode.slice(-4)
      )
      .run();
    const refused = await Promise.all(
      [voidCode, randomUUID(), "invalid"].map((text) => redeem(b, text))
    );
    assert.ok(refused.every(({ status }) => status === 400));
    assert.ok((await refused[0].json()).error.includes("已作废"));
    assert.equal(
      (await call(worker, "getBalanceSummary", b)).value.result.balance,
      0
    );
    const redeemedEntries = (
      await call(worker, "listCreditHistory", a)
    ).value.result.filter((entry) => entry.reason === "purchase");
    assert.deepEqual(
      redeemedEntries.map((entry) => entry.delta),
      [3]
    );

    const creditsPage = await (
      await worker.request("/credits", { cookie: a.jar.header })
    ).text();
    assert.ok(
      [
        "获取积分",
        "每日签到",
        "邀请好友",
        "卡密兑换",
        'id="redeem-code"',
        "Synthetic pack",
      ].every((label) => creditsPage.includes(label))
    );
    assert.ok(
      ["次数卡套餐", "兑换次数卡", "链动小铺"].every(
        (label) => !creditsPage.includes(label)
      )
    );

    const deletion = (actor) =>
      worker
        .serverFn("deleteOwnGeneration", {
          cookie: actor?.jar.header,
          data: ownTaskId,
          method: "POST",
        })
        .then(readServerFn);
    assert.ok((await deletion()).error?.message.includes("登录"));
    assert.ok((await deletion(b)).error?.message.includes("任务不存在"));
    const retainedImage = await worker.request(`/images/${ownObjectKey}`, {
      cookie: a.jar.header,
    });
    assert.equal(retainedImage.status, 200);
    assert.equal((await deletion(a)).error, undefined);
    assert.equal((await deletion(a)).error, undefined);
    const deletedHistory = await call(worker, "listGenerations", a);
    assert.deepEqual(deletedHistory.value.result, []);
    assert.equal(
      (
        await worker.request(`/images/${ownObjectKey}`, {
          cookie: a.jar.header,
        })
      ).status,
      404
    );
    assert.equal(
      (
        await worker.request(`/api/generations/${ownTaskId}`, {
          cookie: a.jar.header,
        })
      ).status,
      404
    );
    assert.equal(
      (await call(worker, "getBalanceSummary", a)).value.result.balance,
      8
    );
    assert.equal(
      await db
        .prepare("SELECT prompt FROM generation WHERE id=?")
        .bind(ownTaskId)
        .first("prompt"),
      ""
    );

    await db
      .prepare(
        "INSERT INTO model_settings(id,label,cost,enabled) VALUES(?,?,?,1)"
      )
      .bind("mock-general", "Synthetic", 2)
      .run();
    const badGeneration = await worker.request("/api/generate", {
      body: { model: "mock-general", prompt: "x", size: "invalid" },
      cookie: a.jar.header,
    });
    assert.equal(badGeneration.status, 422);
    const crossOriginGeneration = await worker.request("/api/generate", {
      body: { model: "mock-general", prompt: "x", size: "1024x1024" },
      cookie: a.jar.header,
      headers: { origin: "https://attacker.example" },
    });
    assert.equal(crossOriginGeneration.status, 403);
    const oversizedGeneration = await worker.request("/api/generate", {
      body: {
        model: "mock-general",
        prompt: "x".repeat(20_001),
        size: "1024x1024",
      },
      cookie: a.jar.header,
    });
    assert.equal(oversizedGeneration.status, 413);
    const serverPricedGeneration = await worker.request("/api/generate", {
      body: {
        cost: 0,
        creditCost: 0,
        creditExempt: true,
        model: "mock-general",
        prompt: "synthetic paid request",
        size: "1024x1024",
      },
      cookie: a.jar.header,
      headers: { "Idempotency-Key": randomUUID() },
    });
    assert.equal(serverPricedGeneration.status, 202);
    const submitted = await serverPricedGeneration.json();
    assert.equal(submitted.generation.creditCost, 2);
    assert.equal(submitted.balance, 6);

    const logout = await worker.request("/api/auth/sign-out", {
      body: {},
      cookie: a.jar.header,
    });
    assert.equal(logout.status, 200);
    const revokedTask = await worker.request(`/api/generations/${ownTaskId}`, {
      cookie: a.jar.header,
    });
    assert.equal(revokedTask.status, 401);

    const rateLimitedIp = "198.51.100.35";
    const loginAttempts = await Promise.all(
      Array.from({ length: 10 }, (_, attempt) =>
        worker.request("/api/auth/sign-in/email", {
          body: {
            email: "rate-limit@example.test",
            password: "not-the-password",
          },
          headers: {
            "CF-Connecting-IP": rateLimitedIp,
            "X-Forwarded-For": `203.0.113.${attempt + 1}`,
          },
        })
      )
    );
    assert.ok(loginAttempts.every((response) => response.status === 401));
    const overLimitLogin = await worker.request("/api/auth/sign-in/email", {
      body: {
        email: "rate-limit@example.test",
        password: "not-the-password",
      },
      headers: {
        "CF-Connecting-IP": rateLimitedIp,
        "X-Forwarded-For": "203.0.113.200",
      },
    });
    assert.equal(overLimitLogin.status, 429);
  } finally {
    await worker.dispose();
  }
});
