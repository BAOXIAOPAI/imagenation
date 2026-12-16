// biome-ignore-all lint: This node:test helper asserts synthetic fixture invariants from shared setup functions.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defaultSerovalPlugins } from "@tanstack/router-core";
import { Miniflare, Response as WorkerResponse } from "miniflare";
import { fromCrossJSON, toJSON } from "seroval";

export const origin = "https://imagenation-gate.example.test";
const app = fileURLToPath(new URL("../", import.meta.url));
const bundle = resolve(app, "dist/server");
const siteverify = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export class CookieJar {
  #cookies = new Map();

  add(response) {
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(";", 1);
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      if (pair.slice(separator + 1)) {
        this.#cookies.set(name, pair);
      } else {
        this.#cookies.delete(name);
      }
    }
  }

  get header() {
    return [...this.#cookies.values()].join("; ");
  }
}

export async function readServerFn(response) {
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  const payload = await response.json();
  try {
    return fromCrossJSON(payload, { plugins: defaultSerovalPlugins });
  } catch (error) {
    const keys =
      payload && typeof payload === "object" ? Object.keys(payload) : [];
    throw new Error(
      `Unexpected server-function response (HTTP ${response.status}); payload type=${typeof payload}, keys=${keys.join(",")}`,
      { cause: error }
    );
  }
}

