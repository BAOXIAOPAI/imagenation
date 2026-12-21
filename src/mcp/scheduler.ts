import {
  completeStoredImage,
  reserveImage,
  storageLimit,
} from "@/lib/image-storage";
import type { KeyStatus } from "@/lib/scheduler";
import { configuration } from "./config";
import { sanitizeJpeg, sanitizePng } from "./image";
import { McpClient, McpError, type Model } from "./mcp";
import { referenceMime, resolveReferences } from "./references";
import { handleRequestQuota } from "./request-gate";
import type { Env, KeyConfig } from "./types";

const KEY_PATH_PATTERN = /^\/keys\/([a-zA-Z0-9_-]+)$/;

const TASK_TIMEOUT = 30 * 60_000;
const DISCOVERY_TTL = 10 * 60_000;
const PROBE_TTL = 60_000;
const LEASE_MS = 120_000;

/** Atomic claim shared by every channel; the preceding job must be terminal. */
export async function claimQueuedTask(
  db: D1Database,
  id: string,
  channel: string,
  now: number,
  free = true
) {
  const claimed = await db
    .prepare(`UPDATE generation
    SET mcp_phase='submitting',mcp_key=?,mcp_due=?,updated_at=?
    WHERE id=? AND status='pending' AND mcp_phase='queued'
      AND NOT EXISTS (SELECT 1 FROM generation earlier WHERE earlier.user_id=generation.user_id
        AND earlier.status='pending' AND earlier.mcp_batch_index<generation.mcp_batch_index)
      AND (SELECT generation_enabled FROM shop_settings WHERE id=1)=1
      AND COALESCE((SELECT enabled FROM model_settings WHERE id=generation.model),?)=1`)
    .bind(channel, now + LEASE_MS, now, id, +free)
    .run();
  return claimed.meta.changes !== 0;
}

type KeyRow = {
  id: string;
  enabled: number;
  health: string;
  models: string;
  checked_at: number;
  cooldown: number;
  next_call: number;
  next_submit: number;
  calls: number;
  failures: number;
  last_error: string | null;
  last_assigned: number;
};
type GroupRow = {
  id: string;
  next_call: number;
  next_submit: number;
  cooldown: number;
};
type Task = {
  id: string;
  source: "web" | "mcp";
  user_id: string;
  prompt: string;
  model: string;
  resolution: string;
  mode: "edit" | "t2i";
  variant: string | null;
  seed: number | null;
  reference_ids: string;
  credit_cost: number;
  mcp_phase: "queued" | "submitting" | "running" | "storing" | null;
  mcp_key: string | null;
  mcp_task: string | null;
  mcp_attempts: number;
  mcp_due: number;
  created_at: number;
};
class Deferred extends McpError {
  readonly delay: number;
  constructor(delay: number) {
    super("quota_wait", true);
    this.delay = delay;
  }
}

/** The prior scheduler's durable Key/group gates and alarm stages, backed by Imagenation's D1 generation rows. */
export class Scheduler {
  private readonly config;
  private readonly clients = new Map<string, McpClient>();
  private discovery?: Promise<void>;

