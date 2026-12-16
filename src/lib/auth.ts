import { env } from "cloudflare:workers";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { captcha, genericOAuth, twoFactor } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";

import { getDb } from "@/db";
import { authSchema } from "@/db/schema";
import { configuredTurnstileHostname } from "@/lib/auth-config";
import {
  currentSignupInvitationId,
  requireSignupInvitation,
} from "@/lib/invitations";
import { getOrCreateAuthSecret } from "@/lib/setup-metadata";
import { isSetupComplete } from "@/lib/setup-status";
import {
  currentZenshiSignupProfile,
  fetchZenshiUserInfo,
  getZenshiOAuthConfig,
  isZenshiOAuthSignup,
  setZenshiSignupProfile,
  verifyZenshiSession,
  ZenshiPremiumRequiredError,
  zenshiSyntheticEmail,
} from "@/lib/zenshi-oauth";
import { ZENSHI_PROVIDER_ID } from "@/lib/zenshi-oauth-constants";

const HEX_TOKEN_RE = /^[0-9a-f]+$/i;

function isLikelyEncryptedOAuthToken(token: string) {
  if (token.startsWith("$ba$")) {
    return true;
  }
  return token.length % 2 === 0 && HEX_TOKEN_RE.test(token);
}

/**
 * Better Auth is built on first use rather than at module load, because the D1
 * binding belongs to the Worker and the adapter needs it.
 *
 * Production sets BETTER_AUTH_URL to pin the trusted site origin.
 */
function createAuth(secret: string) {
  const hostname = configuredTurnstileHostname(env.BETTER_AUTH_URL);
  const zenshiConfig = getZenshiOAuthConfig(env);

  return betterAuth({
    account: {
      accountLinking: {
        enabled: false,
      },
      encryptOAuthTokens: true,
    },
    baseURL: env.BETTER_AUTH_URL || undefined,
    database: drizzleAdapter(getDb(), {
      provider: "sqlite",
      schema: authSchema,
    }),
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const user = await getDb().query.user.findFirst({
              columns: { banned: true },
              where: (row, { eq }) => eq(row.id, session.userId),
            });
            if (user?.banned) {
              throw new APIError("FORBIDDEN", {
                code: "USER_BANNED",
                message: "此账号已被封禁，请联系站长。",
              });
            }
            return { data: session };
          },
        },
      },
      user: {
        create: {
          before: async (user) => {
            if (isZenshiOAuthSignup()) {
              const profile = currentZenshiSignupProfile();
              return {
                data: {
                  ...user,
                  externalEmail: profile?.externalEmail ?? null,
                  externalUsername: profile?.externalUsername ?? null,
                  role: "customer",
                  signupInvitationId: null,
                  userPool: "zenshi",
                  zenshiCheckedAt: new Date(),
                },
              };
            }
            const signupInvitationId = await currentSignupInvitationId();
            if (
              !signupInvitationId &&
              (await isSetupComplete()) &&
              (await requireSignupInvitation())
            ) {
              throw new APIError("FORBIDDEN", {
                code: "INVITATION_REQUIRED",
                message: "注册需要邀请码，请向已注册用户获取。",
              });
            }
            return {
              data: {
                ...user,
                role: "customer",
                signupInvitationId,
                userPool: "local",
              },
            };
          },
        },
        update: {
          before: (user) => {
            if (!isZenshiOAuthSignup()) {
              return Promise.resolve({ data: user });
            }
            const profile = currentZenshiSignupProfile();
            return Promise.resolve({
              data: {
                ...user,
                externalEmail: profile?.externalEmail ?? null,
                externalUsername: profile?.externalUsername ?? null,
                zenshiCheckedAt: new Date(),
              },
            });
          },
        },
      },
    },
    emailAndPassword: {
      enabled: true,
    },
    onAPIError: {
      errorURL: "/auth",
    },
    plugins: [
      captcha({
        allowedHostnames: hostname ? [hostname] : [],
        endpoints: ["/sign-up/email"],
        expectedAction: "signup",
        provider: "cloudflare-turnstile",
        secretKey: env.TURNSTILE_SECRET_KEY ?? "",
      }),
      twoFactor({
        accountLockout: {
          durationSeconds: 900,
          maxFailedAttempts: 5,
        },
        issuer: "Imagenation",
        skipVerificationOnEnable: false,
      }),
      genericOAuth({
        config: zenshiConfig
          ? [
              {
                authentication: "post",
                authorizationUrl: zenshiConfig.authorizationUrl,
                clientId: zenshiConfig.clientId,
                clientSecret: zenshiConfig.clientSecret,
                getUserInfo: async (tokens) => {
                  if (!tokens.accessToken) {
                    return null;
                  }
                  const result = await fetchZenshiUserInfo(
                    zenshiConfig.userInfoUrl,
                    tokens.accessToken
                  );
                  if (result.status === "premium_required") {
                    throw new ZenshiPremiumRequiredError();
                  }
                  if (result.status !== "ok") {
                    return null;
                  }
                  const { profile } = result;
                  setZenshiSignupProfile(profile);
                  return {
                    email: await zenshiSyntheticEmail(profile.sub),
                    emailVerified: profile.emailVerified,
                    id: profile.sub,
                    image: profile.image,
                    name: profile.name,
                  };
                },
                overrideUserInfo: true,
                pkce: true,
                providerId: ZENSHI_PROVIDER_ID,
                scopes: zenshiConfig.scopes,
                tokenUrl: zenshiConfig.tokenUrl,
                userInfoUrl: zenshiConfig.userInfoUrl,
              },
            ]
          : [],
      }),
      tanstackStartCookies(),
    ],
    secret,
    session: {
      additionalFields: {
        mfaVerified: {
          defaultValue: false,
          input: false,
          type: "boolean",
        },
      },
      // Read D1 even on Better Auth's own account endpoints after revocation.
      cookieCache: { enabled: false },
    },
    user: {
      additionalFields: {
        banned: {
          defaultValue: false,
          input: false,
          type: "boolean",
        },
        externalEmail: {
          input: false,
          required: false,
          type: "string",
        },
        externalUsername: {
          input: false,
          required: false,
          type: "string",
        },
        role: {
          defaultValue: "customer",
          input: false,
          type: "string",
        },
        signupInvitationId: {
          input: false,
          required: false,
          returned: false,
          type: "string",
        },
        userPool: {
          defaultValue: "local",
          input: false,
          type: "string",
        },
        zenshiCheckedAt: {
          input: false,
          required: false,
          returned: false,
          type: "date",
        },
      },
    },
  });
}

