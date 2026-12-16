import { createFileRoute } from "@tanstack/react-router";
import { isAdminMfaReady } from "@/lib/admin-policy";
import { getFreshSession } from "@/lib/auth";
import { exportBatch } from "@/lib/cards";
import { consumeRateLimit } from "@/lib/rate-limit";

const BATCH_ID_PATTERN = /^[a-f0-9-]{36}$/;

export const Route = createFileRoute("/api/admin/batches/$id")({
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
        } catch {
          return new Response("操作过于频繁，请稍后重试。", { status: 429 });
        }
        if (!BATCH_ID_PATTERN.test(params.id)) {
          return new Response("未找到批次", { status: 404 });
        }

        const csv = await exportBatch(params.id);
        if (!csv) {
          return new Response("未找到批次", { status: 404 });
        }
        return new Response(csv, {
          headers: {
            "Cache-Control": "private, no-store",
            "Content-Disposition": `attachment; filename="imagenation-${params.id}.csv"`,
            "Content-Type": "text/csv; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
          },
        });
      },
    },
  },
});
