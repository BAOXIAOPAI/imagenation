import startEntry from "@tanstack/react-start/server-entry";
import { emitOperationalAlerts } from "@/lib/operational-alerts";
import { sweepExpiredImages } from "@/lib/scheduled";
import { scheduler } from "@/lib/scheduler";
import { handlePublicMcp } from "@/mcp/public-server";

const mcpPath = /^\/mcp\/([A-Za-z0-9_-]{1,128})\/?$/;

export default {
  fetch: async (request, env, context) => {
    const match = mcpPath.exec(new URL(request.url).pathname);
    const response = match
      ? await handlePublicMcp(request, env, context, match[1])
      : await startEntry.fetch(request);
    // Static assets are served by Cloudflare's assets binding outside this handler.
    // SSR (including the header balance), RPC, and API responses can be personal.
    const privateResponse = new Response(response.body, response);
    privateResponse.headers.set("Cache-Control", "private, no-store");
    privateResponse.headers.set("X-Content-Type-Options", "nosniff");
    return privateResponse;
  },
  scheduled: (_controller, _env, context) => {
    context.waitUntil(
      scheduler("/wake", { method: "POST" }).then((response) => {
        if (!response.ok) {
          throw new Error(`Scheduler wake failed: ${response.status}`);
        }
      })
    );
    context.waitUntil(
      _env.DB.prepare(
        "DELETE FROM mcp_reference_upload WHERE id IN (SELECT id FROM mcp_reference_upload WHERE expires_at<=? LIMIT 500)"
      )
        .bind(Date.now())
        .run()
    );
    context.waitUntil(sweepExpiredImages());
    context.waitUntil(emitOperationalAlerts());
  },
} satisfies ExportedHandler<Cloudflare.Env>;
