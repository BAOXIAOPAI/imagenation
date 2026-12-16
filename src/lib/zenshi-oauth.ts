import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";

import { hashToken } from "@/lib/ids";
import { recordSecurityEvent } from "@/lib/security-events";
import {
  ZENSHI_PREMIUM_REQUIRED_CODE,
  ZENSHI_PREMIUM_REVOKED_MESSAGE,
  ZENSHI_PROVIDER_ID,
} from "@/lib/zenshi-oauth-constants";

export const DEFAULT_ZENSHI_ISSUER = "https://zenshi.cc.cd";
export const ZENSHI_RECHECK_TTL_MS = 5 * 60 * 1000;
export const ZENSHI_TOKEN_REFRESH_BUFFER_MS = 2 * 60 * 1000;
export const ZENSHI_REFRESH_LOCK_MS = 15 * 1000;
export const ZENSHI_ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
export const ZENSHI_REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type ZenshiSignupContext = {
  profile: ZenshiProfile | null;
};

const TRAILING_SLASHES = /\/+$/;

const zenshiSignupContext = new AsyncLocalStorage<ZenshiSignupContext>();

export type ZenshiOAuthConfig = {
  authorizationUrl: string;
  clientId: string;
  clientSecret?: string;
  issuer: string;
  revocationUrl: string;
  scopes: string[];
  tokenUrl: string;
  userInfoUrl: string;
};

export type ZenshiProfile = {
  emailVerified: boolean;
  externalEmail: string | null;
  externalUsername: string | null;
  image: string | undefined;
  name: string;
  sub: string;
};

export type ZenshiUserInfoResult =
  | { profile: ZenshiProfile; status: "ok" }
  | { status: "premium_required" }
  | { status: "unauthorized" }
  | { httpStatus: number; status: "error" };

export type VerifyZenshiSessionResult =
  | { ok: true }
  | { ok: false; reason: "oauth_premium_required" | "session_revoked" };

export class ZenshiPremiumRequiredError extends Error {
  readonly code = ZENSHI_PREMIUM_REQUIRED_CODE;

  constructor(message = ZENSHI_PREMIUM_REVOKED_MESSAGE) {
    super(message);
    this.name = "ZenshiPremiumRequiredError";
  }
}

export function withZenshiOAuthSignup<T>(operation: () => Promise<T>) {
  return zenshiSignupContext.run({ profile: null }, operation);
}

export function isZenshiOAuthSignup() {
  return zenshiSignupContext.getStore() !== undefined;
}

export function setZenshiSignupProfile(profile: ZenshiProfile) {
  const store = zenshiSignupContext.getStore();
  if (store) {
    store.profile = profile;
  }
}

export function currentZenshiSignupProfile() {
  return zenshiSignupContext.getStore()?.profile ?? null;
}

