import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { reserveImage } from "@/lib/image-storage";
import { sweepExpiredImages } from "@/lib/scheduled";

it("atomically caps image reservations and releases space after orphan cleanup", async () => {
  const make = (bytes: number) => {
    const id = crypto.randomUUID();
    return { bytes, id, key: `generations/storage-test/${id}` };
  };
  const first = make(6);
  const second = make(6);
  const attempts = await Promise.all([
    reserveImage(env.DB, first, 10),
    reserveImage(env.DB, second, 10),
  ]);
  expect(attempts.filter(Boolean)).toHaveLength(1);
  const accepted = attempts[0] ? first : second;
  const rejected = attempts[0] ? second : first;
  const readUsed = () =>
    env.DB.prepare(
      "SELECT used_bytes FROM image_storage WHERE id=1"
    ).first<number>("used_bytes");
  expect(await readUsed()).toBe(6);
  expect(await reserveImage(env.DB, accepted, 10)).toBe(true);
  expect(await readUsed()).toBe(6);

  await env.BUCKET.put(accepted.key, "image!");
  await sweepExpiredImages();
  expect(await env.BUCKET.head(accepted.key)).toBeNull();
  expect(await readUsed()).toBe(0);
  expect(await reserveImage(env.DB, rejected, 10)).toBe(true);
});
