import { env } from "cloudflare:workers";
import { ForbiddenError } from "@/lib/errors";
import {
  INVITATION_SPEND_THRESHOLD,
  invitationDay,
} from "@/lib/invitation-policy";
import {
  createInvitationBatch,
  readInvitationBatchCodes,
} from "@/lib/invitations";

function memberBatch(userId: string, day: number) {
  return env.DB.prepare(
    `SELECT b.id,c.state,EXISTS (
       SELECT 1 FROM credit_entry e
       WHERE e.ref_type='invitation-inviter' AND e.ref_id=c.id AND e.reason='grant'
     ) AS rewarded FROM invitation_batch b JOIN invitation_code c ON c.batch_id=b.id
     WHERE b.created_by=? AND b.member_day=?`
  )
    .bind(userId, day)
    .first<{ id: string; rewarded: number; state: string }>();
}

export async function getMemberInvitation(
  userId: string,
  day = invitationDay()
) {
  const [member, batch] = await Promise.all([
    env.DB.prepare(
      `SELECT u.banned,u.user_pool,s.spent FROM user u
       JOIN member_invitation_spend s ON s.user_id=u.id WHERE u.id=?`
    )
      .bind(userId)
      .first<{ banned: number; spent: number; user_pool: string }>(),
    memberBatch(userId, day),
  ]);
  if (!member || member.banned) {
    throw new ForbiddenError("请使用正常状态的账号邀请好友。");
  }
  if (member.user_pool !== "local") {
    throw new ForbiddenError("Zenshi 社区账号暂不支持生成本站邀请码。");
  }

  const eligible = member.spent >= INVITATION_SPEND_THRESHOLD;
  const code =
    eligible &&
    batch &&
    (batch.state === "unused" || batch.state === "reserved")
      ? ((await readInvitationBatchCodes(batch.id)).codes[0] ?? null)
      : null;

  return {
    code,
    eligible,
    generated: Boolean(batch),
    rewarded: Boolean(batch?.rewarded),
    spent: member.spent,
    used: batch?.state === "used",
  };
}

export async function createMemberInvitation(userId: string) {
  const day = invitationDay();
  const invitation = await getMemberInvitation(userId, day);
  if (!invitation.eligible) {
    throw new ForbiddenError("累计成功生图消耗满 10 积分后，即可邀请好友。");
  }
  if (invitation.generated) {
    return invitation;
  }
  try {
    await createInvitationBatch({
      createdBy: userId,
      memberDay: day,
      note: "用户邀请",
      totalCount: 1,
    });
  } catch (error) {
    if (!(await memberBatch(userId, day))) {
      throw error;
    }
  }
  return getMemberInvitation(userId);
}
