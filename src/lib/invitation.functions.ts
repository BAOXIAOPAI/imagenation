import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { z } from "zod";
import { recordAdminAudit } from "@/lib/admin-audit";
import { listSearchSchema } from "@/lib/admin-filters";
import { ensureAdminMutation } from "@/lib/admin-security";
import { getFreshSession } from "@/lib/auth";
import { ensureAdmin } from "@/lib/auth.functions";
import { ForbiddenError } from "@/lib/errors";
import {
  countDailyInvitationSignups,
  createInvitationBatch,
  readInvitationBatchCodes,
  listInvitationBatches as readInvitationBatches,
} from "@/lib/invitations";
import {
  createMemberInvitation,
  getMemberInvitation,
} from "@/lib/member-invitations";
import { consumeRateLimit } from "@/lib/rate-limit";

export const listInvitationBatches = createServerFn({ method: "GET" })
  .validator(listSearchSchema.pick({ page: true }).optional())
  .handler(async ({ data }) => {
    await ensureAdmin();
    const [batches, usedToday] = await Promise.all([
      readInvitationBatches(data?.page),
      countDailyInvitationSignups(),
    ]);
    return { ...batches, usedToday };
  });

export const loadMemberInvitation = createServerFn({ method: "GET" }).handler(
  async () => {
    const session = await getFreshSession(getRequestHeaders());
    if (session?.user.userPool !== "local") {
      return null;
    }
    return getMemberInvitation(session.user.id);
  }
);

export const issueMemberInvitation = createServerFn({ method: "POST" }).handler(
  async () => {
    const headers = getRequestHeaders();
    const session = await getFreshSession(headers);
    if (!session) {
      throw new ForbiddenError("请登录后邀请好友。");
    }
    if (session.user.userPool !== "local") {
      throw new ForbiddenError("Zenshi 社区账号暂不支持生成本站邀请码。");
    }
    const ip = headers.get("CF-Connecting-IP") ?? "local";
    await consumeRateLimit(
      "AUTH_LIMITER",
      `member-invitation:${ip}:${session.user.id}`
    );
    return createMemberInvitation(session.user.id);
  }
);

export const viewInvitationBatchCodes = createServerFn({ method: "POST" })
  .validator(z.object({ batchId: z.uuid() }))
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    const batch = await readInvitationBatchCodes(data.batchId);
    await recordAdminAudit(actor.user.id, {
      action: "invitation.batch.viewed",
      targetId: batch.batchId,
      targetType: "invitation_batch",
    });
    return batch;
  });

export const generateInvitationBatch = createServerFn({ method: "POST" })
  .validator(
    z.object({
      count: z.number().int().min(1).max(500),
      note: z.string().trim().max(120),
    })
  )
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    const batch = await createInvitationBatch({
      createdBy: actor.user.id,
      note: data.note,
      totalCount: data.count,
    });
    await recordAdminAudit(actor.user.id, {
      action: "invitation.batch.generated",
      targetId: batch.batchId,
      targetType: "invitation_batch",
    });
    return batch;
  });