export async function createHttpWorker({
  origin: appOrigin = origin,
  turnstileSiteKey = "",
  zenshiOAuth = null,
} = {}) {
  const hostname = new URL(appOrigin).hostname;
  const config = JSON.parse(
    await readFile(resolve(app, "wrangler.jsonc"), "utf8")
  );
  const assets = resolve(bundle, "assets");
  const assetNames = await readdir(assets);
  const manifestName = assetNames.find((name) =>
    name.startsWith("__23tanstack-start-server-fn-resolver-")
  );
  assert.ok(manifestName, "Run npm run build before the HTTP tests");
  const manifest = await readFile(resolve(assets, manifestName), "utf8");
  const modules = [
    { path: resolve(bundle, "index.js"), type: "ESModule" },
    ...assetNames
      .filter((name) => name.endsWith(".js"))
      .map((name) => ({ path: resolve(assets, name), type: "ESModule" })),
  ];
  const handlers = new Map(
    [
      ...manifest.matchAll(
        /"([\da-f]{64})":\s*\{\s*functionName:\s*"([\w]+)_createServerFn_handler"/g
      ),
    ].map(([, id, name]) => [name, id])
  );
  const captchaTokens = new Map();
  const captchaSecret = randomBytes(32).toString("hex");
  const fixtureLimits = { callIntervalMs: 5, submitIntervalMs: 50 };
  const mf = new Miniflare({
    bindings: {
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      BETTER_AUTH_URL: appOrigin,
      CARD_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      GROUP_CONFIG: JSON.stringify([
        { concurrency: 2, id: "shared", ...fixtureLimits },
      ]),
      KEY_CONFIG: JSON.stringify(
        [1, 2].map((n) => ({
          concurrency: 1,
          endpointRef: `MCP_ENDPOINT_${n}`,
          groupId: "shared",
          id: `key-${n}`,
          imageHostsRef: `MCP_HOSTS_${n}`,
          name: `Synthetic channel ${n}`,
          secretRef: `MCP_TOKEN_${n}`,
          ...fixtureLimits,
        }))
      ),
      RUN_MODE: "mock",
      TURNSTILE_SECRET_KEY: captchaSecret,
      TURNSTILE_SITE_KEY: turnstileSiteKey,
      ...(zenshiOAuth
        ? {
            ZENSHI_OAUTH_CLIENT_ID: zenshiOAuth.clientId,
            ...(zenshiOAuth.clientSecret
              ? { ZENSHI_OAUTH_CLIENT_SECRET: zenshiOAuth.clientSecret }
              : {}),
            ZENSHI_OAUTH_ISSUER: zenshiOAuth.issuer,
          }
        : {}),
    },
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    d1Databases: ["DB"],
    durableObjects: {
      MOCK_UPSTREAM: { className: "MockUpstream", useSQLite: true },
      SCHEDULER: { className: "Scheduler", useSQLite: true },
    },
    host: "127.0.0.1",
    modules,
    modulesRoot: bundle,
    // A closed outbound fixture: this suite makes no Internet requests.
    outboundService: async (request) => {
      if (zenshiOAuth && request.url.startsWith(zenshiOAuth.issuer)) {
        return zenshiOAuth.handle(request);
      }
      assert.equal(
        request.url,
        siteverify,
        "Unexpected Worker outbound request"
      );
      assert.equal(request.method, "POST");
      const body = await request.json();
      assert.ok(
        body.secret === captchaSecret && typeof body.response === "string"
      );
      const verification = captchaTokens.get(body.response);
      captchaTokens.delete(body.response);
      if (!verification) {
        return WorkerResponse.json({
          "error-codes": ["invalid-input-response"],
          success: false,
        });
      }
      return WorkerResponse.json({ ...verification, success: true });
    },
    r2Buckets: ["BUCKET"],
    ratelimits: Object.fromEntries(
      config.ratelimits.map(({ name, ...binding }) => [name, binding])
    ),
  });

  function request(path, { body, cookie, headers: overrides, method } = {}) {
    assert.ok(path.startsWith("/") && !path.startsWith("//"));
    const url = new URL(path, appOrigin);
    assert.equal(url.origin, appOrigin);
    const headers = new Headers(overrides);
    if (cookie) {
      headers.set("cookie", cookie);
    }
    if (body !== undefined) {
      headers.set("content-type", "application/json");
      if (!headers.has("origin")) {
        headers.set("origin", appOrigin);
      }
    }
    return mf.dispatchFetch(url, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers,
      method: method ?? (body === undefined ? "GET" : "POST"),
      redirect: "manual",
    });
  }

  try {
    const db = await mf.getD1Database("DB");
    // Each Worker gets a new empty D1 database. Use application migrations,
    // not a copied production schema, then mark fixture setup complete.
    for (const migration of await readD1Migrations(resolve(app, "drizzle"))) {
      await db.batch(migration.queries.map((query) => db.prepare(query)));
    }
    await db
      .prepare(
        "INSERT INTO setup_metadata (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
      .bind(randomUUID(), "setup_completed", "{}", Date.now(), Date.now())
      .run();
    return {
      bucket: await mf.getR2Bucket("BUCKET"),
      captchaToken({
        action = "signup",
        hostname: verifiedHostname = hostname,
      } = {}) {
        const token = randomUUID();
        captchaTokens.set(token, { action, hostname: verifiedHostname });
        return token;
      },
      db,
      dispose: () => mf.dispose(),
      async invitationCode() {
        const batchId = randomUUID();
        const code = randomBytes(10)
          .toString("hex")
          .toUpperCase()
          .replaceAll("0", "A")
          .replaceAll("1", "B");
        await db.batch([
          db
            .prepare(
              "INSERT INTO invitation_batch (id,created_at,note,total_count) VALUES (?,?,'HTTP fixture',1)"
            )
            .bind(batchId, Date.now()),
          db
            .prepare(
              "INSERT INTO invitation_code (id,batch_id,code_hash,created_at,hint,state) VALUES (?,?,?,?,?,'unused')"
            )
            .bind(
              randomUUID(),
              batchId,
              createHash("sha256").update(code).digest("hex"),
              Date.now(),
              code.slice(-4)
            ),
        ]);
        return code;
      },
      request,
      serverFn(
        name,
        { data, headers: overrides, method = "GET", ...options } = {}
      ) {
        const id = handlers.get(name);
        assert.ok(id, `No built server function for ${name}`);
        const headers = new Headers(overrides);
        headers.set("x-tsr-serverFn", "true");
        if (!headers.has("origin")) {
          headers.set("origin", appOrigin);
        }
        const payload = data === undefined ? undefined : toJSON({ data });
        const query =
          method === "GET" && payload !== undefined
            ? `?${new URLSearchParams({ payload: JSON.stringify(payload) })}`
            : "";
        return request(`/_serverFn/${id}${query}`, {
          ...options,
          body: method === "POST" ? payload : undefined,
          headers,
          method,
        });
      },
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

export async function signUp(worker, name, headers) {
  const email = `${randomUUID()}@example.test`;
  const password = randomBytes(24).toString("base64url");
  const token = worker.captchaToken();
  const requestHeaders = new Headers(headers);
  requestHeaders.set("x-captcha-response", token);
  const response = await worker.request("/api/auth/sign-up/email", {
    body: { email, name, password },
    headers: requestHeaders,
  });
  assert.equal(response.status, 200, "synthetic signup must succeed");
  const { user } = await response.json();
  assert.equal(user.email, email);
  const jar = new CookieJar();
  jar.add(response);
  assert.ok(jar.header.includes("session_token="));
  return { email, jar, password, response, token, user };
}
