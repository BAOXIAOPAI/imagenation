type SecurityEvent =
  | "auth.login_failed"
  | "auth.mfa_failed"
  | "auth.rate_limited"
  | "auth.zenshi_premium_revoked"
  | "admin.access_denied";

/** Structured Workers events: never accept request bodies, cookies or tokens. */
export function recordSecurityEvent(input: {
  actorUserId?: string;
  event: SecurityEvent;
  status: number;
}) {
  console.warn(
    JSON.stringify({
      actorUserId: input.actorUserId,
      event: input.event,
      status: input.status,
      type: "security",
    })
  );
}