  private readonly ctx: DurableObjectState;
  private readonly env: Env;
  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    this.config = configuration(env);
    const { sql } = ctx.storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS keys (
      id TEXT PRIMARY KEY, enabled INTEGER DEFAULT 1, health TEXT DEFAULT 'healthy',
      models TEXT DEFAULT '[]', checked_at INTEGER DEFAULT 0, cooldown INTEGER DEFAULT 0,
      next_call INTEGER DEFAULT 0, next_submit INTEGER DEFAULT 0, calls INTEGER DEFAULT 0,
      failures INTEGER DEFAULT 0, last_error TEXT, last_assigned INTEGER DEFAULT 0
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS quota_groups (
      id TEXT PRIMARY KEY, next_call INTEGER DEFAULT 0, next_submit INTEGER DEFAULT 0, cooldown INTEGER DEFAULT 0
    )`);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS key_recent_failure(id TEXT PRIMARY KEY, code TEXT NOT NULL, failed_at INTEGER NOT NULL)"
    );
    sql.exec(
      `UPDATE keys SET models='[]',checked_at=0 WHERE EXISTS(SELECT 1 FROM json_each(keys.models) WHERE json_extract(value,'$.free') IS NULL)`
    );
    for (const group of this.config.groups) {
      sql.exec("INSERT OR IGNORE INTO quota_groups(id) VALUES(?)", group.id);
    }
    for (const key of this.config.keys) {
      sql.exec("INSERT OR IGNORE INTO keys(id) VALUES(?)", key.id);
    }
  }

  private row<T>(query: string, id: string): T {
    return this.ctx.storage.sql.exec(query, id).one() as T;
  }

  private key(id: string) {
    return this.row<KeyRow>("SELECT * FROM keys WHERE id=?", id);
  }
  private group(id: string) {
    return this.row<GroupRow>("SELECT * FROM quota_groups WHERE id=?", id);
  }
  private channelModels(key: KeyRow) {
    return JSON.parse(key.models) as Model[];
  }

  private catalogModels() {
    return this.config.keys
      .map((config) => this.key(config.id))
      .filter((key) => key.enabled && key.health === "healthy")
      .flatMap((key) => this.channelModels(key));
  }

  private client(config: KeyConfig) {
    const cached = this.clients.get(config.id);
    if (cached) {
      return cached;
    }
    const mock = this.env.RUN_MODE === "mock";
    const host = `mock-${config.id}.invalid`;
    const endpoint = mock
      ? `https://${host}/mcp`
      : this.env[config.endpointRef];
    const token = mock
      ? `mock-token-${config.id.slice(4)}`
      : this.env[config.secretRef];
    let hosts: unknown;
    try {
      hosts = mock
        ? [host]
        : JSON.parse(String(this.env[config.imageHostsRef] ?? "[]"));
    } catch {
      // biome-ignore lint/style/useErrorCause: A malformed host secret must not appear in an exception.
      throw new McpError("config", true);
    }
    if (
      typeof endpoint !== "string" ||
      typeof token !== "string" ||
      !token ||
      !Array.isArray(hosts) ||
      !hosts.every((item) => typeof item === "string")
    ) {
      throw new McpError("config", true);
    }
    const group = this.config.groups.find((item) => item.id === config.groupId);
    if (!group) {
      throw new McpError("config", true);
    }
    const client = new McpClient(
      { allowedImageHosts: hosts, endpoint, mock, token },
      {
        beforeRequest: async ({ tool }) => {
          const started = Date.now();
          for (;;) {
            const delay = this.ctx.storage.transactionSync(() => {
              const key = this.key(config.id);
              const quota = this.group(group.id);
              const submit = tool === "generate_image";
              if (
                key.health === "paused" ||
                ((submit || tool === "upload_image") && !key.enabled)
              ) {
                throw new Deferred(5000);
              }
              const now = Date.now();
              const ready = Math.max(
                key.cooldown,
                quota.cooldown,
                key.next_call,
                quota.next_call,
                submit ? key.next_submit : 0,
                submit ? quota.next_submit : 0
              );
              if (ready > now) {
                return ready - now;
              }
              this.ctx.storage.sql.exec(
                `UPDATE keys SET next_call=?, next_submit=CASE WHEN ? THEN ? ELSE next_submit END,
              calls=calls+1 WHERE id=?`,
                now + config.callIntervalMs,
                +submit,
                now + config.submitIntervalMs,
                config.id
              );
              this.ctx.storage.sql.exec(
                `UPDATE quota_groups SET next_call=?, next_submit=CASE WHEN ? THEN ? ELSE next_submit END
              WHERE id=?`,
                now + group.callIntervalMs,
                +submit,
                now + group.submitIntervalMs,
                group.id
              );
              return 0;
            });
            if (!delay) {
              return;
            }
            if (Date.now() - started + delay > 3000) {
              throw new Deferred(delay);
            }
            // biome-ignore lint/performance/noAwaitInLoops: Reacquire the persisted quota after each wait.
            await new Promise((resolve) => setTimeout(resolve, delay));
          }
        },
        fetch: mock
          ? (input, init) =>
              this.env.MOCK_UPSTREAM.getByName("mock-upstream-v1").fetch(
                new Request(input, init)
              )
          : undefined,
      }
    );
    this.clients.set(config.id, client);
    return client;
  }

