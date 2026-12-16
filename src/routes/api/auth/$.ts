import { env, waitUntil } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import {
  getAuth,
  getFreshSessionStatus,
  takeZenshiTokensForRevocation,
} from "@/lib/auth";
import { configuredTurnstileHostname } from "@/lib/auth-config";
import { guardAdminFactorManagement } from "@/lib/auth-factor-guard";
import {
  markSessionMfaVerified,
  sessionTokenFromSetCookie,
} from "@/lib/auth-session";
import {
  completeInvitationReservation,
  type InvitationReservation,
  releaseInvitationReservation,
  requireSignupInvitation,
  reserveInvitationCode,
  withSignupInvitation,
} from "@/lib/invitations";
import { consumePublicRead, consumeRateLimit } from "@/lib/rate-limit";
import { recordSecurityEvent } from "@/lib/security-events";
import { isSetupComplete } from "@/lib/setup-status";
import {
  getZenshiOAuthConfig,
  revokeZenshiTokens,
  withZenshiOAuthSignup,
  ZenshiPremiumRequiredError,
} from "@/lib/zenshi-oauth";

const TRAILING_SLASHES = /\/+$/;

function isClosedUntilSetup(pathname: string) {
  return (
    pathname.endsWith("/sign-in/email") ||
    pathname.endsWith("/sign-up/email") ||
    pathname.endsWith("/sign-in/oauth2") ||
    pathname.endsWith("/oauth2/callback/zenshi")
  );
}

function isZenshiCallback(request: Request, pathname: string) {
  return (
    request.method === "GET" && pathname.endsWith("/oauth2/callback/zenshi")
  );
}

function isOAuthRateLimited(request: Request, pathname: string) {
  return (
    (request.method === "POST" && pathname.endsWith("/sign-in/oauth2")) ||
    isZenshiCallback(request, pathname)
  );
}

function isMfaVerification(pathname: string) {
  return (
    pathname.endsWith("/two-factor/verify-totp") ||
    pathname.endsWith("/two-factor/verify-backup-code")
  );
}

async function guardAuthRequest(request: Request, pathname: string) {
  if (request.method === "GET" && pathname.endsWith("/get-session")) {
    try {
      await consumePublicRead("auth-session", request.headers);
    } catch {
      return Response.json(
        { message: "暂时无法读取会话，请稍后重试。" },
        { status: 429 }
      );
    }
  }
  if (pathname.endsWith("/oauth2/link")) {
    return Response.json(
      {
        code: "ACCOUNT_LINKING_DISABLED",
        message: "本地账号与 Zenshi 账号独立管理，不支持相互绑定。",
      },
      { status: 403 }
    );
  }
  if (
    (request.method === "POST" &&
      (isClosedUntilSetup(pathname) || pathname.includes("/two-factor/"))) ||
    isOAuthRateLimited(request, pathname)
  ) {
    try {
      const clientIp = request.headers.get("CF-Connecting-IP") ?? "local";
      await consumeRateLimit("AUTH_LIMITER", `auth:${clientIp}`);
    } catch {
      recordSecurityEvent({ event: "auth.rate_limited", status: 429 });
      return Response.json(
        { message: "操作过于频繁，请一分钟后再试。" },
        { status: 429 }
      );
    }
  }

  if (isClosedUntilSetup(pathname) && !(await isSetupComplete())) {
    return Response.json(
      { message: "网站初始化后即可注册或登录。" },
      { status: 403 }
    );
  }
  if (
    request.method === "POST" &&
    pathname.endsWith("/sign-up/email") &&
    !configuredTurnstileHostname(env.BETTER_AUTH_URL)
  ) {
    return Response.json(
      { message: "注册安全验证尚未配置，请稍后再试。" },
      { status: 503 }
    );
  }
  return null;
}

async function markVerifiedMfaSession(response: Response) {
  const result = await response.clone().json<{ token?: unknown }>();
  const tokens = new Set<string>();
  if (typeof result.token === "string" && result.token.length > 0) {
    tokens.add(result.token);
  }
  const cookieToken = sessionTokenFromSetCookie(response);
  if (cookieToken) {
    tokens.add(cookieToken);
  }
  await Promise.all(
    [...tokens].map((token) => markSessionMfaVerified(env.DB, token))
  );
}

async function reserveSignupInvitation(
  request: Request
): Promise<
  { reservation: InvitationReservation | null } | { response: Response }
> {
  const invitationCode = request.headers.get("x-invitation-code");
  try {
    if (!invitationCode?.trim()) {
      if (!(await requireSignupInvitation())) {
        return { reservation: null };
      }
      return {
        response: Response.json(
          {
            code: "INVITATION_REQUIRED",
            message: "注册需要邀请码，请向已注册用户获取。",
          },
          { status: 403 }
        ),
      };
    }
    const reservation = await reserveInvitationCode(invitationCode);
    if (reservation) {
      return { reservation };
    }
  } catch (error) {
    console.error("Unable to reserve invitation code", error);
    return {
      response: Response.json(
        { message: "邀请码服务暂时不可用，请稍后重试。" },
        { status: 503 }
      ),
    };
  }
  return {
    response: Response.json(
      {
        code: "INVITATION_INVALID",
        message: "邀请码无效、已过期或已使用。",
      },
      { status: 403 }
    ),
  };
}

