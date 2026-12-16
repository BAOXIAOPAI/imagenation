const SESSION_COOKIE_SUFFIX = "better-auth.session_token";

export function markSessionMfaVerified(db: D1Database, token: string) {
  return db
    .prepare("UPDATE session SET mfa_verified=1 WHERE token=?")
    .bind(token)
    .run();
}

/** Finds Better Auth's signed session token in a response cookie. */
export function sessionTokenFromSetCookie(response: Response) {
  const cookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie") ?? ""];

  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0) {
      continue;
    }
    const name = cookie.slice(0, separator);
    if (
      name !== SESSION_COOKIE_SUFFIX &&
      !name.endsWith(`.${SESSION_COOKIE_SUFFIX}`) &&
      name !== `__Secure-${SESSION_COOKIE_SUFFIX}` &&
      name !== `__Host-${SESSION_COOKIE_SUFFIX}`
    ) {
      continue;
    }
    const [value = ""] = cookie.slice(separator + 1).split(";", 1);
    const signatureSeparator = value.lastIndexOf(".");
    if (signatureSeparator > 0) {
      try {
        return decodeURIComponent(value.slice(0, signatureSeparator));
      } catch {
        return null;
      }
    }
  }

  return null;
}
