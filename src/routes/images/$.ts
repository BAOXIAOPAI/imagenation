import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { getFreshSession } from "@/lib/auth";
import { RateLimitError } from "@/lib/errors";
import { findWebImage } from "@/lib/images";
import { consumePublicRead } from "@/lib/rate-limit";

export const Route = createFileRoute("/images/$")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        try {
          await consumePublicRead("image", request.headers);
        } catch (error) {
          if (error instanceof RateLimitError) {
            return new Response(error.message, { status: 429 });
          }
          throw error;
        }
        const objectKey = params._splat ?? "";
        const session = await getFreshSession(request.headers);
        if (
          !(session && objectKey.startsWith(`generations/${session.user.id}/`))
        ) {
          return new Response("图片不存在", { status: 404 });
        }
        const row = await findWebImage(env.DB, {
          objectKey,
          userId: session.user.id,
        });
        if (!row) {
          return new Response("图片已过期或不可用", { status: 404 });
        }
        const object = await env.BUCKET.get(objectKey);
        if (!object) {
          return new Response("图片不存在", { status: 404 });
        }
        const contentType = object.httpMetadata?.contentType;
        if (contentType !== "image/png" && contentType !== "image/jpeg") {
          return new Response("图片不可用", { status: 404 });
        }
        const headers = new Headers({
          "Cache-Control": "private, no-store",
          "Content-Type": contentType,
          "X-Content-Type-Options": "nosniff",
        });
        if (new URL(request.url).searchParams.has("download")) {
          const extension = contentType === "image/jpeg" ? "jpg" : "png";
          const filename = `${row.id}.${extension}`;
          headers.set(
            "Content-Disposition",
            `attachment; filename="${filename}"`
          );
        }
        return new Response(object.body, { headers });
      },
    },
  },
});
