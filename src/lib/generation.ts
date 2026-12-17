import { env } from "cloudflare:workers";
import { and, eq, inArray } from "drizzle-orm";

import { getDb, runBatch } from "@/db";
import { generationRequests, generations } from "@/db/schema";
import { ensureAccountStatement, ledgerStatements } from "@/lib/credits";
import {
  ConflictError,
  ForbiddenError,
  InsufficientCreditsError,
  InvalidRequestError,
  RateLimitError,
} from "@/lib/errors";
import { createId } from "@/lib/ids";
import { getMcpQuotaSummary } from "@/lib/mcp-access";
import {
  generationOptions,
  imagesOf,
  matchesModel,
} from "@/lib/reference-upload";
import { availableModels } from "@/lib/scheduler";
import { shopSettings } from "@/lib/shop";
import { type GenerateInput, generateSchema } from "@/lib/validation";

const IDEMPOTENCY_KEY_PATTERN = /^[\w-]{8,100}$/;
export const MCP_BATCH_LIMIT = 5;

export type GenerationRow = typeof generations.$inferSelect;

function parameters(request: GenerateInput) {
  const params = [request.model, request.size ?? "auto", request.prompt];
  if (
    request.mode === "edit" ||
    request.seed !== undefined ||
    request.variant ||
    imagesOf(request).length
  ) {
    params.push(
      request.mode ?? "t2i",
      request.variant ?? "",
      String(request.seed ?? ""),
      ...imagesOf(request)
    );
  }
  return params;
}

async function fingerprint(parametersToHash: string[] | string[][]) {
  const input = new TextEncoder().encode(JSON.stringify(parametersToHash));
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", input)),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("");
}

function sizeFields(input: GenerateInput) {
  const size = input.size ?? "auto";
  return { aspectRatio: aspectRatio(size), resolution: size };
}
function aspectRatio(size: string) {
  const [width, height] = size.split("x").map(Number);
  if (!(width && height)) {
    return "1:1";
  }
  let a = width;
  let b = height;
  while (b) {
    [a, b] = [b, a % b];
  }
  return `${width / a}:${height / a}`;
}

function webSubmissionError(error: unknown): unknown {
  const message =
    error instanceof Error ? `${error.message} ${error.cause}` : String(error);
  if (message.includes("user_daily_generation_limit")) {
    return new RateLimitError("今日生图次数已达上限，请明天再试。", {
      cause: error,
    });
  }
  if (message.includes("user_banned")) {
    return new ConflictError("此账号已被封禁，请联系站长。", { cause: error });
  }
  if (message.includes("credit_account_balance_not_negative")) {
    return new InsufficientCreditsError("积分不足，请前往「获取积分」。", {
      cause: error,
    });
  }
  if (
    message.includes("generation_one_pending_per_user") ||
    message.includes("generation.user_id")
  ) {
    return new ConflictError("已有一个生图任务，请等待完成。", {
      cause: error,
    });
  }
  return error;
}

