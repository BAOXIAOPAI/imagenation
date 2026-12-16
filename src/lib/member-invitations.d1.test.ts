import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { getDb } from "@/db";
import { accounts, creditEntries, generations, users } from "@/db/schema";
import { getBalance } from "@/lib/credits";
import { invitationDay } from "@/lib/invitation-policy";
import {
  countDailyInvitationSignups,
  createInvitationBatch,
  reserveInvitationCode,
} from "@/lib/invitations";
import {
  createMemberInvitation,
  getMemberInvitation,
} from "@/lib/member-invitations";

function createUser(options: { codeId?: string; sponsor?: boolean } = {}) {
  const id = crypto.randomUUID();
  return getDb()
    .insert(users)
    .values({
      email: `${id}@example.test`,
      id,
      name: "Synthetic member",
      signupInvitationId: options.codeId,
      sponsorConfirmed: options.sponsor,
    })
    .returning({ id: users.id })
    .then(([user]) => user.id);
}

async function qualifyingUser() {
  const id = await createUser();
  await getDb().insert(creditEntries).values({
    delta: -10,
    id: crypto.randomUUID(),
    reason: "spend",
    refId: crypto.randomUUID(),
    refType: "generation",
    userId: id,
  });
  return id;
}

it("requires ten successful generation credits even for a formerly eligible account", async () => {
  const id = await createUser({ sponsor: true });
  const legacy = await createInvitationBatch({
    createdBy: id,
    memberDay: invitationDay(),
    note: "Legacy invitation",
    totalCount: 1,
  });
  await expect(reserveInvitationCode(legacy.codes[0])).resolves.toBeNull();
  const task = crypto.randomUUID();
  await getDb().insert(generations).values({
    aspectRatio: "1:1",
    creditCost: 10,
    id: task,
    model: "test",
    prompt: "An illustrated cat",
    resolution: "832x832",
    userId: id,
  });
  await getDb().insert(creditEntries).values({
    delta: -10,
    id: crypto.randomUUID(),
    reason: "spend",
    refId: task,
    refType: "generation",
    userId: id,
  });
  await expect(createMemberInvitation(id)).rejects.toThrow("10 积分");
  await getDb()
    .update(generations)
    .set({ status: "succeeded" })
    .where(eq(generations.id, task));
  await expect(getMemberInvitation(id)).resolves.toMatchObject({
    eligible: true,
    spent: 10,
  });
  await getDb().delete(generations).where(eq(generations.id, task));
  await expect(getMemberInvitation(id)).resolves.toMatchObject({
    eligible: true,
    spent: 10,
  });
});

it("issues one code across concurrent requests and credits both members once", async () => {
  const inviterId = await qualifyingUser();
  const [first, second] = await Promise.all([
    createMemberInvitation(inviterId),
    createMemberInvitation(inviterId),
  ]);
  expect(first.code).toBeTruthy();
  expect(first.code).toBe(second.code);
  if (!first.code) {
    throw new Error("Expected a member invitation code");
  }
  const reservation = await reserveInvitationCode(first.code);
  if (!reservation) {
    throw new Error("Expected to reserve the invitation code");
  }
  const invitedId = await createUser({ codeId: reservation.codeId });
  await expect(createUser({ codeId: reservation.codeId })).rejects.toThrow();
  await expect(getBalance(inviterId)).resolves.toBe(0);
  await expect(getBalance(invitedId)).resolves.toBe(0);
  await expect(getMemberInvitation(inviterId)).resolves.toMatchObject({
    rewarded: false,
    used: true,
  });
  const credential = {
    accountId: invitedId,
    password: "synthetic-hash",
    providerId: "credential",
    userId: invitedId,
  };
  await getDb()
    .insert(accounts)
    .values([
      { ...credential, id: crypto.randomUUID() },
      { ...credential, id: crypto.randomUUID() },
    ]);
  await expect(getBalance(inviterId)).resolves.toBe(100);
  await expect(getBalance(invitedId)).resolves.toBe(100);
  const entries = await getDb()
    .select()
    .from(creditEntries)
    .where(eq(creditEntries.refId, reservation.codeId));
  expect(entries.map((entry) => entry.delta)).toEqual([100, 100]);
  await expect(getMemberInvitation(inviterId)).resolves.toMatchObject({
    code: null,
    generated: true,
    rewarded: true,
    used: true,
  });
});

it("expires yesterday’s member code while allowing unlimited daily invitation signups", async () => {
  const owner = await qualifyingUser();
  const yesterday = await createInvitationBatch({
    createdBy: owner,
    memberDay: invitationDay() - 1,
    note: "Synthetic expired code",
    totalCount: 1,
  });
  await expect(reserveInvitationCode(yesterday.codes[0])).resolves.toBeNull();
  expect(invitationDay(Date.parse("2026-11-25T16:00:00Z"))).toBe(
    invitationDay(Date.parse("2026-11-25T15:59:59.999Z")) + 1
  );

  const beforeCount = await countDailyInvitationSignups();
  const batchSize = 25;
  const legacy = await createInvitationBatch({
    createdBy: owner,
    note: "Synthetic batch",
    totalCount: batchSize,
  });
  const reservations = await Promise.all(
    legacy.codes.map(reserveInvitationCode)
  );
  const signups = await Promise.allSettled(
    reservations.map((reservation) => {
      if (!reservation) {
        throw new Error("Expected a reservation");
      }
      return createUser({ codeId: reservation.codeId });
    })
  );
  expect(
    signups.filter((result) => result.status === "fulfilled")
  ).toHaveLength(batchSize);
  expect(signups.filter((result) => result.status === "rejected")).toHaveLength(
    0
  );
  await expect(countDailyInvitationSignups()).resolves.toBe(
    beforeCount + batchSize
  );
  const rewards = await env.DB.prepare(
    "SELECT count(*) AS count FROM credit_entry WHERE user_id=? AND reason='grant'"
  )
    .bind(owner)
    .first("count");
  expect(rewards).toBe(0);
});
