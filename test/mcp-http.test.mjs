// biome-ignore-all lint/suspicious/noMisplacedAssertion: Shared assertions run inside node:test callbacks.
// biome-ignore-all lint/style/noDoneCallback: Node supplies a test context for fixture cleanup.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Response as WorkerResponse } from "miniflare";
import { createHttpWorker, readServerFn, signUp } from "./http-worker.mjs";

const privateReference = /up_|private-link/;
const siteReference = /^ref_/;
const img = {
  mode: "t2i",
  model: "mock-general",
  prompt: "Synthetic landscape",
  size: "1024x1024",
};
const forbiddenContent =
  /mock-key-\d|\.invalid|synthetic failure|mock-task-|MCP_(?:ENDPOINT|HOSTS|TOKEN)|scheduler\.internal|https?:\/\/|D1_ERROR/i;
function rpc(worker, uid, secret, method, params, options = {}) {
  return worker.request(`/mcp/${uid}`, {
    body: {
      jsonrpc: "2.0",
      ...(method.startsWith("notifications/") ? {} : { id: 42 }),
      method,
      params,
    },
    headers: {
      Accept: "application/json, text/event-stream",
      ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
      ...options,
    },
  });
}
async function fn(worker, actor, name, data) {
  const response = await worker.serverFn(name, {
    cookie: actor.jar.header,
    data,
    method: data ? "POST" : "GET",
  });
  const value = await readServerFn(response);
  assert.equal(value.error, undefined);
  return value.result;
}
async function call(w, uid, key, name, args = {}) {
  const res = await rpc(w, uid, key, "tools/call", { arguments: args, name });
  const body = await res.text();
  assert.equal(res.status, 200, body);
  assert.doesNotMatch(body, forbiddenContent);
  const parsed = JSON.parse(body);
  assert.equal(parsed.id, 42);
  assert.equal(parsed.jsonrpc, "2.0");
  assert.equal(parsed.error, undefined);
  return parsed.result;
}
async function ready(w, uid, key, task_id) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: The scheduler advances this job between polls.
    const view = (await call(w, uid, key, "get_task", { task_id }))
      .structuredContent;
    if (["done", "error"].includes(view.status)) {
      return view;
    }
    await sleep(750);
  }
  assert.fail("Mock scheduler did not finish the task");
}