async function releaseSignupInvitation(reservation: InvitationReservation) {
  try {
    await releaseInvitationReservation(reservation);
  } catch (error) {
    console.error("Unable to release invitation reservation", error);
  }
}

async function finishSignupInvitation(
  response: Response,
  reservation: InvitationReservation
) {
  if (!response.ok) {
    await releaseSignupInvitation(reservation);
    return null;
  }

  let userId: string | null = null;
  try {
    const result = await response.clone().json<{
      user?: { id?: unknown };
    }>();
    if (typeof result.user?.id === "string") {
      userId = result.user.id;
    }
  } catch (error) {
    console.error("Unable to read Better Auth signup response", error);
  }

  try {
    const completed = await completeInvitationReservation(reservation, userId);
    if (completed) {
      return null;
    }
    console.error("Invitation reservation expired before signup completed");
  } catch (error) {
    console.error("Unable to complete invitation reservation", error);
  }
  return Response.json(
    { message: "注册正在完成，请稍后登录。" },
    { status: 503 }
  );
}

async function runAuthHandler(
  request: Request,
  reservation: InvitationReservation | null
) {
  let response: Response;
  try {
    const auth = await getAuth();
    response = reservation
      ? await withSignupInvitation(reservation, () => auth.handler(request))
      : await auth.handler(request);
  } catch (error) {
    if (reservation) {
      await releaseSignupInvitation(reservation);
    }
    throw error;
  }
  if (reservation) {
    const invitationError = await finishSignupInvitation(response, reservation);
    if (invitationError) {
      return invitationError;
    }
  }
  return response;
}

function recordAuthFailure(
  request: Request,
  pathname: string,
  response: Response
) {
  if (response.ok || request.method !== "POST") {
    return;
  }
  if (pathname.endsWith("/sign-in/email")) {
    recordSecurityEvent({
      event: "auth.login_failed",
      status: response.status,
    });
  } else if (isMfaVerification(pathname)) {
    recordSecurityEvent({
      event: "auth.mfa_failed",
      status: response.status,
    });
  }
}

async function handleZenshiCallback(request: Request, url: URL) {
  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    return Response.redirect(
      new URL(`/auth?error=${encodeURIComponent(oauthError)}`, request.url),
      302
    );
  }
  try {
    return await withZenshiOAuthSignup(() => runAuthHandler(request, null));
  } catch (error) {
    if (error instanceof ZenshiPremiumRequiredError) {
      return Response.redirect(
        new URL("/auth?error=oauth_premium_required", request.url),
        302
      );
    }
    throw error;
  }
}

async function revokeZenshiSessionOnSignOut(request: Request) {
  const zenshiConfig = getZenshiOAuthConfig(env);
  if (!zenshiConfig) {
    return;
  }
  const current = await getFreshSessionStatus(request.headers, {
    verifyZenshi: "skip",
  }).catch(() => null);
  if (current?.session?.user.userPool !== "zenshi") {
    return;
  }
  const tokens = await takeZenshiTokensForRevocation(
    current.session.user.id
  ).catch(() => null);
  if (!tokens) {
    return;
  }
  try {
    waitUntil(revokeZenshiTokens(zenshiConfig, tokens));
  } catch {
    // Best-effort revocation when waitUntil is unavailable in tests.
  }
}

async function enforceZenshiSessionOnRead(
  request: Request,
  response: Response
) {
  const body = await response
    .clone()
    .json<{ user?: { userPool?: unknown } } | null>()
    .catch(() => null);
  if (body?.user?.userPool !== "zenshi") {
    return response;
  }
  const status = await getFreshSessionStatus(request.headers);
  return status.session ? response : Response.json(null, { status: 200 });
}

async function handleAuth(request: Request) {
  const url = new URL(request.url);
  const pathname = url.pathname.replace(TRAILING_SLASHES, "");
  const guarded = await guardAuthRequest(request, pathname);
  if (guarded) {
    return guarded;
  }

  const factorGuard = await guardAdminFactorManagement(request);
  if (factorGuard) {
    return factorGuard;
  }

  if (isZenshiCallback(request, pathname)) {
    return handleZenshiCallback(request, url);
  }

  if (request.method === "POST" && pathname.endsWith("/sign-out")) {
    await revokeZenshiSessionOnSignOut(request);
  }

  const isSignup =
    request.method === "POST" && pathname.endsWith("/sign-up/email");
  const invitation = isSignup ? await reserveSignupInvitation(request) : null;
  if (invitation && "response" in invitation) {
    return invitation.response;
  }
  const reservation =
    invitation && "reservation" in invitation ? invitation.reservation : null;

  const response = await runAuthHandler(request, reservation);
  recordAuthFailure(request, pathname, response);
  if (
    request.method === "GET" &&
    pathname.endsWith("/get-session") &&
    response.ok
  ) {
    return enforceZenshiSessionOnRead(request, response);
  }
  if (response.ok && request.method === "POST" && isMfaVerification(pathname)) {
    await markVerifiedMfaSession(response);
  }
  return response;
}

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) => handleAuth(request),
      POST: ({ request }) => handleAuth(request),
    },
  },
});
