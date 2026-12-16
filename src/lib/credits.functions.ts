import { createServerFn } from "@tanstack/react-start";
import { getRequest, getRequestHeaders } from "@tanstack/react-start/server";

import { isAdminMfaReady } from "@/lib/admin-policy";
import { getFreshSession, getFreshSessionStatus } from "@/lib/auth";
import {
  type CreditReason,
  DAILY_CHECK_IN_CREDITS,
  DAILY_CHECK_IN_REF_TYPE,
  getBalance,
  grantDailyCheckIn,
  hasDailyCheckIn,
  listEntries,
} from "@/lib/credits";
import { isHttpError } from "@/lib/errors";
import { consumePublicRead, consumeRateLimit } from "@/lib/rate-limit";
import {
  ZENSHI_PREMIUM_REQUIRED_CODE,
  ZENSHI_PREMIUM_REVOKED_MESSAGE,
} from "@/lib/zenshi-oauth-constants";

function creditHistoryReason(
  refType: string,
  reason: CreditReason
):
  | CreditReason
  | typeof DAILY_CHECK_IN_REF_TYPE
  | "invitation-inviter"
  | "invitation-invitee" {
  if (
    refType === DAILY_CHECK_IN_REF_TYPE ||
    refType === "invitation-inviter" ||
    refType === "invitation-invitee"
  ) {
    return refType;
  }
  return reason;
}

async function currentUserId() {
  const session = await getFreshSession(getRequestHeaders());

  return session?.user.id ?? null;
}

export const getBalanceSummary = createServerFn({ method: "GET" }).handler(
  async () => {
    await consumePublicRead("balance", getRequestHeaders());
    const session = await getFreshSession(getRequestHeaders());

    if (!session) {
      return { balance: 0, creditExempt: false, signedIn: false as const };
    }

    return {
      balance: await getBalance(session.user.id),
      creditExempt: isAdminMfaReady(session.user, session.session.mfaVerified),
      signedIn: true as const,
    };
  }
);

export const getDailyCheckInStatus = createServerFn({ method: "GET" }).handler(
  async () => {
    await consumePublicRead("daily-check-in", getRequestHeaders());
    const userId = await currentUserId();

    return {
      claimed: userId ? await hasDailyCheckIn(userId) : false,
      reward: DAILY_CHECK_IN_CREDITS,
    };
  }
);

export const claimDailyCheckIn = createServerFn({ method: "POST" }).handler(
  async () => {
    const request = getRequest();
    if (request.headers.get("origin") !== new URL(request.url).origin) {
      throw new Error("请求来源无效。");
    }

    try {
      const clientIp = request.headers.get("CF-Connecting-IP") ?? "local";
      await consumeRateLimit("REDEEM_LIMITER", `check-in:ip:${clientIp}`);
      const status = await getFreshSessionStatus(getRequestHeaders(), {
        verifyZenshi: "force",
      });
      if (!status.session) {
        return {
          applied: false,
          error:
            status.reason === ZENSHI_PREMIUM_REQUIRED_CODE
              ? ZENSHI_PREMIUM_REVOKED_MESSAGE
              : "请登录后签到。",
        };
      }
      const userId = status.session.user.id;

      await consumeRateLimit("REDEEM_LIMITER", `check-in:user:${userId}`);
      return { applied: await grantDailyCheckIn(userId), error: null };
    } catch (error) {
      if (isHttpError(error)) {
        return { applied: false, error: error.message };
      }
      console.error("Daily check-in failed", error);
      return { applied: false, error: "签到暂时不可用，请稍后重试。" };
    }
  }
);

export const listCreditHistory = createServerFn({ method: "GET" }).handler(
  async () => {
    await consumePublicRead("credit-history", getRequestHeaders());
    const userId = await currentUserId();

    if (!userId) {
      return [];
    }

    const entries = await listEntries(userId);

    return entries
      .filter(({ entry }) => entry.delta !== 0)
      .map(({ entry, generationStatus }) => ({
        createdAt: entry.createdAt.getTime(),
        delta: entry.delta,
        generationStatus,
        id: entry.id,
        note:
          entry.refType === "generation" ||
          entry.refType === "redeem" ||
          entry.refType === "manual"
            ? entry.note
            : null,
        reason: creditHistoryReason(entry.refType, entry.reason),
      }));
  }
);
