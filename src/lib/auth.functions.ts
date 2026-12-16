import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";

import { isAdminMfaReady } from "@/lib/admin-policy";
import { requireSignupInvitation } from "@/lib/invitations";
import { consumePublicRead, consumeRateLimit } from "@/lib/rate-limit";
import { recordSecurityEvent } from "@/lib/security-events";
import { getZenshiOAuthConfig } from "@/lib/zenshi-oauth";

import { getFreshSession } from "./auth";

export const getSignupConfig = createServerFn({ method: "GET" }).handler(
  async () => {
    await consumePublicRead("signup-config", getRequestHeaders());
    return {
      requireInvitation: await requireSignupInvitation(),
      turnstileSiteKey: env.TURNSTILE_SITE_KEY ?? "",
      zenshiOAuthEnabled: Boolean(getZenshiOAuthConfig(env)),
    };
  }
);

export const getSession = createServerFn({ method: "GET" }).handler(
  async () => {
    const headers = getRequestHeaders();
    await consumePublicRead("account", headers);
    const session = await getFreshSession(headers);
    if (!session) {
      return null;
    }
    const {
      email,
      externalEmail,
      externalUsername,
      name,
      role,
      twoFactorEnabled,
      userPool,
    } = session.user;
    return {
      user: {
        email,
        externalEmail,
        externalUsername,
        name,
        role,
        twoFactorEnabled,
        userPool,
      },
    };
  }
);

export const ensureSession = createServerFn({ method: "GET" }).handler(
  async () => {
    const session = await getSession();

    if (!session) {
      throw new Error("请先登录。");
    }

    return session;
  }
);

export const ensureAdmin = createServerFn({ method: "GET" }).handler(
  async () => {
    // The role decides this, so the cookie cache is bypassed. See ADR-0014.
    const session = await getFreshSession(getRequestHeaders());

    if (!session) {
      throw new Error("请先登录。");
    }

    if (session.user.role !== "admin") {
      recordSecurityEvent({
        actorUserId: session.user.id,
        event: "admin.access_denied",
        status: 403,
      });
      throw new Error("需要管理员权限。");
    }

    if (!isAdminMfaReady(session.user, session.session.mfaVerified)) {
      recordSecurityEvent({
        actorUserId: session.user.id,
        event: "admin.access_denied",
        status: 403,
      });
      throw new Error("请先在账号安全设置中启用验证器，再访问管理后台。");
    }

    await consumeRateLimit("ADMIN_LIMITER", session.user.id);

    return session;
  }
);