test("MCP HTTP: account-bound bearer keys, access switches, pass, protocol and revocation", async (t) => {
  const w = await createHttpWorker();
  t.after(w.dispose);
  const a = await signUp(w, "MCP key owner");
  const b = await signUp(w, "Other MCP account");
  const uid = a.user.id;
  const k1 = await fn(w, a, "createAccountMcpKey", { name: "desktop" });
  const k2 = await fn(w, a, "createAccountMcpKey", { name: "laptop" });
  const account = await fn(w, a, "loadAccountMcp");
  assert.equal(new URL(account.url).pathname, `/mcp/${uid}`);
  assert.equal(account.keys.length, 2);
  assert.deepEqual(account.quota, {
    balance: 0,
    dailyLimit: 50,
    dailyLimitExempt: false,
    dayKey: account.quota.dayKey,
    enabled: true,
    expiresAt: null,
    limit: 50,
    passActive: false,
    remaining: 50,
    requirePass: false,
    used: 0,
  });
  assert.ok(!JSON.stringify(account).includes(k1.secret));
  const page = await w.request("/account", { cookie: a.jar.header });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "private, no-store");
  const html = await page.text();
  assert.ok(html.includes(a.user.name));
  assert.ok(!html.includes(account.url));
  assert.ok(!html.includes("连接示例"));
  assert.ok(!html.includes(k1.secret));
  const home = await w.request("/", { cookie: a.jar.header });
  assert.equal(home.status, 200);
  const homeHtml = await home.text();
  assert.ok(homeHtml.includes("MCP 接入"));
  assert.ok(!homeHtml.includes(k1.secret));
  const record = await w.db
    .prepare("SELECT * FROM mcp_api_key WHERE id=?")
    .bind(k1.id)
    .first();
  assert.equal(
    record.key_hash,
    createHash("sha256").update(k1.secret).digest("hex")
  );
  assert.ok(!JSON.stringify(record).includes(k1.secret));
  const probe = (id, key, headers) =>
    rpc(w, id, key, "tools/list", {}, headers);
  assert.equal((await probe(uid, k1.secret)).status, 200); // open by default
  assert.deepEqual(
    await w.db
      .prepare(
        "SELECT mcp_enabled,mcp_require_pass,mcp_daily_limit FROM shop_settings WHERE id=1"
      )
      .first(),
    { mcp_daily_limit: 50, mcp_enabled: 1, mcp_require_pass: 0 }
  );
  await w.db.prepare("UPDATE shop_settings SET mcp_enabled=0 WHERE id=1").run();
  assert.equal((await probe(uid, k1.secret)).status, 403); // explicitly disabled
  await w.db
    .prepare(
      "UPDATE shop_settings SET mcp_enabled=1,mcp_require_pass=1 WHERE id=1"
    )
    .run();
  assert.equal((await probe(uid, k1.secret)).status, 403); // explicitly requires a pass
  await w.db
    .prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
    .bind(Date.now() + 86_400_000, uid)
    .run();
  assert.equal((await probe(b.user.id, k1.secret)).status, 401);
  assert.equal((await probe(uid, null, { cookie: a.jar.header })).status, 401);
  assert.equal(
    (await probe(uid, k1.secret, { Origin: "https://untrusted.example" }))
      .status,
    403
  );
  assert.equal(
    (await probe(uid, k1.secret, { "MCP-Protocol-Version": "bad" })).status,
    400
  );
  const init = await rpc(w, uid, k1.secret, "initialize", {
    capabilities: {},
    clientInfo: { name: "fixture", version: "1" },
    protocolVersion: "2025-03-26",
  });
  assert.equal(init.headers.get("mcp-session-id"), null);
  assert.equal(init.headers.get("cache-control"), "private, no-store");
  assert.equal((await init.json()).result.protocolVersion, "2025-03-26");
  assert.equal(
    (await rpc(w, uid, k1.secret, "notifications/initialized")).status,
    202
  );
  const list = await (await probe(uid, k2.secret)).json();
  assert.deepEqual(list.result.tools.map((x) => x.name).sort(), [
    "batch_generate_images",
    "generate_image",
    "get_quota",
    "get_result",
    "get_task",
    "list_models",
    "upload_image",
  ]);
  const models = await call(w, uid, k1.secret, "list_models");
  assert.ok(models.structuredContent.models.some((x) => x.id === img.model));
  const bad = await rpc(w, uid, k1.secret, "tools/call", {
    arguments: { ...img, wait_seconds: 21 },
    name: "generate_image",
  });
  assert.equal((await bad.json()).error.code, -32_602);
  await fn(w, a, "revokeAccountMcpKey", { keyId: k1.id });
  assert.equal((await probe(uid, k1.secret)).status, 401);
  assert.equal((await probe(uid, k2.secret)).status, 200);
  await w.db
    .prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
    .bind(Date.now() - 1, uid)
    .run();
  assert.equal((await probe(uid, k2.secret)).status, 403);
  await w.db
    .prepare("UPDATE shop_settings SET mcp_require_pass=0 WHERE id=1")
    .run();
  assert.equal((await probe(uid, k2.secret)).status, 200);
  await w.db
    .prepare("UPDATE user SET banned=1,banned_at=? WHERE id=?")
    .bind(Date.now(), uid)
    .run();
  assert.equal((await probe(uid, k2.secret)).status, 403);
});