function normalizeIssuer(value?: string) {
  const candidate = (value?.trim() || DEFAULT_ZENSHI_ISSUER).replace(
    TRAILING_SLASHES,
    ""
  );
  try {
    const parsed = new URL(candidate);
    const isLocalHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
    if (
      (parsed.protocol !== "https:" && !isLocalHttp) ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getZenshiOAuthConfig(runtimeEnv: {
  ZENSHI_OAUTH_CLIENT_ID?: string;
  ZENSHI_OAUTH_CLIENT_SECRET?: string;
  ZENSHI_OAUTH_ISSUER?: string;
}): ZenshiOAuthConfig | null {
  const clientId = runtimeEnv.ZENSHI_OAUTH_CLIENT_ID?.trim();
  if (!clientId) {
    return null;
  }
  const clientSecret =
    runtimeEnv.ZENSHI_OAUTH_CLIENT_SECRET?.trim() || undefined;
  const issuer = normalizeIssuer(runtimeEnv.ZENSHI_OAUTH_ISSUER);
  if (!issuer) {
    return null;
  }
  return {
    authorizationUrl: `${issuer}/oauth/authorize`,
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    issuer,
    revocationUrl: `${issuer}/api/oauth/revoke`,
    scopes: ["profile", "email"],
    tokenUrl: `${issuer}/api/oauth/token`,
    userInfoUrl: `${issuer}/api/oauth/userinfo`,
  };
}

export async function zenshiSyntheticEmail(sub: string) {
  const digest = await hashToken(`zenshi:${sub}`);
  return `zenshi-${digest.slice(0, 32)}@users.zenshi.invalid`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function readZenshiErrorCode(payload: unknown): string | null {
  if (!isRecord(payload)) {
    return null;
  }
  if (typeof payload.error === "string") {
    return payload.error;
  }
  if (isRecord(payload.error) && typeof payload.error.code === "string") {
    return payload.error.code;
  }
  if (typeof payload.code === "string") {
    return payload.code;
  }
  return null;
}

export function isZenshiPremiumRequiredResponse(
  response: Response,
  payload: unknown
) {
  return (
    response.status === 403 &&
    readZenshiErrorCode(payload) === ZENSHI_PREMIUM_REQUIRED_CODE
  );
}

export async function fetchZenshiUserInfo(
  userInfoUrl: string,
  accessToken: string
): Promise<ZenshiUserInfoResult> {
  const response = await fetch(userInfoUrl, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    method: "GET",
  });
  const payload = await readJsonSafe(response);
  if (isZenshiPremiumRequiredResponse(response, payload)) {
    return { status: "premium_required" };
  }
  if (response.status === 401) {
    return { status: "unauthorized" };
  }
  if (!(response.ok && isRecord(payload))) {
    return { httpStatus: response.status, status: "error" };
  }
  const sub = nonEmptyString(payload.sub) ?? nonEmptyString(payload.id);
  if (!sub) {
    return { httpStatus: response.status, status: "error" };
  }
  const externalUsername =
    nonEmptyString(payload.preferred_username) ??
    nonEmptyString(payload.username);
  const name =
    nonEmptyString(payload.name) ??
    nonEmptyString(payload.display_name) ??
    externalUsername ??
    "Zenshi 用户";
  const rawEmail = nonEmptyString(payload.email);
  const externalEmail = rawEmail ? rawEmail.toLowerCase() : null;
  const image =
    nonEmptyString(payload.picture) ??
    nonEmptyString(payload.avatar_url) ??
    nonEmptyString(payload.avatar) ??
    undefined;

  return {
    profile: {
      emailVerified: Boolean(payload.email_verified),
      externalEmail,
      externalUsername,
      image,
      name,
      sub,
    },
    status: "ok",
  };
}

export async function clearZenshiLoginState(
  db: D1Database,
  userId: string,
  options: { emitSecurityEvent?: boolean } = {}
) {
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM session WHERE user_id = ?").bind(userId),
    db
      .prepare(
        `UPDATE account
         SET access_token = NULL,
             refresh_token = NULL,
             access_token_expires_at = NULL,
             refresh_token_expires_at = NULL,
             updated_at = ?
         WHERE user_id = ? AND provider_id = ?`
      )
      .bind(now, userId, ZENSHI_PROVIDER_ID),
  ]);
  if (options.emitSecurityEvent !== false) {
    recordSecurityEvent({
      actorUserId: userId,
      event: "auth.zenshi_premium_revoked",
      status: 403,
    });
  }
}

export async function revokeZenshiTokens(
  config: ZenshiOAuthConfig,
  tokens: { accessToken?: string | null; refreshToken?: string | null }
) {
  const requests: Promise<void>[] = [];
  const submit = (token: string, hint: "access_token" | "refresh_token") => {
    const body = new URLSearchParams({
      client_id: config.clientId,
      token,
      token_type_hint: hint,
    });
    if (config.clientSecret) {
      body.set("client_secret", config.clientSecret);
    }
    return fetch(config.revocationUrl, {
      body: body.toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      method: "POST",
    })
      .then(() => undefined)
      .catch((error) => {
        console.warn("Unable to revoke Zenshi token", error);
      });
  };
  if (tokens.refreshToken) {
    requests.push(submit(tokens.refreshToken, "refresh_token"));
  }
  if (tokens.accessToken) {
    requests.push(submit(tokens.accessToken, "access_token"));
  }
  await Promise.all(requests);
}

type ZenshiAccountRow = {
  access_token: string | null;
  access_token_expires_at: number | null;
  id: string;
  refresh_token: string | null;
  refresh_token_expires_at: number | null;
};

type ZenshiUserRow = {
  banned: number;
  user_pool: string;
  zenshi_checked_at: number | null;
};

async function syncZenshiProfile(
  db: D1Database,
  userId: string,
  profile: ZenshiProfile,
  checkedAt: number
) {
  await db
    .prepare(
      `UPDATE user
       SET name = ?,
           image = ?,
           external_email = ?,
           external_username = ?,
           email_verified = ?,
           zenshi_checked_at = ?,
           updated_at = ?
       WHERE id = ? AND user_pool = 'zenshi'`
    )
    .bind(
      profile.name,
      profile.image ?? null,
      profile.externalEmail,
      profile.externalUsername,
      profile.emailVerified ? 1 : 0,
      checkedAt,
      checkedAt,
      userId
    )
    .run();
}

function positiveSeconds(value: unknown, fallbackMs: number) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value * 1000
    : fallbackMs;
}

