import { canDisableTwoFactor } from "@/lib/admin-policy";
import { getFreshSession } from "@/lib/auth";
import { recordSecurityEvent } from "@/lib/security-events";

const MANAGEMENT_PATHS = [
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/get-totp-uri",
  "/two-factor/generate-backup-codes",
];

/** Existing factors cannot be replaced or disclosed using an unproven session. */
export async function guardAdminFactorManagement(request: Request) {
  const { pathname } = new URL(request.url);
  if (
    request.method !== "POST" ||
    !MANAGEMENT_PATHS.some((path) => pathname.endsWith(path))
  ) {
    return null;
  }

  const session = await getFreshSession(request.headers);
  if (!session) {
    return Response.json(
      { code: "UNAUTHORIZED", message: "请重新登录后再管理验证器。" },
      { status: 401 }
    );
  }
  if (session.user.role !== "admin") {
    return null;
  }

  const disabling = pathname.endsWith("/two-factor/disable");
  const forbiddenDisable = disabling && !canDisableTwoFactor(session.user.role);
  const unverified =
    session.user.twoFactorEnabled === true &&
    session.session.mfaVerified !== true;
  if (!(forbiddenDisable || unverified)) {
    return null;
  }

  recordSecurityEvent({
    actorUserId: session.user.id,
    event: "admin.access_denied",
    status: 403,
  });
  return Response.json(
    {
      code: disabling ? "ADMIN_MFA_REQUIRED" : "MFA_REQUIRED",
      message: disabling
        ? "管理员不能自助停用验证器。"
        : "请先退出并重新登录，完成二次验证后再管理验证器。",
    },
    { status: 403 }
  );
}
