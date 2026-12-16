import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { recordAdminAudit } from "@/lib/admin-audit";
import { createId } from "@/lib/ids";

describe("administrator audit trail", () => {
  it("records the actor and target for a successful mutation", async () => {
    const actorUserId = createId();
    await getDb()
      .insert(users)
      .values({
        email: `${actorUserId}@example.test`,
        id: actorUserId,
        name: "Admin test",
        role: "admin",
      });

    await recordAdminAudit(actorUserId, {
      action: "model.saved",
      targetId: "image-model-a",
      targetType: "model",
    });

    const rows = await getDb().query.adminAuditLogs.findMany({
      where: (row, operators) => operators.eq(row.actorUserId, actorUserId),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "model.saved",
      actorUserId,
      targetId: "image-model-a",
      targetType: "model",
    });
  });

  it("keeps the audit record if its administrator account is removed", async () => {
    const actorUserId = createId();
    await getDb()
      .insert(users)
      .values({
        email: `${actorUserId}@example.test`,
        id: actorUserId,
        name: "Admin test",
        role: "admin",
      });

    await recordAdminAudit(actorUserId, {
      action: "queue.woken",
      targetType: "queue",
    });
    await getDb().delete(users).where(eq(users.id, actorUserId));

    const rows = await getDb().query.adminAuditLogs.findMany({
      where: (row, operators) => operators.eq(row.targetType, "queue"),
    });
    expect(rows.at(-1)).toMatchObject({
      action: "queue.woken",
      actorUserId: null,
      targetType: "queue",
    });
  });
});