export async function startGeneration({
  creditExempt = false,
  idempotencyKey,
  request,
  userId,
}: {
  creditExempt?: boolean;
  idempotencyKey: string | null;
  request: GenerateInput;
  userId: string;
}) {
  if (!(idempotencyKey && IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey))) {
    throw new InvalidRequestError("请求编号无效，请重新提交。");
  }
  const db = getDb();
  const key = `${userId}:${idempotencyKey}`;
  const hash = await fingerprint(parameters(request));
  const lookup = async () => {
    const previous = await db.query.generationRequests.findFirst({
      where: and(
        eq(generationRequests.id, key),
        eq(generationRequests.userId, userId)
      ),
    });
    if (!previous) {
      return;
    }
    if (previous.fingerprint !== hash) {
      throw new ConflictError("这个请求编号已经用于其他参数。");
    }
    const generation = await db.query.generations.findFirst({
      where: and(
        eq(generations.id, previous.generationId),
        eq(generations.source, "web"),
        eq(generations.userId, userId)
      ),
    });
    if (generation?.historyDeletedAt) {
      throw new ConflictError("这次生成记录已删除，请重新提交。");
    }
    return generation;
  };

  const previous = await lookup();
  if (previous) {
    return previous;
  }
  const settings = await shopSettings();
  if (!settings.generation_enabled) {
    throw new ConflictError("生图暂时关闭，请稍后再试。");
  }
  const model = (await availableModels()).find((item) =>
    matchesModel(item, request)
  );
  if (!model) {
    throw new InvalidRequestError("该模型或尺寸暂不可用，请刷新后重试。");
  }

  const generationId = createId();
  const creditCost = creditExempt ? 0 : model.cost;
  // Reserving removes credits from the spendable balance. The pending row
  // identifies the reservation until success or the atomic failure refund.
  const reservation = creditCost
    ? [
        ensureAccountStatement(userId),
        ...ledgerStatements({
          delta: -creditCost,
          note: "生图预留积分",
          reason: "spend",
          refId: generationId,
          refType: "generation",
          userId,
        }),
      ]
    : [];
  try {
    await runBatch([
      db.insert(generations).values({
        ...(await generationOptions(userId, request)),
        ...sizeFields(request),
        creditCost,
        id: generationId,
        mcpDue: Date.now(),
        mcpPhase: "queued",
        model: model.id,
        prompt: request.prompt,
        status: "pending",
        userId,
      }),
      db
        .insert(generationRequests)
        .values({ fingerprint: hash, generationId, id: key, userId }),
      ...reservation,
    ]);
  } catch (error) {
    const raced = await lookup();
    if (raced) {
      return raced;
    }
    throw webSubmissionError(error);
  }
  const row = await db.query.generations.findFirst({
    where: eq(generations.id, generationId),
  });
  if (!row) {
    throw new Error("生图任务暂时无法读取，请重试。");
  }
  return row;
}

const denied = () => new ForbiddenError("当前账号或密钥无权使用 MCP 生图。");

function mcpSubmissionError(error: unknown): Error {
  const message =
    error instanceof Error ? `${error.message} ${error.cause}` : String(error);
  if (
    message.includes("mcp_access_denied") ||
    message.includes("user_banned")
  ) {
    return denied();
  }
  if (message.includes("user_daily_generation_limit")) {
    return new RateLimitError("今日生图次数已达上限，请明天再试。");
  }
  if (message.includes("mcp_daily_limit")) {
    return new RateLimitError("今日 MCP 生图额度不足。");
  }
  if (message.includes("credit_account_balance_not_negative")) {
    return new InsufficientCreditsError("积分不足，请前往「获取积分」。");
  }
  if (message.includes("generation_one_pending_per_user")) {
    return new ConflictError("已有一个生图任务，请等待完成。");
  }
  if (message.includes("generation_disabled")) {
    return new ConflictError("生图暂时关闭，请稍后再试。");
  }
  if (message.includes("mcp_model_unavailable")) {
    return new InvalidRequestError("模型定价或可用状态已变更，请重新提交。");
  }
  return error instanceof Error ? error : new Error("生图任务暂时无法提交。");
}