test("MCP HTTP: generation rechecks Zenshi premium with a warm verification cache", async (t) => {
  const issuer = "https://zenshi.example.test";
  let checks = 0;
  const w = await createHttpWorker({
    zenshiOAuth: {
      clientId: "mcp-oauth-fixture",
      handle(request) {
        assert.equal(request.url, `${issuer}/api/oauth/userinfo`);
        assert.equal(
          request.headers.get("Authorization"),
          "Bearer fixture-access-token"
        );
        checks += 1;
        return WorkerResponse.json(
          {
            error: {
              code: "oauth_premium_required",
              message: "Private provider detail",
            },
          },
          { status: 403 }
        );
      },
      issuer,
    },
  });
  t.after(w.dispose);
  const actor = await signUp(w, "MCP OAuth fixture");
  const { id: uid } = actor.user;
  const { secret } = await fn(w, actor, "createAccountMcpKey", {
    name: "OAuth tests",
  });
  const now = Date.now();
  await w.db.batch([
    w.db.prepare(
      "UPDATE shop_settings SET mcp_enabled=1,mcp_require_pass=0 WHERE id=1"
    ),
    w.db
      .prepare(
        "UPDATE user SET user_pool='zenshi',zenshi_checked_at=? WHERE id=?"
      )
      .bind(now, uid),
    w.db
      .prepare(`INSERT INTO account(id,account_id,provider_id,user_id,access_token,created_at,updated_at)
      VALUES(?,'oauth-subject','zenshi',?,'fixture-access-token',?,?)`)
      .bind(randomUUID(), uid, now, now),
  ]);
  assert.equal((await rpc(w, uid, secret, "tools/list")).status, 200);
  assert.equal(checks, 0);
  const denied = await rpc(w, uid, secret, "tools/call", {
    arguments: { images: [img, img] },
    name: "batch_generate_images",
  });
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), {
    error: { code: -32_001, message: "oauth_premium_required" },
    id: 42,
    jsonrpc: "2.0",
  });
  assert.equal(checks, 1);
  assert.equal(
    await w.db
      .prepare("SELECT COUNT(*) AS n FROM generation WHERE user_id=?")
      .bind(uid)
      .first("n"),
    0
  );
  assert.equal(
    await w.db
      .prepare("SELECT COUNT(*) AS n FROM mcp_daily_quota WHERE user_id=?")
      .bind(uid)
      .first("n"),
    0
  );
  const subsequent = await rpc(w, uid, secret, "tools/list");
  assert.equal(subsequent.status, 403);
  assert.equal((await subsequent.json()).error.message, "session_revoked");
  assert.equal(checks, 1);
});

