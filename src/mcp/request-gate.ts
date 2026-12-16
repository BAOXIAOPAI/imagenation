import { REQUEST_LIMITS, type RequestLimiter } from "@/lib/request-limits";

const KEY_HASH_PATTERN = /^[a-f0-9]{64}$/;
const LIMITER_PATTERN = /^[A-Z_]{1,32}$/;
const WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 512;

export type RequestGateStorage = {
  sql: {
    exec: (
      query: string,
      ...bindings: (string | number)[]
    ) => { toArray: () => Record<string, unknown>[] };
  };
  transactionSync: <T>(closure: () => T) => T;
};

type RequestQuotaInput = { keyHash: string; limiter: RequestLimiter };

function quotaInput(input: unknown): RequestQuotaInput | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const values = Object.entries(input as Record<string, unknown>);
  if (
    values.length !== 2 ||
    values.some(([name]) => name !== "limiter" && name !== "keyHash")
  ) {
    return null;
  }
  const limiter = values.find(([name]) => name === "limiter")?.[1];
  const keyHash = values.find(([name]) => name === "keyHash")?.[1];
  if (
    typeof limiter !== "string" ||
    !LIMITER_PATTERN.test(limiter) ||
    !Object.hasOwn(REQUEST_LIMITS, limiter) ||
    typeof keyHash !== "string" ||
    !KEY_HASH_PATTERN.test(keyHash)
  ) {
    return null;
  }
  return { keyHash, limiter: limiter as RequestLimiter };
}

/** The table is created only when the dedicated request-gate route is used. */
function consumeQuota(
  storage: RequestGateStorage,
  input: RequestQuotaInput,
  now: number
) {
  const windowStart = Math.floor(now / WINDOW_MS) * WINDOW_MS;
  return storage.transactionSync(() => {
    const { sql } = storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS request_quota (
      limiter TEXT NOT NULL, key_hash TEXT NOT NULL, window_start INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, used INTEGER NOT NULL CHECK(used>0),
      PRIMARY KEY(limiter,key_hash)
    )`);
    sql.exec(
      "CREATE INDEX IF NOT EXISTS request_quota_expiry ON request_quota(expires_at)"
    );
    sql.exec("DELETE FROM request_quota WHERE expires_at<=?", now);
    const rows = sql
      .exec(
        `INSERT INTO request_quota(limiter,key_hash,window_start,expires_at,used)
        VALUES(?,?,?,?,1)
        ON CONFLICT(limiter,key_hash) DO UPDATE SET used=request_quota.used+1
          WHERE request_quota.window_start=excluded.window_start AND request_quota.used<?
        RETURNING used`,
        input.limiter,
        input.keyHash,
        windowStart,
        windowStart + WINDOW_MS,
        REQUEST_LIMITS[input.limiter]
      )
      .toArray();
    return rows.length === 1;
  });
}

async function readInput(request: Request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) {
    return null;
  }
  const reader = request.body?.getReader();
  if (!reader) {
    return null;
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: Bound and decode one ordered internal request stream.
      const part = await reader.read();
      if (part.done) {
        break;
      }
      bytes += part.value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        return null;
      }
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return quotaInput(JSON.parse(new TextDecoder().decode(data)));
  } catch {
    return null;
  }
}

/** Only hashed caller keys and fixed server-owned limiter namespaces are accepted. */
export async function handleRequestQuota(
  request: Request,
  storage: RequestGateStorage,
  now = Date.now()
) {
  const input = await readInput(request);
  if (!input) {
    return new Response(null, { status: 400 });
  }
  if (consumeQuota(storage, input, now)) {
    return new Response(null, { status: 204 });
  }
  const retryAfter = Math.ceil((WINDOW_MS - (now % WINDOW_MS)) / 1000);
  return new Response(null, {
    headers: { "Retry-After": String(retryAfter) },
    status: 429,
  });
}
