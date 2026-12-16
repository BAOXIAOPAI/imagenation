import { getDb } from "@/db";
import { adminAuditLogs } from "@/db/schema";
import { createId } from "@/lib/ids";

export async function recordAdminAudit(
  actorUserId: string,
  input: { action: string; targetId?: string; targetType: string }
): Promise<void> {
  try {
    await getDb()
      .insert(adminAuditLogs)
      .values({
        action: input.action,
        actorUserId,
        createdAt: Date.now(),
        id: createId(),
        targetId: input.targetId ?? null,
        targetType: input.targetType,
      });
  } catch {
    console.error("Unable to persist administrator audit event", {
      action: input.action,
      targetType: input.targetType,
    });
  }
}