async function refreshZenshiToken(params: {
  account: ZenshiAccountRow;
  config: ZenshiOAuthConfig;
  db: D1Database;
  decryptToken: (token: string) => Promise<string>;
  encryptToken: (token: string) => Promise<string>;
  now: number;
  userId: string;
}): Promise<
  | { accessToken: string; status: "ok" }
  | { status: "premium_required" }
  | { status: "revoked" }
  | { status: "transient_error" }
> {
  if (!params.account.refresh_token) {
    return { status: "revoked" };
  }
  const rawRefreshToken = await params.decryptToken(
    params.account.refresh_token
  );
  const body = new URLSearchParams({
    client_id: params.config.clientId,
    grant_type: "refresh_token",
    refresh_token: rawRefreshToken,
  });
  if (params.config.clientSecret) {
    body.set("client_secret", params.config.clientSecret);
  }
  const response = await fetch(params.config.tokenUrl, {
    body: body.toString(),
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    method: "POST",
  });
  const payload = await readJsonSafe(response);
  if (isZenshiPremiumRequiredResponse(response, payload)) {
    return { status: "premium_required" };
  }
  const errorCode = readZenshiErrorCode(payload);
  if (
    (response.status === 400 || response.status === 401) &&
    (errorCode === "invalid_grant" ||
      errorCode === "oauth_refresh_invalid" ||
      errorCode === "oauth_token_invalid")
  ) {
    return { status: "revoked" };
  }
  if (!(response.ok && isRecord(payload))) {
    return { status: "transient_error" };
  }
  const nextAccessToken = nonEmptyString(payload.access_token);
  if (!nextAccessToken) {
    return { status: "transient_error" };
  }
  const nextRefreshToken =
    nonEmptyString(payload.refresh_token) ?? rawRefreshToken;
  const accessTokenExpiresAt =
    params.now +
    positiveSeconds(payload.expires_in, ZENSHI_ACCESS_TOKEN_TTL_MS);
  const refreshTokenExpiresAt = payload.refresh_token_expires_in
    ? params.now +
      positiveSeconds(
        payload.refresh_token_expires_in,
        ZENSHI_REFRESH_TOKEN_TTL_MS
      )
    : ZENSHI_REFRESH_TOKEN_TTL_MS + params.now;

  const [encryptedAccessToken, encryptedRefreshToken] = await Promise.all([
    params.encryptToken(nextAccessToken),
    params.encryptToken(nextRefreshToken),
  ]);
  await params.db
    .prepare(
      `UPDATE account
       SET access_token = ?,
           refresh_token = ?,
           access_token_expires_at = ?,
           refresh_token_expires_at = ?,
           updated_at = ?
       WHERE id = ?`
    )
    .bind(
      encryptedAccessToken,
      encryptedRefreshToken,
      accessTokenExpiresAt,
      refreshTokenExpiresAt,
      params.now,
      params.account.id
    )
    .run();

  return { accessToken: nextAccessToken, status: "ok" };
}

async function tryVerifyWithAccessToken(params: {
  accessToken: string;
  config: ZenshiOAuthConfig;
  db: D1Database;
  now: number;
  restoreClaim: () => Promise<void>;
  userId: string;
}): Promise<
  | { outcome: "done"; result: VerifyZenshiSessionResult }
  | { outcome: "needs_refresh" }
> {
  const infoResult = await fetchZenshiUserInfo(
    params.config.userInfoUrl,
    params.accessToken
  );
  if (infoResult.status === "ok") {
    await syncZenshiProfile(
      params.db,
      params.userId,
      infoResult.profile,
      params.now
    );
    return { outcome: "done", result: { ok: true } };
  }
  if (infoResult.status === "premium_required") {
    await clearZenshiLoginState(params.db, params.userId);
    return {
      outcome: "done",
      result: { ok: false, reason: "oauth_premium_required" },
    };
  }
  if (infoResult.status === "error") {
    await params.restoreClaim();
    return { outcome: "done", result: { ok: true } };
  }
  return { outcome: "needs_refresh" };
}

async function completeZenshiRefresh(params: {
  account: ZenshiAccountRow;
  config: ZenshiOAuthConfig;
  db: D1Database;
  decryptToken: (token: string) => Promise<string>;
  encryptToken: (token: string) => Promise<string>;
  force?: boolean;
  now: number;
  restoreClaim: () => Promise<void>;
  userId: string;
}): Promise<VerifyZenshiSessionResult> {
  const refreshed = await refreshZenshiToken(params);
  if (refreshed.status === "premium_required") {
    await clearZenshiLoginState(params.db, params.userId);
    return { ok: false, reason: "oauth_premium_required" };
  }
  if (refreshed.status === "revoked") {
    await clearZenshiLoginState(params.db, params.userId, {
      emitSecurityEvent: false,
    });
    return { ok: false, reason: "session_revoked" };
  }
  if (refreshed.status === "transient_error") {
    await params.restoreClaim();
    return { ok: true };
  }

  const afterRefreshInfo = await fetchZenshiUserInfo(
    params.config.userInfoUrl,
    refreshed.accessToken
  );
  if (afterRefreshInfo.status === "premium_required") {
    await clearZenshiLoginState(params.db, params.userId);
    return { ok: false, reason: "oauth_premium_required" };
  }
  if (afterRefreshInfo.status === "ok") {
    await syncZenshiProfile(
      params.db,
      params.userId,
      afterRefreshInfo.profile,
      params.now
    );
  } else if (params.force) {
    await params.db
      .prepare("UPDATE user SET zenshi_checked_at = ? WHERE id = ?")
      .bind(params.now, params.userId)
      .run();
  }
  return { ok: true };
}