  private keyFailure(config: KeyConfig, error: unknown) {
    if (error instanceof Deferred) {
      return 0;
    }
    const code = error instanceof McpError ? error.code : "internal";
    const detail = error instanceof McpError ? error.detail : undefined;
    const cooldown =
      code === "rate" && error instanceof McpError
        ? (error.retryAfterMs ?? 61_000)
        : 5000;
    const until = Date.now() + cooldown;
    if (this.env.RUN_MODE === "live") {
      console.warn("MCP channel failure", {
        channel: config.id,
        code,
        ...(detail ? { detail } : {}),
      });
    }
    this.ctx.storage.transactionSync(() => {
      const { sql } = this.ctx.storage;
      sql.exec(
        "UPDATE keys SET health=?, cooldown=?, last_error=?, failures=failures+1 WHERE id=?",
        code === "auth" || code === "config" ? "paused" : "healthy",
        until,
        code,
        config.id
      );
      sql.exec(
        `INSERT INTO key_recent_failure(id,code,failed_at) VALUES(?,?,?)
        ON CONFLICT(id) DO UPDATE SET code=excluded.code, failed_at=excluded.failed_at`,
        config.id,
        code,
        until - cooldown
      );
      if (code === "rate") {
        sql.exec(
          "UPDATE quota_groups SET cooldown=MAX(cooldown,?) WHERE id=?",
          until,
          config.groupId
        );
      }
    });
    this.clients.delete(config.id);
    return cooldown;
  }

  private discover(ttl = DISCOVERY_TTL) {
    this.discovery ??= this.discoverKeys(ttl).finally(() => {
      this.discovery = undefined;
    });
    return this.discovery;
  }

  private async discoverKeys(ttl = DISCOVERY_TTL) {
    for (const config of this.config.keys) {
      const key = this.key(config.id);
      const [recent] = [
        ...this.ctx.storage.sql.exec<{ failed_at: number }>(
          "SELECT failed_at FROM key_recent_failure WHERE id=?",
          key.id
        ),
      ];
      const lastAttemptAt = Math.max(key.checked_at, recent?.failed_at ?? 0);
      if (
        !key.enabled ||
        key.health !== "healthy" ||
        key.cooldown > Date.now() ||
        this.group(config.groupId).cooldown > Date.now() ||
        lastAttemptAt + ttl > Date.now()
      ) {
        continue;
      }
      try {
        // biome-ignore lint/performance/noAwaitInLoops: Serial discovery shares upstream request limits across keys.
        const models = await this.client(config).listModels();
        this.ctx.storage.sql.exec(
          "UPDATE keys SET models=?, checked_at=?, last_error=NULL WHERE id=?",
          JSON.stringify(models),
          Date.now(),
          key.id
        );
      } catch (error) {
        this.keyFailure(config, error);
      }
    }
  }

  private async activeCounts() {
    const { results } =
      await this.env.DB.prepare(`SELECT mcp_key AS id, count(*) AS active FROM generation
      WHERE status='pending' AND mcp_key IS NOT NULL GROUP BY mcp_key`).all<{
        id: string;
        active: number;
      }>();
    return new Map(results.map((row) => [row.id, row.active]));
  }

  private async snapshots(): Promise<KeyStatus[]> {
    const active = await this.activeCounts();
    return this.config.keys.map((config) => {
      const key = this.key(config.id);
      const quota = this.group(config.groupId);
      const group = this.config.groups.find(
        (item) => item.id === config.groupId
      );
      const [recent] = [
        ...this.ctx.storage.sql.exec<{ code: string; failed_at: number }>(
          "SELECT code, failed_at FROM key_recent_failure WHERE id=?",
          key.id
        ),
      ];
      const cooldownUntil = Math.max(key.cooldown, quota.cooldown);
      return {
        active: active.get(key.id) ?? 0,
        callIntervalMs: config.callIntervalMs,
        calls: key.calls,
        concurrency: config.concurrency,
        cooldownUntil,
        enabled: Boolean(key.enabled),
        failures: key.failures,
        groupCallIntervalMs: group?.callIntervalMs ?? 0,
        groupConcurrency: group?.concurrency ?? 0,
        groupId: config.groupId,
        groupSubmitIntervalMs: group?.submitIntervalMs ?? 0,
        health: key.health,
        id: key.id,
        lastError: recent?.code ?? key.last_error,
        lastFailureAt: recent?.failed_at ?? null,
        modelCheckedAt: key.checked_at || null,
        models: this.channelModels(key),
        name: config.name,
        nextSubmitAt: Math.max(
          key.next_call,
          quota.next_call,
          key.next_submit,
          quota.next_submit,
          cooldownUntil
        ),
        submitIntervalMs: config.submitIntervalMs,
      };
    });
  }