test("Web and MCP edit use opaque, account-bound references with zero upload storage", async (t) => {
  const w = await createHttpWorker();
  t.after(w.dispose);
  const a = await signUp(w, "Reference owner");
  const b = await signUp(w, "Other account");
  const uid = a.user.id;
  const { secret } = await fn(w, a, "createAccountMcpKey", { name: "edit" });
  const invoke = (name, args) => call(w, uid, secret, name, args);
  const { models } = (await invoke("list_models")).structuredContent;
  assert.ok(!models.some((m) => ["mock-paid", "mock-video"].includes(m.id)));
  assert.deepEqual(models.find((m) => m.id === "qwen21").variants, ["turbo"]);
  assert.equal(models.find((m) => m.id === "h3img").max_refs, 16);
  assert.equal(
    (await invoke("generate_image", { ...img, model: "mock-paid" }))
      .structuredContent.http_status,
    400
  );
  const base64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  const data_url = `data:image/png;base64,${base64}`;
  const qwen = {
    mode: "edit",
    model: "qwen21",
    prompt: "change <image1>",
    seed: 0,
    variant: "turbo",
  };
  assert.equal(
    (await invoke("generate_image", { ...qwen, image: base64 }))
      .structuredContent.http_status,
    402
  );
  assert.equal(
    await w.db
      .prepare("SELECT count(*) AS n FROM mcp_reference_upload")
      .first("n"),
    0
  );
  const uploaded = await invoke("upload_image", { base64 });
  assert.doesNotMatch(JSON.stringify(uploaded), privateReference);
  const id = uploaded.structuredContent.image;
  assert.match(id, siteReference);
  const web = await w.request("/api/reference-upload", {
    body: { data_url, model: "qwen21" },
    cookie: a.jar.header,
  });
  assert.equal(web.status, 200);
  const second = (await web.json()).image;
  assert.equal((await w.bucket.list()).objects.length, 0);
  assert.equal(
    await w.db
      .prepare("SELECT used_bytes FROM image_storage WHERE id=1")
      .first("used_bytes"),
    0
  );
  assert.equal(
    await w.db
      .prepare("SELECT count(*) AS n FROM image_reservation")
      .first("n"),
    0
  );
  const generate = (actor, body) =>
    w.request("/api/generate", {
      body,
      cookie: actor.jar.header,
      headers: { "Idempotency-Key": randomUUID() },
    });
  assert.equal((await generate(b, { ...qwen, image: id })).status, 400);
  assert.equal(
    (await invoke("generate_image", { ...qwen, images: new Array(5).fill(id) }))
      .structuredContent.http_status,
    400
  );
  await w.db
    .prepare(
      "INSERT INTO credit_account(user_id,balance,created_at,updated_at) VALUES(?,12,?,?) ON CONFLICT(user_id) DO UPDATE SET balance=12"
    )
    .bind(uid, Date.now(), Date.now())
    .run();
  const task = await generate(a, { ...qwen, images: [id, second] });
  assert.equal(task.status, 202);
  const { generation } = await task.json();
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: Poll the isolated DO until terminal.
    const row = await w.db
      .prepare("SELECT status,mode,variant,seed FROM generation WHERE id=?")
      .bind(generation.id)
      .first();
    if (row.status !== "pending") {
      assert.deepEqual(row, {
        mode: "edit",
        seed: 0,
        status: "succeeded",
        variant: "turbo",
      });
      break;
    }
    await sleep(500);
  }
  assert.ok(Date.now() < deadline);
  const batch = await invoke("batch_generate_images", {
    images: [
      { ...qwen, image: data_url },
      {
        images: new Array(16).fill(id),
        mode: "edit",
        model: "h3img",
        prompt: "combine",
      },
    ],
  });
  assert.equal(batch.structuredContent.tasks.length, 2);
  for (const item of batch.structuredContent.tasks) {
    // biome-ignore lint/performance/noAwaitInLoops: Batch order is serial.
    assert.equal((await ready(w, uid, secret, item.task_id)).status, "done");
  }
  assert.equal((await invoke("get_quota")).structuredContent.balance, 6);
});

