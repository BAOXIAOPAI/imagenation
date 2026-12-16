/** Whether this user may enter administrator-only APIs. */
export function isAdminMfaReady(
  user: { role: string; twoFactorEnabled?: boolean | null },
  sessionVerified = false
) {
  return (
    user.role === "admin" && user.twoFactorEnabled === true && sessionVerified
  );
}

export function canDisableTwoFactor(role: string) {
  return role !== "admin";
}
