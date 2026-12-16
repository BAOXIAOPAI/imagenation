import { createFileRoute } from "@tanstack/react-router";
import { getFreshSessionStatus } from "@/lib/auth";
import { readBoundedJson } from "@/lib/bounded-json";
import { redeemCard } from "@/lib/cards";
import { isHttpError } from "@/lib/errors";
import { consumeRateLimit } from "@/lib/rate-limit";
import {
  ZENSHI_PREMIUM_REQUIRED_CODE,
  ZENSHI_PREMIUM_REVOKED_MESSAGE,
} from "@/lib/zenshi-oauth-constants";

function failure(error: string, status: number) {
  return Response.json({ error }, { status });
}

export const Route = createFileRoute("/api/redeem")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const origin = request.headers.get("origin");
        if (origin !== null && origin !== new URL(request.url).origin) {
          return failure("请求来源无效。", 403);
        }
        try {
          const ip = request.headers.get("CF-Connecting-IP") ?? "local";
          await consumeRateLimit("REDEEM_LIMITER", `redeem:ip:${ip}`);
          const { session, reason } = await getFreshSessionStatus(
            request.headers,
            { verifyZenshi: "force" }
          );
          if (!session) {
            return failure(
              reason === ZENSHI_PREMIUM_REQUIRED_CODE
                ? ZENSHI_PREMIUM_REVOKED_MESSAGE
                : "请登录后兑换卡密。",
              401
            );
          }
          const userId = session.user.id;
          await consumeRateLimit("REDEEM_LIMITER", `redeem:user:${userId}`);
          if (
            request.headers
              .get("content-type")
              ?.split(";")[0]
              .trim()
              .toLowerCase() !== "application/json"
          ) {
            return failure("请使用 JSON 提交兑换码。", 415);
          }
          const body = await readBoundedJson(request, 1024);
          if (!body.ok) {
            return body.reason === "too_large"
              ? failure("请求内容过大。", 413)
              : failure("请求内容无效。", 400);
          }
          const input = body.value;
          if (
            !input ||
            typeof input !== "object" ||
            !("code" in input) ||
            typeof input.code !== "string" ||
            !input.code.trim()
          ) {
            return failure("请输入卡密后再兑换。", 400);
          }
          return Response.json(await redeemCard(userId, input.code));
        } catch (error) {
          if (isHttpError(error)) {
            return failure(error.message, error.status);
          }
          console.error("Card redemption unavailable");
          return failure(
            "暂时无法确认兑换结果，请刷新积分明细及 MCP 权益后再试。",
            503
          );
        }
      },
    },
  },
});