test("MCP HTTP: regular 50-image cap, charged unlimited pass, atomic admissions, refunds and one-time R2 image", async (t) => {
  const w = await createHttpWorker();
  t.after(w.dispose);
  const a = await signUp(w, "Paid image fixture");
  const { id: uid } = a.user;
  const { secret } = await fn(w, a, "createAccountMcpKey", { name: "tests" });
  const invoke = (name, args) => call(w, uid, secret, name, args);
  const quota = async () => (await invoke("get_quota")).structuredContent;
  const submit = (extra = {}) =>
    invoke("generate_image", {
      ...img,
      idempotency_key: randomUUID(),
      ...extra,
    });
  const batch = (requests = [img, img]) =>
    invoke("batch_generate_images", {
      idempotency_key: randomUUID(),
      images: requests,
    });
  const initial = await quota();
  assert.equal(initial.limit, 50);
  assert.equal(initial.remaining, 50);
  assert.equal(initial.daily_limit, 50);
  assert.equal(initial.daily_limit_exempt, false);
  assert.equal(initial.balance, 0);
  assert.equal(
    (await submit()).structuredContent.error,
    "insufficient_credits"
  );
  await w.db
    .prepare(
      "INSERT INTO credit_account(user_id,balance,created_at,updated_at) VALUES(?,2,?,?) ON CONFLICT(user_id) DO UPDATE SET balance=2"
    )
    .bind(uid, Date.now(), Date.now())
    .run();
  assert.equal((await batch()).structuredContent.error, "insufficient_credits");
  assert.equal((await quota()).balance, 2);
  assert.equal((await quota()).used, 0);
  assert.equal(
    await w.db
      .prepare("SELECT COUNT(*) FROM generation WHERE user_id=?")
      .bind(uid)
      .first("COUNT(*)"),
    0
  );
  await w.db
    .prepare("UPDATE credit_account SET balance=12 WHERE user_id=?")
    .bind(uid)
    .run();
  await w.db
    .prepare(
      "INSERT INTO mcp_daily_quota(user_id,day_key,used_count) VALUES(?,?,49) ON CONFLICT(user_id,day_key) DO UPDATE SET used_count=49"
    )
    .bind(uid, initial.day_key)
    .run();
  assert.equal((await batch()).structuredContent.error, "daily_limit");
  assert.equal((await quota()).balance, 12);
  assert.equal((await quota()).used, 49);
  assert.equal(
    await w.db.prepare("SELECT COUNT(*) AS n FROM generation").first("n"),
    0
  );
  const idempotency_key = randomUUID();
  const first = await submit({ idempotency_key, wait_seconds: 1 });
  const { task_id } = first.structuredContent;
  assert.ok(task_id);
  assert.equal(
    (await submit({ idempotency_key })).structuredContent.task_id,
    task_id
  );
  assert.equal((await ready(w, uid, secret, task_id)).status, "done");
  assert.equal((await submit()).structuredContent.error, "daily_limit");
  const charged = await quota();
  assert.equal(charged.balance, 10);
  assert.equal(charged.used, 50);
  assert.equal(charged.remaining, 0);
  assert.equal(charged.daily_limit_exempt, false);
  // Grant a pass only after the regular account reaches today's cap.
  await w.db
    .prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
    .bind(Date.now() + 86_400_000, uid)
    .run();
  const pass = await quota();
  assert.equal(pass.limit, null);
  assert.equal(pass.remaining, null);
  assert.equal(pass.daily_limit, 50);
  assert.equal(pass.daily_limit_exempt, true);
  assert.equal(pass.pass_active, true);
  assert.equal(pass.used, 50);
  const passAccount = await fn(w, a, "loadAccountMcp");
  assert.equal(passAccount.quota.dailyLimit, 50);
  assert.equal(passAccount.quota.dailyLimitExempt, true);
  assert.equal(passAccount.quota.limit, null);
  assert.equal(passAccount.quota.remaining, null);
  const beyondLimit = (await submit()).structuredContent;
  assert.ok(beyondLimit.task_id);
  assert.equal(beyondLimit.credit_cost, 2);
  assert.equal(
    (await ready(w, uid, secret, beyondLimit.task_id)).status,
    "done"
  );
  const beyondQuota = await quota();
  assert.equal(beyondQuota.balance, 8);
  assert.equal(beyondQuota.used, 51);
  assert.equal(beyondQuota.remaining, null);
  const passSpend = await w.db
    .prepare(
      "SELECT delta FROM credit_entry WHERE user_id=? AND reason='spend' AND ref_id=?"
    )
    .bind(uid, beyondLimit.task_id)
    .first("delta");
  assert.equal(passSpend, -2);
  const stored = await w.db
    .prepare(
      "SELECT object_key, completed_at, result_expires_at, source FROM generation WHERE id=?"
    )
    .bind(task_id)
    .first();
  assert.equal(stored.source, "mcp");
  assert.equal(stored.result_expires_at - stored.completed_at, 900_000);
  assert.ok(await w.bucket.head(stored.object_key));
  const reservation = () =>
    w.db
      .prepare("SELECT bytes FROM image_reservation WHERE generation_id=?")
      .bind(task_id)
      .first();
  assert.ok((await reservation()).bytes > 0);
  assert.equal(
    (await w.request(`/images/${stored.object_key}`, { cookie: a.jar.header }))
      .status,
    404
  );
  const other = await signUp(w, "Other paid image fixture");
  await w.db
    .prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
    .bind(Date.now() + 86_400_000, other.user.id)
    .run();
  const otherKey = await fn(w, other, "createAccountMcpKey", { name: "other" });
  const crossAccount = await Promise.all(
    ["get_task", "get_result"].map((name) =>
      call(w, other.user.id, otherKey.secret, name, { task_id })
    )
  );
  assert.deepEqual(
    crossAccount.map(({ structuredContent }) => structuredContent.error),
    ["not_found", "not_found"]
  );
  const reads = await Promise.all([
    invoke("get_result", { task_id }),
    invoke("get_result", { task_id }),
  ]);
  const images = reads.filter((r) => !r.isError);
  assert.equal(images.length, 1);
  assert.equal(images[0].content[0].mimeType, "image/png");
  assert.equal(
    Buffer.from(images[0].content[0].data, "base64").readUInt32BE(),
    0x89_50_4e_47
  );
  assert.equal(await w.bucket.head(stored.object_key), null);
  assert.equal(await reservation(), null);
  assert.ok((await invoke("get_result", { task_id })).isError);
  assert.deepEqual(await fn(w, a, "listGenerations"), []);
  const beforeRejectedBatch = await quota();
  const taskCount = await w.db
    .prepare("SELECT COUNT(*) AS n FROM generation WHERE user_id=?")
    .bind(uid)
    .first("n");
  const entryCount = await w.db
    .prepare("SELECT COUNT(*) AS n FROM credit_entry WHERE user_id=?")
    .bind(uid)
    .first("n");
  assert.equal(
    (await batch([img, img, img, img, img])).structuredContent.error,
    "insufficient_credits"
  );
  assert.deepEqual(await quota(), beforeRejectedBatch);
  assert.equal(
    await w.db
      .prepare("SELECT COUNT(*) AS n FROM generation WHERE user_id=?")
      .bind(uid)
      .first("n"),
    taskCount
  );
  assert.equal(
    await w.db
      .prepare("SELECT COUNT(*) AS n FROM credit_entry WHERE user_id=?")
      .bind(uid)
      .first("n"),
    entryCount
  );
  const jobs = (
    await invoke("batch_generate_images", {
      idempotency_key: randomUUID(),
      images: [
        { ...img, prompt: "[fail]" },
        { ...img, prompt: "[moderation]" },
        img,
      ],
    })
  ).structuredContent.tasks;
  assert.equal(jobs.length, 3);
  assert.equal((await ready(w, uid, secret, jobs[0].task_id)).status, "error");
  assert.equal((await ready(w, uid, secret, jobs[1].task_id)).status, "error");
  assert.equal((await ready(w, uid, secret, jobs[2].task_id)).status, "done");
  const refunded = await quota();
  assert.equal(refunded.used, 53);
  assert.equal(refunded.balance, 4);
  assert.equal(refunded.daily_limit_exempt, true);
  assert.equal(refunded.limit, null);
  assert.equal(refunded.remaining, null);
  const moderated = await w.db
    .prepare("SELECT error_code,refunded_at FROM generation WHERE id=?")
    .bind(jobs[1].task_id)
    .first();
  assert.deepEqual(moderated, { error_code: "moderation", refunded_at: null });
  await w.db
    .prepare("UPDATE user SET mcp_access_expires_at=? WHERE id=?")
    .bind(Date.now() - 1, uid)
    .run();
  const expired = await quota();
  assert.equal(expired.daily_limit, 50);
  assert.equal(expired.daily_limit_exempt, false);
  assert.equal(expired.pass_active, false);
  assert.equal(expired.limit, 50);
  assert.equal(expired.remaining, 0);
  assert.equal(expired.used, 53);
  assert.equal((await submit()).structuredContent.error, "daily_limit");
  assert.deepEqual(await quota(), expired);
});
