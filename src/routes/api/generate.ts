import { waitUntil } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";

import { isAdminMfaReady } from "@/lib/admin-policy";
import { getFreshSessionStatus } from "@/lib/auth";
import { readBoundedJson } from "@/lib/bounded-json";
import { getBalance } from "@/lib/credits";
import { isHttpError } from "@/lib/errors";
import { startGeneration } from "@/lib/generation";
import { toGenerationView } from "@/lib/generation.functions";
import { consumeRateLimit } from "@/lib/rate-limit";
import { scheduler } from "@/lib/scheduler";
import { generateSchema } from "@/lib/validation";
import {
  ZENSHI_PREMIUM_REQUIRED_CODE,
  ZENSHI_PREMIUM_REVOKED_MESSAGE,
} from "@/lib/zenshi-oauth-constants";

export const Route = createFileRoute("/api/generate")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (
          request.headers.get("origin") &&
          request.headers.get("origin") !== new URL(request.url).origin
        ) {
          return Response.json({ error: "请求来源无效。" }, { status: 403 });
        }
        try {
          const clientIp = request.headers.get("CF-Connecting-IP") ?? "unknown";
          await consumeRateLimit("GENERATE_LIMITER", `generate:${clientIp}`);
        } catch (error) {
          if (isHttpError(error)) {
            return Response.json(
              { error: error.message },
              { status: error.status }
            );
          }
          console.error("Generation rate limit unavailable", error);
          return Response.json(
            { error: "暂时无法提交生图，请稍后重试。" },
            { status: 503 }
          );
        }

        const body = await readBoundedJson(request, 16 * 1024);
        if (!body.ok) {
          return Response.json(
            {
              error:
                body.reason === "too_large"
                  ? "请求内容过大。"
                  : "请求内容无效。",
            },
            { status: body.reason === "too_large" ? 413 : 400 }
          );
        }

        const sessionStatus = await getFreshSessionStatus(request.headers, {
          verifyZenshi: "force",
        });
        if (!sessionStatus.session) {
          if (sessionStatus.reason === ZENSHI_PREMIUM_REQUIRED_CODE) {
            const headers = new Headers();
            headers.append(
              "Set-Cookie",
              "better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax"
            );
            headers.append(
              "Set-Cookie",
              "__Secure-better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"
            );
            return Response.json(
              {
                code: ZENSHI_PREMIUM_REQUIRED_CODE,
                error: ZENSHI_PREMIUM_REVOKED_MESSAGE,
              },
              { headers, status: 401 }
            );
          }
          return Response.json(
            { error: "请登录后再生成图片。" },
            { status: 401 }
          );
        }
        const { session } = sessionStatus;
        const userId = session.user.id;
        try {
          await consumeRateLimit("GENERATE_LIMITER", userId);
          const parsed = generateSchema.safeParse(body.value);
          if (!parsed.success) {
            return Response.json(
              { error: "请检查提示词、模型和图片尺寸。" },
              { status: 422 }
            );
          }

          const generation = await startGeneration({
            creditExempt: isAdminMfaReady(
              session.user,
              session.session.mfaVerified
            ),
            idempotencyKey: request.headers.get("Idempotency-Key"),
            request: parsed.data,
            userId,
          });
          if (generation.status === "pending") {
            waitUntil(
              scheduler("/wake", { method: "POST" })
                .then((response) => {
                  if (!response.ok) {
                    console.error("Scheduler wake failed", response.status);
                  }
                })
                .catch(() => console.error("Scheduler wake unavailable"))
            );
          }
          return Response.json(
            {
              balance: await getBalance(userId),
              generation: toGenerationView(generation),
            },
            { status: 202 }
          );
        } catch (error) {
          if (isHttpError(error)) {
            return Response.json(
              { error: error.message },
              { status: error.status }
            );
          }
          console.error("Generation request failed", error);
          return Response.json(
            { error: "暂时无法提交生图，请稍后重试。" },
            { status: 500 }
          );
        }
      },
    },
  },
});
