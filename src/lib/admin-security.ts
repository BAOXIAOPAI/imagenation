import { getRequestHeaders } from "@tanstack/react-start/server";
import { isAdminMfaReady } from "@/lib/admin-policy";
import { getFreshSession } from "@/lib/auth";
import { consumeRateLimit } from "@/lib/rate-limit";
import { recordSecurityEvent } from "@/lib/security-events";

/** Revalidates the administrator and rate limits one sensitive mutation. */
export async function ensureAdminMutation() {
  const session = await getFreshSession(getRequestHeaders());
  if (!session) {
    recordSecurityEvent({ event: "admin.access_denied", status: 401 });
    throw new Error("请先登录。");
  }
  if (!isAdminMfaReady(session.user, session.session.mfaVerified)) {
    recordSecurityEvent({
      actorUserId: session.user.id,
      event: "admin.access_denied",
      status: 403,
    });
    throw new Error("需要启用验证器的管理员权限。");
  }
  await consumeRateLimit("ADMIN_LIMITER", session.user.id);
  return session;
}
