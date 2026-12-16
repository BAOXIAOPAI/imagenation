import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vitest";
import { IMAGE_RETENTION_MS } from "@/lib/catalog";
import {
  completeStoredImage,
  consumeMcpResult,
  MCP_RESULT_TTL_MS,
  reserveImage,
} from "@/lib/image-storage";
import { findWebImage, generationImageUrl } from "@/lib/images";
import { sweepExpiredImages } from "@/lib/scheduled";

const bytes = Uint8Array.of(0, 128, 255, 1);
const fixtures: { id: string; key: string; userId: string }[] = [];

afterEach(async () => {
  const tasks = fixtures.splice(0);
  if (!tasks.length) {
    return;
  }
  await env.BUCKET.delete(tasks.map((task) => task.key));
  await env.DB.batch(
    tasks.flatMap((task) => [
      env.DB.prepare(
        "DELETE FROM image_reservation WHERE generation_id=?"
      ).bind(task.id),
      env.DB.prepare("DELETE FROM user WHERE id=?").bind(task.userId),
    ])
  );
});

async function newTask(source: "mcp" | "web" = "mcp") {
  const userId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const keyId = crypto.randomUUID();
  const key = `generations/${userId}/${id}`;
  fixtures.push({ id, key, userId });
  const created = Date.now() - 20 * 60_000;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO user(id,email,name,created_at,updated_at) VALUES(?,?,'Storage test',?,?)"
    ).bind(userId, `${userId}@example.test`, created, created),
    env.DB.prepare(
      "UPDATE shop_settings SET mcp_enabled=1,mcp_require_pass=0 WHERE id=1"
    ),
    env.DB.prepare(
      "INSERT INTO mcp_api_key(id,user_id,key_hash,prefix,name,created_at) VALUES(?,?,?,'test','Store',?)"
    ).bind(keyId, userId, crypto.randomUUID(), created),
    env.DB.prepare(`INSERT INTO generation(id,user_id,prompt,model,resolution,aspect_ratio,credit_cost,status,created_at,updated_at,
      source,mcp_client_key_id,mcp_batch_id,mcp_batch_index,mcp_phase)
      VALUES(?,?,'image','storage-test','832x832','1:1',2,'pending',?,?,?,?,?,0,'queued')`).bind(
      id,
      userId,
      created,
      created,
      source,
      keyId,
      crypto.randomUUID()
    ),
  ]);
  if (!(await reserveImage(env.DB, { bytes: bytes.length, id, key }, 1024))) {
    throw new Error("Fixture reservation failed");
  }
  const object = await env.BUCKET.put(key, bytes, {
    httpMetadata: { contentType: "image/png" },
  });
  return {
    consume: () => consumeMcpResult(env.DB, env.BUCKET, userId, id),
    id,
    key,
    object,
    userId,
  };
}

const used = () =>
  env.DB.prepare(
    "SELECT used_bytes FROM image_storage WHERE id=1"
  ).first<number>("used_bytes");

it("starts the MCP TTL at successful storage, without extending it on recovery or changing web retention", async () => {
  const task = await newTask();
  expect(await task.consume()).toEqual({ status: "not_ready" });
  const now = Date.now();
  await completeStoredImage(env.DB, task.id, task.object, now);
  await completeStoredImage(env.DB, task.id, task.object, now + 20_000);
  const expiry = (id: string) =>
    env.DB.prepare(
      "SELECT completed_at,result_expires_at FROM generation WHERE id=?"
    )
      .bind(id)
      .first();
  expect(await expiry(task.id)).toEqual({
    completed_at: now,
    result_expires_at: now + 15 * 60_000,
  });
  expect(generationImageUrl(task.key, "mcp")).toBeNull();
  expect(
    await findWebImage(env.DB, { objectKey: task.key, userId: task.userId })
  ).toBeNull();
  expect(await findWebImage(env.DB, { adminTaskId: task.id })).toBeNull();
  expect(
    await consumeMcpResult(env.DB, env.BUCKET, crypto.randomUUID(), task.id)
  ).toEqual({ status: "not_found" });
  const web = await newTask("web");
  await completeStoredImage(env.DB, web.id, web.object, now);
  expect(await expiry(web.id)).toEqual({
    completed_at: now,
    result_expires_at: null,
  });
  expect(await web.consume()).toEqual({ status: "not_found" });
  expect(
    await findWebImage(env.DB, { objectKey: web.key, userId: web.userId })
  ).toMatchObject({ id: web.id });
  expect(await findWebImage(env.DB, { adminTaskId: web.id })).toMatchObject({
    id: web.id,
  });
});