let instance: Promise<ReturnType<typeof createAuth>> | undefined;

/**
 * The secret lives in `setup_metadata`, generated on first use, so the deploy
 * form asks for nothing and restarts keep sessions valid. Caching the promise
 * rather than the built instance shares the one D1 read between concurrent
 * first requests. See ADR-0023.
 */
export function getAuth() {
  instance ??= (
    env.BETTER_AUTH_SECRET
      ? Promise.resolve(env.BETTER_AUTH_SECRET)
      : getOrCreateAuthSecret()
  )
    .then(createAuth)
    .catch((error) => {
      instance = undefined;
      throw error;
    });

  return instance;
}

export async function verifyZenshiAccount(userId: string, force: boolean) {
  const auth = await getAuth();
  const ctx = await auth.$context;
  return verifyZenshiSession({
    db: env.DB,
    decryptToken: (token) =>
      isLikelyEncryptedOAuthToken(token)
        ? symmetricDecrypt({ data: token, key: ctx.secretConfig })
        : Promise.resolve(token),
    encryptToken: (token) =>
      symmetricEncrypt({ data: token, key: ctx.secretConfig }),
    force,
    userId,
  });
}

/**
 * Reads the session while bypassing the cookie cache. Use this wherever the
 * decision depends on `role`, because setup promotes an account that already
 * exists and a cached cookie would hold the old role. See ADR-0014.
 */
export async function getFreshSessionStatus(
  headers: Headers,
  options?: { verifyZenshi?: "auto" | "force" | "skip" }
) {
  const auth = await getAuth();
  const session = await auth.api.getSession({
    headers,
    query: { disableCookieCache: true },
  });
  if (!session || session.user.banned) {
    return { reason: null, session: null };
  }
  if (options?.verifyZenshi !== "skip" && session.user.userPool === "zenshi") {
    const verification = await verifyZenshiAccount(
      session.user.id,
      options?.verifyZenshi === "force"
    );
    if (!verification.ok) {
      return { reason: verification.reason, session: null };
    }
  }
  return { reason: null, session };
}

export async function getFreshSession(headers: Headers) {
  const { session } = await getFreshSessionStatus(headers);
  return session;
}

export async function takeZenshiTokensForRevocation(userId: string) {
  const row = await env.DB.prepare(
    `SELECT access_token, refresh_token
     FROM account
     WHERE user_id = ? AND provider_id = ?`
  )
    .bind(userId, ZENSHI_PROVIDER_ID)
    .first<{ access_token: string | null; refresh_token: string | null }>();
  if (!(row && (row.access_token || row.refresh_token))) {
    return null;
  }
  const auth = await getAuth();
  const ctx = await auth.$context;
  const decryptStored = (token: string | null) => {
    if (!token) {
      return Promise.resolve(null);
    }
    const pending = isLikelyEncryptedOAuthToken(token)
      ? symmetricDecrypt({ data: token, key: ctx.secretConfig })
      : Promise.resolve(token);
    return pending.catch(() => null);
  };
  const [accessToken, refreshToken] = await Promise.all([
    decryptStored(row.access_token),
    decryptStored(row.refresh_token),
  ]);
  await env.DB.prepare(
    `UPDATE account
     SET access_token = NULL,
         refresh_token = NULL,
         access_token_expires_at = NULL,
         refresh_token_expires_at = NULL,
         updated_at = ?
     WHERE user_id = ? AND provider_id = ?`
  )
    .bind(Date.now(), userId, ZENSHI_PROVIDER_ID)
    .run();
  return { accessToken, refreshToken };
}
