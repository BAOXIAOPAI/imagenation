import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { cancelQueuedGeneration, readAdminMetrics } from "@/lib/admin-metrics";

const beforeMidnight = Date.parse("2026-11-17T15:59:59.999Z");
const midnight = beforeMidnight + 1;
const now = Date.parse("2026-11-17T17:30:00Z");

function user(id: string, createdAt: number) {
  return env.DB.prepare(
    "INSERT INTO user(id,email,name,created_at,updated_at) VALUES(?,?,?,?,?)"
  ).bind(id, `${id}@example.test`, id, createdAt, createdAt);
}

function task({
  id,
  owner,
  status,
  completedAt,
  phase,
  key,
  error,
}: {
  id: string;
  owner: string;
  status: string;
  completedAt?: number;
  phase?: string;
  key?: string;
  error?: string;
}) {
  return env.DB.prepare(`INSERT INTO generation
    (id,user_id,status,model,prompt,aspect_ratio,resolution,credit_cost,
      created_at,updated_at,completed_at,mcp_phase,mcp_key,error_code)
    VALUES(?,?,?,'fixture','fixture','1:1','1024x1024',3,?,?,?,?,?,?)`).bind(
    id,
    owner,
    status,
    midnight,
    now,
    completedAt ?? null,
    phase ?? null,
    key ?? null,
    error ?? null
  );
}

describe("admin reporting", () => {
  it("uses Beijing midnight and distinguishes successful spend, failures and operator cancellation", async () => {
    await env.DB.batch([
      user("before", beforeMidnight),
      user("after", midnight),
      env.DB.prepare(
        "INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at) VALUES('pack','Test','1',10,1,?)"
      ).bind(beforeMidnight),
      env.DB.prepare(
        "INSERT INTO redeem_batch VALUES('batch','pack','Test',?)"
      ).bind(beforeMidnight),
      env.DB.prepare(`INSERT INTO redeem_code(id,batch_id,digest,ciphertext,iv,hint,credits)
        VALUES('used','batch','hash','','','test',10)`),
      env.DB.prepare(`UPDATE redeem_code SET state='redeemed',
        redeemed_at=?, redeemed_by='after' WHERE id='used'`).bind(now),
      task({
        completedAt: midnight,
        id: "success",
        owner: "after",
        status: "succeeded",
      }),
      task({
        completedAt: now,
        error: "upstream",
        id: "failure",
        owner: "after",
        status: "failed",
      }),
      task({
        completedAt: now,
        error: "admin_cancelled",
        id: "cancelled",
        owner: "after",
        status: "failed",
      }),
      task({
        id: "queued",
        owner: "before",
        phase: "queued",
        status: "pending",
      }),
      task({
        id: "running",
        key: "primary",
        owner: "after",
        phase: "poll",
        status: "pending",
      }),
    ]);

    const today = await readAdminMetrics(env.DB, "today", now);
    expect(today.snapshot).toEqual({
      available: 10,
      oldestQueuedAt: midnight,
      queued: 1,
      running: 1,
      users: 2,
    });
    expect(today.totals).toEqual({
      failed: 1,
      redeemed: 1,
      signups: 1,
      spent: 3,
      submitted: 5,
      succeeded: 1,
    });
    expect(today.buckets).toHaveLength(2);
    expect(today.buckets[0]).toMatchObject({ signups: 1, start: midnight });
    expect(today.buckets[1]).toMatchObject({ failed: 1, redeemed: 1 });
    const week = await readAdminMetrics(env.DB, "7d", now);
    expect(week.buckets).toHaveLength(7);
    expect(week.totals.signups).toBe(2);
    expect(week.buckets[0]).toMatchObject({ submitted: 0, succeeded: 0 });
    const month = await readAdminMetrics(env.DB, "30d", now);
    expect(month.buckets).toHaveLength(30);
    expect(month.totals).toEqual(week.totals);
  });

  it("cancels only unclaimed queued tasks and refunds only once", async () => {
    await env.DB.batch([
      user("waiting", midnight),
      user("working", midnight),
      env.DB.prepare(
        "INSERT INTO credit_account(user_id,balance,created_at,updated_at) VALUES('waiting',7,?,?)"
      ).bind(midnight, midnight),
      task({
        id: "waiting-job",
        owner: "waiting",
        phase: "queued",
        status: "pending",
      }),
      task({
        id: "working-job",
        key: "primary",
        owner: "working",
        phase: "submitting",
        status: "pending",
      }),
    ]);

    const results = await Promise.all([
      cancelQueuedGeneration(env.DB, "waiting-job", now),
      cancelQueuedGeneration(env.DB, "waiting-job", now),
    ]);
    expect(results.sort()).toEqual([false, true]);
    expect(await cancelQueuedGeneration(env.DB, "working-job", now)).toBe(
      false
    );
    expect(
      await env.DB.prepare(
        "SELECT balance FROM credit_account WHERE user_id='waiting'"
      ).first("balance")
    ).toBe(10);
    expect(
      await env.DB.prepare(
        "SELECT count(*) AS count FROM credit_entry WHERE ref_id='waiting-job' AND reason='refund'"
      ).first("count")
    ).toBe(1);
    expect(
      await env.DB.prepare(
        "SELECT status FROM generation WHERE id='working-job'"
      ).first("status")
    ).toBe("pending");
  });
});
