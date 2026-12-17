import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { getFreshSessionStatus } from "@/lib/auth";
import { readBoundedJson } from "@/lib/bounded-json";
import { isHttpError } from "@/lib/errors";
import { consumeRateLimit } from "@/lib/rate-limit";
import { uploadReference } from "@/lib/reference-upload";

const upload = z.strictObject({
  data_url: z.string(),
  model: z.string().min(1).max(160),
});
export const Route = createFileRoute("/api/reference-upload")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (request.headers.get("Origin") !== new URL(request.url).origin) {
          return Response.json({ error: "请求来源无效。" }, { status: 403 });
        }
        try {
          const status = await getFreshSessionStatus(request.headers, {
            verifyZenshi: "force",
          });
          if (!status.session) {
            return Response.json({ error: "请登录后上传。" }, { status: 401 });
          }
          await consumeRateLimit(
            "MCP_LIMITER",
            `reference:${status.session.user.id}`
          );
          const body = await readBoundedJson(request, 12 * 1024 * 1024);
          if (!body.ok) {
            return Response.json(
              { error: "图片过大或内容无效。" },
              { status: body.reason === "too_large" ? 413 : 400 }
            );
          }
          const parsed = upload.safeParse(body.value);
          if (!parsed.success) {
            return Response.json({ error: "图片内容无效。" }, { status: 400 });
          }
          return Response.json(
            await uploadReference(
              status.session.user.id,
              parsed.data.data_url,
              parsed.data.model
            ),
            { headers: { "Cache-Control": "private, no-store" } }
          );
        } catch (error) {
          return Response.json(
            {
              error: isHttpError(error)
                ? error.message
                : "上传暂时失败，请稍后重试。",
            },
            { status: isHttpError(error) ? error.status : 503 }
          );
        }
      },
    },
  },
});
