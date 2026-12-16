import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { invitationCodes, users } from "@/db/schema";
import { createId, hashToken } from "@/lib/ids";
import {
  completeInvitationReservation,
  createInvitationBatch,
  currentSignupInvitationId,
  listInvitationBatches,
  normalizeInvitationCode,
  readInvitationBatchCodes,
  releaseInvitationReservation,
  reserveInvitationCode,
  withSignupInvitation,
} from "@/lib/invitations";

describe("invitation codes", () => {
  it("creates the maximum batch with bounded D1 statements", async () => {
    const actorUserId = createId();
    await getDb()
      .insert(users)
      .values({
        email: `${actorUserId}@example.test`,
        id: actorUserId,
        name: "Invitation batch test admin",
        role: "admin",
      });

    const batch = await createInvitationBatch({
      createdBy: actorUserId,
      note: "Maximum batch test",
      totalCount: 500,
    });
    expect(batch.codes).toHaveLength(500);

    const count = await env.DB.prepare(
      "SELECT count(*) AS count FROM invitation_code WHERE batch_id=?"
    )
      .bind(batch.batchId)
      .first<{ count: number }>();
    expect(count?.count).toBe(500);
    await expect(readInvitationBatchCodes(batch.batchId)).resolves.toEqual(
      batch
    );
  });

  it("stores a lookup hash and allows one concurrent reservation", async () => {
    const actorUserId = createId();
    await getDb()
      .insert(users)
      .values({
        email: `${actorUserId}@example.test`,
        id: actorUserId,
        name: "Invitation test admin",
        role: "admin",
      });

    const batch = await createInvitationBatch({
      createdBy: actorUserId,
      note: "D1 test",
      totalCount: 1,
    });
    const [code] = batch.codes;
    if (!code) {
      throw new Error("Expected one generated invitation code.");
    }
    const row = await getDb().query.invitationCodes.findFirst({
      where: eq(invitationCodes.batchId, batch.batchId),
    });
    expect(row?.codeHash).toBe(await hashToken(code.replaceAll("-", "")));
    expect(row?.codeHash).not.toContain(code);

    const [first, second] = await Promise.all([
      reserveInvitationCode(code),
      reserveInvitationCode(code.toLowerCase()),
    ]);
    expect(Boolean(first) !== Boolean(second)).toBe(true);
    const reservation = first ?? second;
    if (!reservation) {
      throw new Error("Expected one reservation to win.");
    }

    await releaseInvitationReservation(reservation);
    const retry = await reserveInvitationCode(code);
    expect(retry).not.toBeNull();
    if (!retry) {
      throw new Error("Expected released invitation to be reusable.");
    }
    const invitedUserId = createId();
    await getDb()
      .insert(users)
      .values({
        email: `${invitedUserId}@example.test`,
        id: invitedUserId,
        name: "Invited user",
        signupInvitationId: retry.codeId,
      });
    expect(await completeInvitationReservation(retry, invitedUserId)).toBe(
      true
    );
    await releaseInvitationReservation(retry);
    expect(await reserveInvitationCode(code)).toBeNull();

    const stored = await env.DB.prepare(
      "SELECT state, used_by FROM invitation_code WHERE id=?"
    )
      .bind(retry.codeId)
      .first<{ state: string; used_by: string | null }>();
    expect(stored).toEqual({ state: "used", used_by: invitedUserId });
  });

  it("preserves signup on legacy batches without exposing a recoverable code", async () => {
    const oldBatch = await createInvitationBatch({
      createdBy: await createActor(),
      note: "Legacy batch",
      totalCount: 1,
    });
    await env.DB.prepare(
      "UPDATE invitation_batch SET encrypted_codes=NULL WHERE id=?"
    )
      .bind(oldBatch.batchId)
      .run();

    const { rows } = await listInvitationBatches();
    expect(rows.find((row) => row.id === oldBatch.batchId)).toMatchObject({
      recoverable: false,
      unused: 1,
    });
    await expect(readInvitationBatchCodes(oldBatch.batchId)).rejects.toThrow(
      "无法找回邀请码原文"
    );
    await expect(
      reserveInvitationCode(oldBatch.codes[0])
    ).resolves.not.toBeNull();
  });

  it("normalizes pasted codes and rejects malformed codes", () => {
    expect(normalizeInvitationCode(" abcd-efgh jkmn-2345 ")).toBe(
      "ABCDEFGHJKMN2345"
    );
    expect(normalizeInvitationCode("not-a-code")).toBeNull();
    expect(normalizeInvitationCode("=CSV-FORMULA")).toBeNull();
  });

  it("recovers expired reservations without releasing a newer owner", async () => {
    const batch = await createInvitationBatch({
      createdBy: await createActor(),
      note: "Expiry",
      totalCount: 1,
    });
    const first = await reserveInvitationCode(batch.codes[0]);
    if (!first) {
      throw new Error("Expected reservation");
    }
    await env.DB.prepare(
      "UPDATE invitation_code SET reserved_until=? WHERE id=?"
    )
      .bind(Date.now() - 1000, first.codeId)
      .run();
    const second = await reserveInvitationCode(batch.codes[0]);
    if (!second) {
      throw new Error("Expected expired reservation recovery");
    }
    expect(second.reservationId).not.toBe(first.reservationId);
    await releaseInvitationReservation(first);
    expect(await reserveInvitationCode(batch.codes[0])).toBeNull();
    await expect(
      withSignupInvitation(first, currentSignupInvitationId)
    ).rejects.toMatchObject({ body: { code: "INVITATION_INVALID" } });
    expect(await withSignupInvitation(second, currentSignupInvitationId)).toBe(
      second.codeId
    );
    expect(await currentSignupInvitationId()).toBeNull();
  });

  it("atomically consumes a code with the user and rejects reuse or expired claims", async () => {
    const batch = await createInvitationBatch({
      createdBy: await createActor(),
      note: "Atomic",
      totalCount: 2,
    });
    const reservation = await reserveInvitationCode(batch.codes[0]);
    if (!reservation) {
      throw new Error("Expected reservation");
    }
    const userId = createId();
    const insertUser = (id: string, invitationId: string) =>
      getDb()
        .insert(users)
        .values({
          email: `${id}@example.test`,
          id,
          name: "Invited",
          signupInvitationId: invitationId,
        });
    await insertUser(userId, reservation.codeId);
    expect(await completeInvitationReservation(reservation, userId)).toBe(true);
    await expect(insertUser(createId(), reservation.codeId)).rejects.toThrow();
    const expired = await reserveInvitationCode(batch.codes[1]);
    if (!expired) {
      throw new Error("Expected reservation");
    }
    await env.DB.prepare(
      "UPDATE invitation_code SET reserved_until=1 WHERE id=?"
    )
      .bind(expired.codeId)
      .run();
    const rejectedId = createId();
    await expect(insertUser(rejectedId, expired.codeId)).rejects.toThrow();
    expect(
      await getDb().query.user.findFirst({ where: eq(users.id, rejectedId) })
    ).toBeUndefined();
    const { rows } = await listInvitationBatches();
    expect(rows.find((row) => row.id === batch.batchId)).toMatchObject({
      recoverable: true,
      reserved: 0,
      unused: 1,
      used: 1,
    });
  });
});

async function createActor() {
  const id = createId();
  await getDb()
    .insert(users)
    .values({ email: `${id}@example.test`, id, name: "Admin", role: "admin" });
  return id;
}
