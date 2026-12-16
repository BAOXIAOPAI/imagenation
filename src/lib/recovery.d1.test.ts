import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

import { reserveImage } from "@/lib/image-storage";

/**
 * Application-level recovery rehearsal against the isolated Miniflare D1/R2
 * bindings. Cloudflare's production D1/SQLite-DO PITR is exercised by the
 * platform, but is intentionally never invoked from tests because restoring a
 * production resource is destructive. This verifies that a captured D1 row,
 * reservation and private R2 object can be restored together.
 */
it("restores a generation row, reservation and private R2 object as one drill", async () => {
  const userId = crypto.randomUUID();
  const generationId = crypto.randomUUID();
  const objectKey = `generations/recovery-test/${generationId}.png`;
  const now = Date.now();
  const image = new TextEncoder().encode("synthetic recovery image");

  await env.DB.prepare(
    "INSERT INTO user(id,email,name,role,created_at,updated_at) VALUES(?,?,?,?,?,?)"
  )
    .bind(
      userId,
      `${userId}@example.test`,
      "Recovery test",
      "customer",
      now,
      now
    )
    .run();
  await env.DB.prepare(
    `INSERT INTO generation(
      id,user_id,prompt,model,resolution,aspect_ratio,credit_cost,status,
      object_key,media_type,completed_at,created_at,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
  )
    .bind(
      generationId,
      userId,
      "recovery drill",
      "test-model",
      "1024x1024",
      "1:1",
      1,
      "succeeded",
      objectKey,
      "image/png",
      now,
      now,
      now
    )
    .run();
  expect(
    await reserveImage(
      env.DB,
      { bytes: image.byteLength, id: generationId, key: objectKey },
      1024
    )
  ).toBe(true);
  await env.BUCKET.put(objectKey, image, {
    httpMetadata: { contentType: "image/png" },
  });

  const capturedRow = await env.DB.prepare(
    "SELECT id,user_id,object_key,media_type,status,completed_at FROM generation WHERE id=?"
  )
    .bind(generationId)
    .first<{
      id: string;
      user_id: string;
      object_key: string;
      media_type: string;
      status: string;
      completed_at: number;
    }>();
  const capturedObject = await env.BUCKET.get(objectKey);
  const capturedBytes = capturedObject
    ? new Uint8Array(await capturedObject.arrayBuffer())
    : null;
  expect(capturedRow?.object_key).toBe(objectKey);
  expect(capturedBytes).toEqual(image);

  await env.BUCKET.delete(objectKey);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM image_reservation WHERE generation_id=?").bind(
      generationId
    ),
    env.DB.prepare("DELETE FROM generation WHERE id=?").bind(generationId),
  ]);
  expect(await env.BUCKET.head(objectKey)).toBeNull();
  expect(
    await env.DB.prepare("SELECT id FROM generation WHERE id=?")
      .bind(generationId)
      .first()
  ).toBeNull();

  await env.DB.prepare(
    `INSERT INTO generation(
      id,user_id,prompt,model,resolution,aspect_ratio,credit_cost,status,
      object_key,media_type,completed_at,created_at,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
  )
    .bind(
      capturedRow?.id,
      capturedRow?.user_id,
      "recovery drill",
      "test-model",
      "1024x1024",
      "1:1",
      1,
      capturedRow?.status,
      capturedRow?.object_key,
      capturedRow?.media_type,
      capturedRow?.completed_at,
      now,
      now
    )
    .run();
  expect(
    await reserveImage(
      env.DB,
      {
        bytes: capturedBytes?.byteLength ?? 0,
        id: generationId,
        key: objectKey,
      },
      1024
    )
  ).toBe(true);
  await env.BUCKET.put(objectKey, capturedBytes ?? new Uint8Array(), {
    httpMetadata: { contentType: capturedRow?.media_type },
  });

  expect(await env.BUCKET.head(objectKey)).not.toBeNull();
  expect(
    await env.DB.prepare(
      "SELECT status,object_key,media_type FROM generation WHERE id=?"
    )
      .bind(generationId)
      .first()
  ).toMatchObject({
    media_type: "image/png",
    object_key: objectKey,
    status: "succeeded",
  });

  await env.BUCKET.delete(objectKey);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM image_reservation WHERE generation_id=?").bind(
      generationId
    ),
    env.DB.prepare("DELETE FROM generation WHERE id=?").bind(generationId),
    env.DB.prepare("DELETE FROM user WHERE id=?").bind(userId),
  ]);
});
