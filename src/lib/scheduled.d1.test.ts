import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { generations, users } from "@/db/schema";
import { IMAGE_RETENTION_MS } from "@/lib/catalog";
import { reserveImage } from "@/lib/image-storage";
import { sweepExpiredImages } from "@/lib/scheduled";

async function historyRows(now: number) {
  const userId = crypto.randomUUID();
  await getDb()
    .insert(users)
    .values({ email: `${userId}@example.test`, id: userId, name: "Retention" });
  const cutoff = now - IMAGE_RETENTION_MS;
  const rows = [
    { completedAt: cutoff, status: "succeeded" },
    { completedAt: cutoff - 1, status: "failed" },
    { completedAt: null, status: "failed" },
    { completedAt: cutoff + 1, status: "succeeded" },
    { completedAt: null, status: "pending" },
  ] as const;
  const fixtures = rows.map((row) => ({
    aspectRatio: "1:1",
    completedAt: row.completedAt === null ? null : new Date(row.completedAt),
    createdAt: new Date(cutoff - 1000),
    creditCost: 0,
    id: crypto.randomUUID(),
    model: "mock-general",
    prompt: "retention fixture",
    resolution: "1024x1024",
    status: row.status,
    userId,
  }));
  await getDb().insert(generations).values(fixtures);
  return fixtures;
}

it("expires terminal history without images at 72 hours and keeps pending or newly completed tasks", async () => {
  const now = Date.UTC(2026, 10, 21);
  const rows = await historyRows(now);
  expect(await sweepExpiredImages(now)).toBe(3);
  const remaining = await getDb().select().from(generations);
  expect(remaining.map((row) => row.id).sort()).toEqual(
    rows
      .slice(3)
      .map((row) => row.id)
      .sort()
  );
  expect(await sweepExpiredImages(now)).toBe(0);
});

it("keeps history and storage reservations for retry when R2 deletion fails", async () => {
  const now = Date.UTC(2026, 10, 21);
  const [row] = await historyRows(now);
  const key = `generations/${row.userId}/${row.id}.png`;
  await env.DB.prepare("UPDATE generation SET object_key=? WHERE id=?")
    .bind(key, row.id)
    .run();
  await env.BUCKET.put(key, "image");
  await reserveImage(env.DB, { bytes: 5, id: row.id, key }, 100);
  const failure = vi
    .spyOn(env.BUCKET, "delete")
    .mockRejectedValueOnce(new Error("R2 unavailable"));
  try {
    await expect(sweepExpiredImages(now)).rejects.toThrow("R2 unavailable");
  } finally {
    failure.mockRestore();
  }
  expect(await env.BUCKET.head(key)).not.toBeNull();
  expect(
    await env.DB.prepare(
      "SELECT used_bytes FROM image_storage WHERE id=1"
    ).first<number>("used_bytes")
  ).toBe(5);
  expect(await sweepExpiredImages(now)).toBe(3);
  expect(await env.BUCKET.head(key)).toBeNull();
  expect(
    await env.DB.prepare(
      "SELECT used_bytes FROM image_storage WHERE id=1"
    ).first<number>("used_bytes")
  ).toBe(0);
});

it("cleans self-deleted images early while retaining settled task metadata", async () => {
  const now = Date.UTC(2026, 10, 21);
  const [, , , row] = await historyRows(now);
  const key = `generations/${row.userId}/${row.id}.png`;
  await env.DB.prepare(
    "UPDATE generation SET history_deleted_at=?, object_key=? WHERE id=?"
  )
    .bind(now, key, row.id)
    .run();
  await env.BUCKET.put(key, "image");
  await reserveImage(env.DB, { bytes: 5, id: row.id, key }, 100);
  expect(await sweepExpiredImages(now)).toBe(4);
  expect(await env.BUCKET.head(key)).toBeNull();
  expect(
    await env.DB.prepare("SELECT status,object_key FROM generation WHERE id=?")
      .bind(row.id)
      .first()
  ).toEqual({
    object_key: null,
    status: "succeeded",
  });
  expect(await sweepExpiredImages(now)).toBe(0);
  expect(
    await env.DB.prepare(
      "SELECT used_bytes FROM image_storage WHERE id=1"
    ).first("used_bytes")
  ).toBe(0);
});