it("delivers inline bytes to exactly one racing reader and releases the reservation", async () => {
  const task = await newTask();
  await completeStoredImage(env.DB, task.id, task.object);
  const results = await Promise.all([task.consume(), task.consume()]);
  expect(results).toContainEqual({
    data: "AID/AQ==",
    mimeType: "image/png",
    status: "ok",
  });
  expect(results).toContainEqual({ status: "consumed" });
  expect(await task.consume()).toEqual({ status: "consumed" });
  expect(await env.BUCKET.head(task.key)).toBeNull();
  expect(await used()).toBe(0);
});

it("does not burn on a transient R2 read failure and rechecks expiry after reading bytes", async () => {
  const task = await newTask();
  await completeStoredImage(env.DB, task.id, task.object);
  const image = await env.BUCKET.get(task.key);
  expect(image).not.toBeNull();
  const read = vi.spyOn(env.BUCKET, "get");
  try {
    read.mockRejectedValueOnce(new Error("temporary R2 failure"));
    expect(await task.consume()).toEqual({ status: "unavailable" });
    read.mockImplementationOnce(async () => {
      await env.DB.prepare(
        "UPDATE generation SET result_expires_at=? WHERE id=?"
      )
        .bind(Date.now(), task.id)
        .run();
      return image;
    });
    expect(await task.consume()).toEqual({ status: "expired" });
  } finally {
    read.mockRestore();
  }
  expect(
    await env.DB.prepare("SELECT result_consumed_at FROM generation WHERE id=?")
      .bind(task.id)
      .first()
  ).toEqual({ result_consumed_at: null });
  expect(await used()).toBe(bytes.length);
});

it.each(["R2", "D1"] as const)(
  "recovers failed %s cleanup without allowing another delivery",
  async (failure) => {
    const task = await newTask();
    await completeStoredImage(env.DB, task.id, task.object);
    const remove = vi.spyOn(env.BUCKET, "delete");
    try {
      if (failure === "R2") {
        remove.mockRejectedValueOnce(new Error("temporary R2 failure"));
      } else {
        await env.DB.prepare(
          "CREATE TRIGGER test_cleanup_failure BEFORE DELETE ON image_reservation BEGIN SELECT RAISE(ABORT,'test_cleanup_failure'); END"
        ).run();
      }
      expect((await task.consume()).status).toBe("ok");
      expect(await task.consume()).toEqual({ status: "consumed" });
      expect(Boolean(await env.BUCKET.head(task.key))).toBe(failure === "R2");
      expect(await used()).toBe(bytes.length);
    } finally {
      remove.mockRestore();
      if (failure === "D1") {
        await env.DB.prepare("DROP TRIGGER test_cleanup_failure").run();
      }
    }
    expect(await sweepExpiredImages()).toBe(1);
    expect(await env.BUCKET.head(task.key)).toBeNull();
    expect(await used()).toBe(0);
    expect(await task.consume()).toEqual({ status: "consumed" });
    expect(await sweepExpiredImages()).toBe(0);
  }
);

it("sweeps the 15-minute expiry boundary before a saturated ordinary history batch", async () => {
  const task = await newTask();
  const now = Date.now();
  await completeStoredImage(
    env.DB,
    task.id,
    task.object,
    now - MCP_RESULT_TTL_MS
  );
  expect(await sweepExpiredImages(now - 1)).toBe(0);
  const old = now - IMAGE_RETENTION_MS - 1;
  await env.DB.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<41)
    INSERT INTO generation(id,user_id,object_key,prompt,model,resolution,aspect_ratio,credit_cost,status,created_at,updated_at,completed_at)
    SELECT 'old-'||n,?1,'web-old/'||n,'old','web','832x832','1:1',0,'succeeded',?2,?2,?2 FROM seq`)
    .bind(task.userId, old)
    .run();
  const remove = vi.spyOn(env.BUCKET, "delete");
  try {
    expect(await sweepExpiredImages(now)).toBe(41);
    expect(remove.mock.calls[0]).toEqual([[task.key]]);
  } finally {
    remove.mockRestore();
  }
  expect(await task.consume()).toEqual({ status: "expired" });
  expect(await env.BUCKET.head(task.key)).toBeNull();
  expect(await used()).toBe(0);
  expect(await sweepExpiredImages(now)).toBe(1);
});