async function claimZenshiVerification(params: {
  db: D1Database;
  force?: boolean;
  needsRefresh: boolean;
  now: number;
  previousCheckedAt: number | null;
  userId: string;
}) {
  if (params.force) {
    return { claimed: true, restoreClaim: async () => undefined };
  }
  const claimCutoff = params.needsRefresh
    ? params.now - ZENSHI_REFRESH_LOCK_MS
    : params.now - ZENSHI_RECHECK_TTL_MS;
  const claim = await params.db
    .prepare(
      `UPDATE user
       SET zenshi_checked_at = ?1
       WHERE id = ?2 AND (zenshi_checked_at IS NULL OR zenshi_checked_at <= ?3)
       RETURNING id`
    )
    .bind(params.now, params.userId, claimCutoff)
    .first<{ id: string }>();
  if (!claim) {
    return null;
  }
  return {
    claimed: true,
    restoreClaim: async () => {
      await params.db
        .prepare("UPDATE user SET zenshi_checked_at = ? WHERE id = ?")
        .bind(params.previousCheckedAt, params.userId)
        .run();
    },
  };
}

export async function verifyZenshiSession(params: {
  db: D1Database;
  decryptToken: (token: string) => Promise<string>;
  encryptToken: (token: string) => Promise<string>;
  force?: boolean;
  now?: number;
  userId: string;
}): Promise<VerifyZenshiSessionResult> {
  const now = params.now ?? Date.now();
  const [user, account] = await Promise.all([
    params.db
      .prepare(
        "SELECT banned, user_pool, zenshi_checked_at FROM user WHERE id = ?"
      )
      .bind(params.userId)
      .first<ZenshiUserRow>(),
    params.db
      .prepare(
        `SELECT id, access_token, refresh_token, access_token_expires_at, refresh_token_expires_at
         FROM account
         WHERE user_id = ? AND provider_id = ?`
      )
      .bind(params.userId, ZENSHI_PROVIDER_ID)
      .first<ZenshiAccountRow>(),
  ]);

  const config = getZenshiOAuthConfig(env);
  if (user?.user_pool !== "zenshi" || !config) {
    return { ok: true };
  }
  if (!(account && (account.access_token || account.refresh_token))) {
    await clearZenshiLoginState(params.db, params.userId, {
      emitSecurityEvent: false,
    });
    return { ok: false, reason: "session_revoked" };
  }

  const needsRefresh =
    !account.access_token ||
    (account.access_token_expires_at !== null &&
      account.access_token_expires_at <= now + ZENSHI_TOKEN_REFRESH_BUFFER_MS);
  const previousCheckedAt = user.zenshi_checked_at;
  if (
    !(params.force || needsRefresh) &&
    previousCheckedAt !== null &&
    now - previousCheckedAt < ZENSHI_RECHECK_TTL_MS
  ) {
    return { ok: true };
  }

  const claim = await claimZenshiVerification({
    db: params.db,
    force: params.force,
    needsRefresh,
    now,
    previousCheckedAt,
    userId: params.userId,
  });
  if (!claim) {
    return { ok: true };
  }

  try {
    if (account.access_token && !needsRefresh) {
      const accessToken = await params.decryptToken(account.access_token);
      const tokenCheck = await tryVerifyWithAccessToken({
        accessToken,
        config,
        db: params.db,
        now,
        restoreClaim: claim.restoreClaim,
        userId: params.userId,
      });
      if (tokenCheck.outcome === "done") {
        return tokenCheck.result;
      }
    }

    return await completeZenshiRefresh({
      account,
      config,
      db: params.db,
      decryptToken: params.decryptToken,
      encryptToken: params.encryptToken,
      force: params.force,
      now,
      restoreClaim: claim.restoreClaim,
      userId: params.userId,
    });
  } catch (error) {
    console.warn("Zenshi session verification failed transiently", error);
    await claim.restoreClaim();
    return { ok: true };
  }
}
