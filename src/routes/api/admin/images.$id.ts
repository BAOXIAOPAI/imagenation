import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { isAdminMfaReady } from "@/lib/admin-policy";
import { getFreshSession } from "@/lib/auth";
import { RateLimitError } from "@/lib/errors";
import { findWebImage } from "@/lib/images";
import { consumeRateLimit } from "@/lib/rate-limit";

export const Route = createFileRoute("/api/admin/images/$id")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const session = await getFreshSession(request.headers);
        if (!session) {
          return new Response("请先登录", { status: 401 });
        }
        if (!isAdminMfaReady(session.user, session.session.mfaVerified)) {
          return new Response("需要管理员权限", { status: 403 });
        }
        try {
          await consumeRateLimit("ADMIN_LIMITER", session.user.id);
        } catch (error) {
          if (error instanceof RateLimitError) {
            return new Response(error.message, { status: 429 });
          }
          throw error;
        }
        const row = await findWebImage(env.DB, { adminTaskId: params.id });
        if (!row) {
          return new Response("图片已过期或不可用", { status: 404 });
        }
        const object = await env.BUCKET.get(row.objectKey);
        const contentType = object?.httpMetadata?.contentType;
        if (
          !object ||
          (contentType !== "image/png" && contentType !== "image/jpeg")
        ) {
          return new Response("图片不存在或不可用", { status: 404 });
        }
        const download = new URL(request.url).searchParams.has("download");
        // Fail closed when the privileged access cannot be audited.
        await env.DB.prepare(`INSERT INTO admin_audit_log
          (id,actor_user_id,target_type,target_id,action,created_at)
          VALUES(?,?,'generation',?,?,?)`)
          .bind(
            crypto.randomUUID(),
            session.user.id,
            params.id,
            download ? "image.downloaded" : "image.viewed",
            Date.now()
          )
          .run();
        const headers = new Headers({
          "Cache-Control": "private, no-store",
          "Content-Type": contentType,
          "X-Content-Type-Options": "nosniff",
        });
        if (download) {
          const filename = params.id
            .replace(/[^a-zA-Z0-9_-]/g, "_")
            .slice(0, 128);
          headers.set(
            "Content-Disposition",
            `attachment; filename="${filename}.${contentType === "image/jpeg" ? "jpg" : "png"}"`
          );
        }
        return new Response(object.body, { headers });
      },
    },
  },
});