/** One account-bound request, one D1 transaction. The caller wakes the scheduler after commit. */
export async function startMcpGenerations({
  userId,
  keyId,
  idempotencyKey,
  requests,
}: {
  userId: string;
  keyId: string;
  idempotencyKey: string;
  requests: GenerateInput[];
}): Promise<GenerationRow[]> {
  if (
    typeof idempotencyKey !== "string" ||
    !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
  ) {
    throw new InvalidRequestError("请求编号无效，请重新提交。");
  }
  const parsed = generateSchema
    .array()
    .min(1)
    .max(MCP_BATCH_LIMIT)
    .safeParse(requests);
  if (!parsed.success) {
    throw new InvalidRequestError(
      "每批可提交 1 至 5 张图片，请检查提示词、模型和图片尺寸。"
    );
  }
  const inputs = parsed.data;
  const db = getDb();
  const hash = await fingerprint(inputs.map(parameters));
  // The trailing ']' cannot occur in a web idempotency key. Probe all five
  // positions so changed lengths and partially expired batches cannot replay.
  const keys = Array.from({ length: MCP_BATCH_LIMIT }, (_, i) =>
    JSON.stringify(["mcp", userId, idempotencyKey, i])
  );
  const lookup = async () => {
    const access = await env.DB.prepare(
      "SELECT 1 FROM mcp_authorized_key WHERE user_id=? AND id=?"
    )
      .bind(userId, keyId)
      .first();
    if (!access) {
      throw denied();
    }
    const rows = await db
      .select({ hash: generationRequests.fingerprint, row: generations })
      .from(generationRequests)
      .innerJoin(
        generations,
        eq(generationRequests.generationId, generations.id)
      )
      .where(
        and(
          inArray(generationRequests.id, keys),
          eq(generationRequests.userId, userId),
          eq(generations.userId, userId),
          eq(generations.source, "mcp")
        )
      )
      .orderBy(generations.mcpBatchIndex);
    if (!rows.length) {
      return;
    }
    if (rows.some((item) => item.hash !== hash)) {
      throw new ConflictError("这个请求编号已经用于其他参数。");
    }
    if (rows.length !== inputs.length) {
      throw new ConflictError("这次生成记录已清理，请重新提交。");
    }
    return rows.map((item) => item.row);
  };
  const previous = await lookup();
  if (previous) {
    return previous;
  }
  const models = await availableModels();
  const pricedInputs = inputs.map((input) => {
    const model = models.find((item) => matchesModel(item, input));
    if (!model) {
      throw new InvalidRequestError("该模型或尺寸暂不可用，请刷新后重试。");
    }
    // A pass exempts only the daily image limit, never model-priced credits.
    return { input, model };
  });
  const totalCost = pricedInputs.reduce(
    (total, { model }) => total + model.cost,
    0
  );
  const batchId = createId();
  try {
    const quota = await getMcpQuotaSummary(env.DB, userId);
    if (quota.balance < totalCost) {
      throw new InsufficientCreditsError("积分不足，请前往「获取积分」。");
    }
    if (quota.remaining !== null && quota.remaining < inputs.length) {
      throw new RateLimitError("今日 MCP 生图额度不足。");
    }
    const options: Awaited<ReturnType<typeof generationOptions>>[] = [];
    for (const input of inputs) {
      // biome-ignore lint/performance/noAwaitInLoops: Serialize inline uploads to bound memory.
      options.push(await generationOptions(userId, input, true));
    }
    const createdAt = new Date();
    const statements = pricedInputs.flatMap(({ input, model }, index) => {
      const id = createId();
      return [
        db.insert(generations).values({
          ...options[index],
          ...sizeFields(input),
          createdAt,
          creditCost: model.cost,
          id,
          mcpBatchId: batchId,
          mcpBatchIndex: index,
          mcpClientKeyId: keyId,
          mcpDue: createdAt.getTime(),
          mcpPhase: "queued",
          model: input.model,
          prompt: input.prompt,
          source: "mcp",
          status: "pending",
          userId,
        }),
        db.insert(generationRequests).values({
          fingerprint: hash,
          generationId: id,
          id: keys[index],
          userId,
        }),
        ...ledgerStatements({
          delta: -model.cost,
          note: "MCP 生图预留积分",
          reason: "spend",
          refId: id,
          refType: "generation",
          userId,
        }),
      ];
    });
    // Preflight is advisory: the admission trigger rechecks live quota/access,
    // and every full-price ledger decrement shares the balance CHECK and the
    // same transaction. A stale read cannot partially admit or overspend a batch.
    await runBatch([ensureAccountStatement(userId), ...statements]);
  } catch (error) {
    const raced = await lookup();
    if (raced) {
      return raced;
    }
    throw mcpSubmissionError(error);
  }
  return db
    .select()
    .from(generations)
    .where(
      and(
        eq(generations.mcpBatchId, batchId),
        eq(generations.userId, userId),
        eq(generations.source, "mcp")
      )
    )
    .orderBy(generations.mcpBatchIndex);
}
