import { createFileRoute } from "@tanstack/react-router";
import { and, eq, isNull } from "drizzle-orm";

import { getDb } from "@/db";
import { generations } from "@/db/schema";
import { getFreshSession } from "@/lib/auth";
import { getBalance } from "@/lib/credits";
import { RateLimitError } from "@/lib/errors";
import { toGenerationView } from "@/lib/generation.functions";
import { consumePublicRead } from "@/lib/rate-limit";

/**
 * Lets a reloaded tab rejoin a generation it started.
 *
 * The work runs under `waitUntil` and finishes whether or not anybody is
 * listening, so this only has to report where it got to. See ADR-0017.
 */
export const Route = createFileRoute("/api/generations/$id")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        try {
          await consumePublicRead("generation-status", request.headers);
        } catch (error) {
          if (error instanceof RateLimitError) {
            return Response.json({ error: error.message }, { status: 429 });
          }
          throw error;
        }
        const session = await getFreshSession(request.headers);

        if (!session) {
          return Response.json({ error: "请先登录。" }, { status: 401 });
        }

        const row = await getDb().query.generations.findFirst({
          where: and(
            eq(generations.id, params.id),
            eq(generations.userId, session.user.id),
            eq(generations.source, "web"),
            isNull(generations.historyDeletedAt)
          ),
        });

        if (!row) {
          return Response.json({ error: "任务不存在。" }, { status: 404 });
        }

        return Response.json({
          balance: await getBalance(session.user.id),
          generation: toGenerationView(row),
        });
      },
    },
  },
});