  private arm(time: number) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const alarm = await this.ctx.storage.getAlarm();
      if (alarm === null || alarm > time) {
        await this.ctx.storage.setAlarm(time);
      }
    });
  }

  private async upload(request: Request) {
    try {
      const modelId = request.headers.get("X-Model");
      const config = this.config.keys.find((c) => {
        const k = this.key(c.id);
        return (
          k.enabled &&
          k.health === "healthy" &&
          this.channelModels(k).some(
            (m) =>
              (!modelId || m.id === modelId) &&
              m.modes?.includes("edit") &&
              (modelId || m.free)
          )
        );
      });
      const user = request.headers.get("X-Owner");
      if (!(config && user)) {
        return new Response(null, { status: 400 });
      }
      const bytes = new Uint8Array(await request.arrayBuffer());
      const upstream = await this.client(config).uploadImage(
        bytes,
        referenceMime(bytes)
      );
      const id = `ref_${crypto.randomUUID()}`;
      const now = Date.now();
      const expires = now + 86_400_000;
      await this.env.DB.prepare(
        "INSERT INTO mcp_reference_upload(id,user_id,upstream_ref,channel_id,expires_at,created_at) VALUES(?,?,?,?,?,?)"
      )
        .bind(id, user, upstream, config.id, expires, now)
        .run();
      return Response.json({ expires_at: expires, image: id });
    } catch {
      return new Response(null, { status: 503 });
    }
  }
  private async handleKeys(probe: boolean) {
    if (probe) {
      await this.discover(PROBE_TTL);
    }
    return Response.json(await this.snapshots());
  }

  async fetch(request: Request) {
    const { pathname: path, searchParams } = new URL(request.url);
    if (path === "/upload" && request.method === "POST") {
      return this.upload(request);
    }
    if (path === "/request-quota" && request.method === "POST") {
      return handleRequestQuota(request, this.ctx.storage);
    }
    if (path === "/wake" && request.method === "POST") {
      const next = await this.nextDue();
      if (next !== null) {
        await this.arm(Math.max(Date.now() + 100, next));
      }
      return new Response(null, { status: 204 });
    }
    if (request.method === "GET" && path === "/keys") {
      return this.handleKeys(searchParams.get("probe") === "1");
    }
    if (request.method === "GET" && path === "/models") {
      if (searchParams.get("refresh") === "background") {
        const models = this.catalogModels();
        if (models.length > 0) {
          this.ctx.waitUntil(this.discover());
          return Response.json(models);
        }
      }
      await this.discover();
      return Response.json(this.catalogModels());
    }
    const [, channelId] = KEY_PATH_PATTERN.exec(path) ?? [];
    if (channelId && this.config.keys.some((key) => key.id === channelId)) {
      return this.updateKey(request, channelId);
    }
    return new Response(null, { status: 404 });
  }

  private async updateKey(request: Request, id: string) {
    const { sql } = this.ctx.storage;
    if (request.method === "PATCH") {
      const input = await request.json<{ enabled: boolean }>();
      sql.exec(
        "UPDATE keys SET enabled=? WHERE id=?",
        Number(input.enabled),
        id
      );
      await this.arm(Date.now() + 100);
      return new Response(null, { status: 204 });
    }
    if (request.method === "POST" && this.key(id).enabled) {
      // Permit a new handshake, while preserving channel and shared cooldowns.
      sql.exec("UPDATE keys SET health='healthy', checked_at=0 WHERE id=?", id);
      this.clients.delete(id);
      await this.discover();
      await this.arm(Date.now() + 100);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 409 });
  }

  private async nextDue() {
    const result =
      await this.env.DB.prepare(`SELECT MIN(CASE WHEN mcp_phase IS NULL THEN created_at+? ELSE mcp_due END) AS due
      FROM generation WHERE status='pending'`)
        .bind(TASK_TIMEOUT)
        .first<{ due: number | null }>();
    return result?.due ?? null;
  }

  private async fail(task: Task, message: string, code = "upstream") {
    const now = Date.now();
    const refundable = task.source !== "mcp" || code !== "moderation";
    const refundedAt = task.credit_cost > 0 && refundable ? now : null;
    await this.env.DB.prepare(`UPDATE generation SET status='failed', completed_at=?, updated_at=?, refunded_at=?,
      error_message=?, error_code=? WHERE id=? AND status='pending'`)
      .bind(
        now,
        now,
        refundedAt,
        refundedAt === null ? message : `${message}，预留积分已退还。`,
        code,
        task.id
      )
      .run();
  }

  private objectKey(task: Task) {
    return `generations/${task.user_id}/${task.id}`;
  }

  private async complete(task: Task, object: R2Object) {
    await completeStoredImage(this.env.DB, task.id, object);
  }

  private async submit(task: Task, config: KeyConfig) {
    const db = this.env.DB;
    const now = Date.now();
    // Persist before any network call. A lost response must never cause another submit.
    const model = this.channelModels(this.key(config.id)).find(
      (m) => m.id === task.model
    );
    if (
      !(
        model &&
        (await claimQueuedTask(
          db,
          task.id,
          config.id,
          now,
          model.free === true
        ))
      )
    ) {
      return;
    }
    task.mcp_phase = "submitting";
    this.ctx.storage.sql.exec(
      "UPDATE keys SET last_assigned=? WHERE id=?",
      now,
      config.id
    );
    const images =
      task.mode === "edit"
        ? (
            await resolveReferences(
              db,
              task.user_id,
              JSON.parse(task.reference_ids),
              config.id
            )
          ).images
        : undefined;
    const upstream = await this.client(config).submit({
      images,
      mode: task.mode,
      model: task.model,
      prompt: task.prompt,
      seed: task.seed ?? undefined,
      size: task.resolution === "auto" ? undefined : task.resolution,
      variant: task.variant ?? undefined,
    });
    await db
      .prepare(`UPDATE generation SET mcp_phase='running', mcp_task=?, mcp_due=?, updated_at=?
      WHERE id=? AND status='pending'`)
      .bind(upstream, Date.now() + this.pollMs, Date.now(), task.id)
      .run();
  }

  private async poll(task: Task, config: KeyConfig, upstream: string) {
    const result = await this.client(config).status(upstream);
    if (result.status === "error" || result.status === "cancelled") {
      await this.fail(task, "生图失败");
      return;
    }
    const phase = result.status === "done" ? "storing" : "running";
    await this.env.DB.prepare(
      "UPDATE generation SET mcp_phase=?, mcp_due=?, updated_at=? WHERE id=? AND status='pending'"
    )
      .bind(phase, Date.now() + this.pollMs, Date.now(), task.id)
      .run();
  }

  private async store(task: Task, config: KeyConfig, upstream: string) {
    const key = this.objectKey(task);
    let object = await this.env.BUCKET.head(key);
    if (!object) {
      const result = await this.client(config).result(upstream);
      const image =
        result.mimeType === "image/png"
          ? sanitizePng(result.bytes)
          : sanitizeJpeg(result.bytes);
      const reserved = await reserveImage(
        this.env.DB,
        { bytes: image.byteLength, id: task.id, key },
        storageLimit(
          typeof this.env.IMAGE_STORAGE_LIMIT_BYTES === "string"
            ? this.env.IMAGE_STORAGE_LIMIT_BYTES
            : undefined
        )
      );
      if (!reserved) {
        await this.fail(task, "图片存储暂时已满");
        return;
      }
      object = await this.env.BUCKET.put(key, image, {
        httpMetadata: { contentType: result.mimeType },
      });
    }
    await this.complete(task, object);
  }

  private async execute(task: Task, config: KeyConfig) {
    try {
      if (task.mcp_phase === "queued") {
        await this.submit(task, config);
      } else if (task.mcp_phase === "running" && task.mcp_task) {
        await this.poll(task, config, task.mcp_task);
      } else if (task.mcp_phase === "storing" && task.mcp_task) {
        await this.store(task, config, task.mcp_task);
      }
    } catch (error) {
      if (error instanceof McpError && error.code === "moderation") {
        await this.fail(task, "生图服务因内容审核拒绝了该请求", "moderation");
        return;
      }
      if (task.mcp_phase === "submitting") {
        if (!(error instanceof McpError)) {
          throw error;
        }
        this.keyFailure(config, error);
        await this.handleSubmitError(task, error);
        return;
      }
      const cooldown = this.keyFailure(config, error);
      if (
        task.mcp_phase === "storing" &&
        error instanceof McpError &&
        error.code === "image" &&
        task.mcp_attempts >= 2
      ) {
        await this.fail(task, "生成结果图片校验未通过", "image");
        return;
      }
      const delay =
        error instanceof Deferred
          ? error.delay
          : Math.min(60_000, this.pollMs * 2 ** Math.min(task.mcp_attempts, 6));
      await this.env.DB.prepare(`UPDATE generation
        SET mcp_attempts=mcp_attempts+1,mcp_due=? WHERE id=? AND status='pending'`)
        .bind(Date.now() + Math.max(cooldown, delay), task.id)
        .run();
    }
  }

  private async handleSubmitError(task: Task, error: McpError) {
    if (error.code === "rejected") {
      await this.fail(task, "生图服务拒绝了该请求");
      return;
    }
    // biome-ignore lint/suspicious/noUnnecessaryConditions: McpClient sets submissionMayHaveBeenSent after the request dispatch point.
    if (error.submissionMayHaveBeenSent && !error.definiteRejection) {
      await this.fail(task, "生图服务未确认是否收到请求");
      return;
    }
    const delay = error instanceof Deferred ? Math.min(error.delay, 5000) : 100;
    await this.env.DB.prepare(`UPDATE generation SET mcp_phase='queued',mcp_key=NULL,mcp_due=?
      WHERE id=? AND status='pending'`)
      .bind(Date.now() + delay, task.id)
      .run();
  }

  private get pollMs() {
    return this.env.RUN_MODE === "mock" ? 500 : 10_000;
  }

  private async expire(now: number) {
    const stopped =
      await this.env.DB.prepare(`SELECT g.* FROM generation g LEFT JOIN model_settings s ON s.id=g.model
      WHERE g.status='pending' AND (g.created_at<=? OR (g.mcp_phase='submitting' AND g.mcp_due<=?)
        OR (g.mcp_phase='queued' AND s.enabled=0)) ORDER BY g.created_at LIMIT 12`)
        .bind(now - TASK_TIMEOUT, now)
        .all<Task>();
    for (const task of stopped.results) {
      // Recover a completed R2 upload after a crash before committing D1.
      const image =
        task.mcp_phase === "storing"
          ? // biome-ignore lint/performance/noAwaitInLoops: Verify the deterministic object before the terminal update.
            await this.env.BUCKET.head(this.objectKey(task))
          : null;
      if (image) {
        await this.complete(task, image);
        continue;
      }
      const timeout =
        task.created_at <= now - TASK_TIMEOUT ||
        task.mcp_phase === "submitting";
      await this.fail(
        task,
        timeout ? "生图处理超时" : "生图模型已停用",
        timeout ? "timeout" : "invalid"
      );
    }
  }

  private async tick() {
    const now = Date.now();
    const db = this.env.DB;
    await this.expire(now);
    const existing = await db
      .prepare(`SELECT * FROM generation WHERE status='pending'
      AND mcp_phase IN ('running','storing') AND mcp_due<=? ORDER BY mcp_due LIMIT 5`)
      .bind(now)
      .all<Task>();
    const byId = new Map(this.config.keys.map((config) => [config.id, config]));
    for (const task of existing.results) {
      const config = byId.get(task.mcp_key ?? "");
      if (config && this.key(config.id).health !== "paused") {
        // biome-ignore lint/performance/noAwaitInLoops: A tick advances exactly one eligible upstream task.
        await this.execute(task, config);
        return;
      }
      await db
        .prepare(
          "UPDATE generation SET mcp_due=? WHERE id=? AND status='pending'"
        )
        .bind(now + 30_000, task.id)
        .run();
    }

    const oldest = await db
      .prepare(
        `SELECT min(mcp_due) AS due FROM generation WHERE status='pending' AND mcp_phase='queued'`
      )
      .first<{ due: number | null }>();
    if (!oldest || oldest.due === null || oldest.due > now) {
      return;
    }
    const settings = await db
      .prepare("SELECT generation_enabled FROM shop_settings WHERE id=1")
      .first<number>("generation_enabled");
    if (!settings) {
      await db
        .prepare(
          "UPDATE generation SET mcp_due=? WHERE status='pending' AND mcp_phase='queued' AND mcp_due<=?"
        )
        .bind(now + 15_000, now)
        .run();
      return;
    }

    await this.discover();
    const active = await this.activeCounts();
    const configs = [...this.config.keys].sort(
      (a, b) => this.key(a.id).last_assigned - this.key(b.id).last_assigned
    );
    for (const config of configs) {
      const key = this.key(config.id);
      const quota = this.group(config.groupId);
      const group = this.config.groups.find(
        (item) => item.id === config.groupId
      );
      const groupActive = configs.reduce(
        (total, candidate) =>
          total +
          (candidate.groupId === config.groupId
            ? (active.get(candidate.id) ?? 0)
            : 0),
        0
      );
      if (
        !(group && key.enabled) ||
        key.health !== "healthy" ||
        !this.channelModels(key).length ||
        (active.get(key.id) ?? 0) >= config.concurrency ||
        groupActive >= group.concurrency ||
        Math.max(
          key.cooldown,
          quota.cooldown,
          key.next_submit,
          quota.next_submit
        ) > Date.now()
      ) {
        continue;
      }
      // biome-ignore lint/performance/noAwaitInLoops: Re-read the oldest compatible task for each selected channel.
      const task = await db
        .prepare(`SELECT g.* FROM generation g LEFT JOIN model_settings s ON s.id=g.model
        WHERE g.status='pending' AND g.mcp_phase='queued' AND g.mcp_due<=? AND COALESCE(s.enabled,1)=1
          AND NOT EXISTS (SELECT 1 FROM generation earlier WHERE earlier.user_id=g.user_id
            AND earlier.status='pending' AND earlier.mcp_batch_index<g.mcp_batch_index)
          AND (g.reference_channel IS NULL OR g.reference_channel=?)
          AND EXISTS(SELECT 1 FROM json_each(?) m WHERE json_extract(m.value,'$.id')=g.model
            AND (s.enabled=1 OR json_extract(m.value,'$.free')=1)
            AND EXISTS(SELECT 1 FROM json_each(m.value,'$.modes') WHERE value=g.mode)
            AND (g.variant IS NULL OR EXISTS(SELECT 1 FROM json_each(m.value,'$.variants') WHERE value=g.variant))
            AND ((g.mode='t2i' AND EXISTS(SELECT 1 FROM json_each(m.value,'$.sizes') WHERE value=g.resolution))
              OR (g.mode='edit' AND json_array_length(g.reference_ids) BETWEEN 1 AND json_extract(m.value,'$.max_refs'))))
        ORDER BY g.created_at LIMIT 1`)
        .bind(now, key.id, key.models)
        .first<Task>();
      if (task) {
        await this.execute(task, config);
        return;
      }
    }
    await db
      .prepare(
        "UPDATE generation SET mcp_due=? WHERE status='pending' AND mcp_phase='queued' AND mcp_due<=?"
      )
      .bind(now + this.pollMs, now)
      .run();
  }

  async alarm() {
    try {
      await this.tick();
    } finally {
      const next = await this.nextDue();
      if (next !== null) {
        await this.arm(
          Math.max(
            Date.now() + (this.env.RUN_MODE === "mock" ? 100 : 1000),
            next
          )
        );
      }
    }
  }
}
