import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { REQUEST_LIMITS } from "@/lib/request-limits";
import {
  handleRequestQuota,
  type RequestGateStorage,
} from "@/mcp/request-gate";

const databases: DatabaseSync[] = [];
const hash = "a".repeat(64);
const otherHash = "b".repeat(64);

function sqliteStorage() {
  const database = new DatabaseSync(":memory:");
  databases.push(database);
  const storage: RequestGateStorage = {
    sql: {
      exec: (query, ...bindings) => {
        const rows = database.prepare(query).all(...bindings);
        return { toArray: () => rows };
      },
    },
    transactionSync: (closure) => {
      database.exec("BEGIN IMMEDIATE");
      try {
        const result = closure();
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { database, storage };
}

function hit(storage: RequestGateStorage, input: unknown, now: number) {
  return handleRequestQuota(
    new Request("https://scheduler.internal/request-quota", {
      body: JSON.stringify(input),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    }),
    storage,
    now
  );
}

afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close();
  }
});

describe("persistent SQLite request quotas", () => {
  it.each(
    Object.entries(REQUEST_LIMITS).map(([limiter, limit]) => ({
      limit,
      limiter,
    }))
  )(
    "enforces the fixed server-owned $limiter quota under concurrent requests",
    async ({ limiter, limit }) => {
      const { database, storage } = sqliteStorage();
      const responses = await Promise.all(
        Array.from({ length: limit + 10 }, () =>
          hit(storage, { keyHash: hash, limiter }, 1000)
        )
      );
      expect(
        responses.filter((response) => response.status === 204)
      ).toHaveLength(limit);
      expect(
        responses.filter((response) => response.status === 429)
      ).toHaveLength(10);
      expect(
        database.prepare("SELECT used FROM request_quota").get()?.used
      ).toBe(limit);
    }
  );

  it("isolates both limiter namespaces and caller hashes", async () => {
    const { database, storage } = sqliteStorage();
    await Promise.all(
      Array.from({ length: 10 }, () =>
        hit(storage, { keyHash: hash, limiter: "AUTH_LIMITER" }, 1000)
      )
    );
    expect(
      (await hit(storage, { keyHash: hash, limiter: "AUTH_LIMITER" }, 1000))
        .status
    ).toBe(429);
    expect(
      (
        await hit(
          storage,
          { keyHash: otherHash, limiter: "AUTH_LIMITER" },
          1000
        )
      ).status
    ).toBe(204);
    expect(
      (await hit(storage, { keyHash: hash, limiter: "GENERATE_LIMITER" }, 1000))
        .status
    ).toBe(204);
    expect(
      database.prepare("SELECT count(*) AS n FROM request_quota").get()?.n
    ).toBe(3);
  });

  it("retains quota across handler calls and clears expired records at the next minute", async () => {
    const { database, storage } = sqliteStorage();
    await Promise.all(
      Array.from({ length: 10 }, () =>
        hit(storage, { keyHash: hash, limiter: "AUTH_LIMITER" }, 59_000)
      )
    );
    const denied = await hit(
      storage,
      { keyHash: hash, limiter: "AUTH_LIMITER" },
      59_999
    );
    expect(denied.status).toBe(429);
    expect(denied.headers.get("Retry-After")).toBe("1");
    expect(
      (
        await hit(
          storage,
          { keyHash: otherHash, limiter: "AUTH_LIMITER" },
          60_000
        )
      ).status
    ).toBe(204);
    const rows = database
      .prepare("SELECT key_hash,used,window_start FROM request_quota")
      .all();
    expect(rows).toEqual([
      { key_hash: otherHash, used: 1, window_start: 60_000 },
    ]);
    expect(
      (await hit(storage, { keyHash: hash, limiter: "AUTH_LIMITER" }, 60_000))
        .status
    ).toBe(204);
  });

  it.each([
    { keyHash: hash, limiter: "UNKNOWN_LIMITER" },
    { keyHash: "127.0.0.1", limiter: "AUTH_LIMITER" },
    { keyHash: "a".repeat(65), limiter: "AUTH_LIMITER" },
    { keyHash: "A".repeat(64), limiter: "AUTH_LIMITER" },
    { keyHash: hash, limiter: "AUTH_LIMITER", namespace: "injected" },
    { keyHash: hash, limiter: "AUTH_LIMITER", scope: "injected" },
    { keyHash: hash, limiter: "A".repeat(33) },
  ])(
    "rejects untrusted quota input without creating a table: %j",
    async (input) => {
      const { database, storage } = sqliteStorage();
      expect((await hit(storage, input, 1000)).status).toBe(400);
      expect(
        database
          .prepare("SELECT name FROM sqlite_master WHERE name='request_quota'")
          .all()
      ).toEqual([]);
    }
  );

  it("rejects oversized JSON before touching SQLite", async () => {
    const { database, storage } = sqliteStorage();
    expect(
      (
        await hit(
          storage,
          { keyHash: "a".repeat(600), limiter: "AUTH_LIMITER" },
          1000
        )
      ).status
    ).toBe(400);
    expect(
      database
        .prepare("SELECT name FROM sqlite_master WHERE name='request_quota'")
        .all()
    ).toEqual([]);
  });
});
