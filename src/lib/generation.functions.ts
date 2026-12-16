import { createServerFn } from "@tanstack/react-start";
import { getRequest, getRequestHeaders } from "@tanstack/react-start/server";
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@/db";
import { generations } from "@/db/schema";
import { getFreshSession } from "@/lib/auth";
import { IMAGE_RETENTION_MS } from "@/lib/catalog";
import {
  ConflictError,
  ForbiddenError,
  InvalidRequestError,
} from "@/lib/errors";
import type { GenerationRow } from "@/lib/generation";
import { generationImageUrl } from "@/lib/images";
import { consumePublicRead, consumeRateLimit } from "@/lib/rate-limit";

export type GenerationView = {
  aspectRatio: string;
  createdAt: number;
  creditCost: number;
  errorCode: string | null;
  errorMessage: string | null;
  expiresAt: number | null;
  id: string;
  imageUrl: string | null;
  model: string;
  prompt: string;
  refunded: boolean;
  resolution: string;
  status: "queued" | "running" | "succeeded" | "failed";
};

export function toGenerationView(row: GenerationRow): GenerationView {
  const expiresAt =
    row.source === "web" && row.status === "succeeded"
      ? (row.completedAt ?? row.createdAt).getTime() + IMAGE_RETENTION_MS
      : null;
  const pendingStatus = row.mcpPhase === "queued" ? "queued" : "running";
  return {
    aspectRatio: row.aspectRatio,
    createdAt: row.createdAt.getTime(),
    creditCost: row.creditCost,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    expiresAt,
    id: row.id,
    imageUrl:
      expiresAt && expiresAt > Date.now() && !row.historyDeletedAt
        ? generationImageUrl(row.objectKey, row.source)
        : null,
    model: row.model,
    prompt: row.prompt,
    refunded: row.refundedAt !== null,
    resolution: row.resolution,
    status: row.status === "pending" ? pendingStatus : row.status,
  };
}

export const listGenerations = createServerFn({ method: "GET" }).handler(
  async () => {
    const headers = getRequestHeaders();
    await consumePublicRead("generation-history", headers);
    const session = await getFreshSession(headers);
    if (!session) {
      return null;
    }
    const rows = await getDb().query.generations.findMany({
      limit: 60,
      orderBy: desc(generations.createdAt),
      where: and(
        eq(generations.userId, session.user.id),
        eq(generations.source, "web"),
        isNull(generations.historyDeletedAt),
        or(
          eq(generations.status, "pending"),
          sql`COALESCE(${generations.completedAt}, ${generations.createdAt}) > ${Date.now() - IMAGE_RETENTION_MS}`
        )
      ),
    });
    return rows.map(toGenerationView);
  }
);

export const deleteOwnGeneration = createServerFn({ method: "POST" })
  .validator(z.string().min(1).max(128))
  .handler(async ({ data: id }) => {
    const request = getRequest();
    const { headers } = request;
    if (headers.get("origin") !== new URL(request.url).origin) {
      throw new ForbiddenError("请求来源无效。");
    }
    const session = await getFreshSession(headers);
    if (!session) {
      throw new ForbiddenError("请先登录。");
    }
    const userId = session.user.id;
    await consumeRateLimit("AUTH_LIMITER", `delete-generation:${userId}`);
    const db = getDb();
    const owned = and(
      eq(generations.id, id),
      eq(generations.userId, userId),
      eq(generations.source, "web")
    );
    const [removed] = await db
      .update(generations)
      .set({
        errorMessage: null,
        historyDeletedAt: new Date(),
        prompt: "",
        referenceKeys: [],
        shareToken: null,
      })
      .where(
        and(
          owned,
          ne(generations.status, "pending"),
          isNull(generations.historyDeletedAt)
        )
      )
      .returning({ id: generations.id });
    if (removed) {
      return;
    }
    const generation = await db.query.generations.findFirst({
      columns: { historyDeletedAt: true },
      where: owned,
    });
    if (!generation) {
      throw new InvalidRequestError("任务不存在或已清理。");
    }
    if (!generation.historyDeletedAt) {
      throw new ConflictError("请等任务结束后再删除。");
    }
  });
