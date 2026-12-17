import { z } from "zod";
import { verifyZenshiAccount } from "@/lib/auth";
import { readBoundedJson } from "@/lib/bounded-json";
import { isHttpError, RateLimitError } from "@/lib/errors";
import { startMcpGenerations } from "@/lib/generation";
import { consumeMcpResult } from "@/lib/image-storage";
import {
  authenticateMcpKey,
  getMcpQuotaSummary,
  McpAccessError,
} from "@/lib/mcp-access";
import { consumeRateLimit, publicReadKey } from "@/lib/rate-limit";
import { uploadReference } from "@/lib/reference-upload";
import { availableModels, scheduler } from "@/lib/scheduler";
import { getZenshiOAuthConfig } from "@/lib/zenshi-oauth";
import { publicModels, publicToolList, tools } from "@/mcp/public-tools";

const versions = ["2025-06-18", "2025-03-26"];
const bearerPattern = /^Bearer ([^\s,]+)$/i;
const jsonAcceptPattern =
  /(?:^|,)\s*(?:application\/json|\*\/\*)(?=\s*[,;]|\s*$)/i;
const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
const objectParams = z.record(z.string(), z.unknown());
const envelope = z.object({
  id: z.union([z.number().int(), z.string()]).optional(),
  jsonrpc: z.literal("2.0"),
  method: z.string(),
  params: objectParams.optional(),
});
const toolCall = z.object({
  arguments: objectParams.optional(),
  name: z.string(),
});
type RpcRequest = z.infer<typeof envelope>;
type Id = string | number | null;
type Caller = Awaited<ReturnType<typeof authenticateMcpKey>>;

function rpcError(
  id: Id,
  code: number,
  message: string,
  status = 200,
  headers?: Record<string, string>
) {
  return Response.json(
    { error: { code, message }, id, jsonrpc: "2.0" },
    { headers: { ...privateHeaders, ...headers }, status }
  );
}
function rpcResult(id: Id, result: unknown) {
  return Response.json(
    { id, jsonrpc: "2.0", result },
    { headers: privateHeaders }
  );
}
function text(data: Record<string, unknown>) {
  return {
    content: [{ text: JSON.stringify(data), type: "text" }],
    structuredContent: data,
  };
}
function toolError(error: string, http_status: number) {
  return { isError: true, ...text({ error, http_status }) };
}

async function taskView(db: D1Database, userId: string, taskId: string) {
  // Only return public task metadata.
  const row = await db
    .prepare(`SELECT CASE WHEN status='succeeded' THEN 'done' WHEN status='failed' THEN 'error'
    WHEN mcp_phase IN ('running','submitting','storing') THEN 'running' ELSE 'queued' END AS status,
    credit_cost, result_expires_at, result_consumed_at FROM generation WHERE user_id=? AND id=? AND source='mcp'`)
    .bind(userId, taskId)
    .first<{
      status: string;
      credit_cost: number;
      result_expires_at: number | null;
      result_consumed_at: number | null;
    }>();
  return (
    row && {
      consumed: row.result_consumed_at !== null,
      credit_cost: row.credit_cost,
      expires_at: row.result_expires_at,
      status: row.status,
      task_id: taskId,
    }
  );
}

async function submitImages(
  db: D1Database,
  context: ExecutionContext,
  caller: Caller,
  name: "generate_image" | "batch_generate_images",
  args: Record<string, unknown>
) {
  const single =
    name === "generate_image" ? tools.generate_image.schema.parse(args) : null;
  const batch = single ? null : tools.batch_generate_images.schema.parse(args);
  const requests = single ? [single] : (batch?.images ?? []);
  const key =
    single?.idempotency_key ?? batch?.idempotency_key ?? crypto.randomUUID();
  const rows = await startMcpGenerations({
    idempotencyKey: key,
    keyId: caller.keyId,
    requests,
    userId: caller.userId,
  });
  if (rows.some((row) => row.status === "pending")) {
    // Cron also wakes the durable queue if the immediate nudge fails.
    context.waitUntil(
      scheduler("/wake", { method: "POST" })
        .then((response) => {
          if (!response.ok) {
            console.warn("MCP scheduler wake deferred");
          }
        })
        .catch(() => console.warn("MCP scheduler wake deferred"))
    );
  }
  if (!single) {
    return text({
      idempotency_key: key,
      tasks: rows.map((row) => ({
        credit_cost: row.creditCost,
        task_id: row.id,
      })),
    });
  }
  const taskId = rows[0].id;
  const deadline = Date.now() + (single.wait_seconds ?? 0) * 1000;
  let view = await taskView(db, caller.userId, taskId);
  while (
    view &&
    (view.status === "queued" || view.status === "running") &&
    Date.now() < deadline
  ) {
    // biome-ignore lint/performance/noAwaitInLoops: Wait between sequential polls of this task.
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(1000, deadline - Date.now()))
    );
    view = await taskView(db, caller.userId, taskId);
  }
  return view
    ? text({ ...view, idempotency_key: key })
    : toolError("not_found", 404);
}

async function callTool(
  env: Cloudflare.Env,
  context: ExecutionContext,
  caller: Caller,
  name: string,
  args: Record<string, unknown>
) {
  const { DB: db, BUCKET: bucket } = env;
  switch (name) {
    case "get_quota": {
      tools.get_quota.schema.parse(args);
      const q = await getMcpQuotaSummary(db, caller.userId);
      return text({
        balance: q.balance,
        daily_limit: q.dailyLimit,
        daily_limit_exempt: q.dailyLimitExempt,
        day_key: q.dayKey,
        limit: q.limit,
        pass_active: q.passActive,
        pass_expires_at: q.expiresAt,
        remaining: q.remaining,
        require_pass: q.requirePass,
        used: q.used,
      });
    }
    case "upload_image": {
      const input = tools.upload_image.schema.parse(args);
      return text(
        await uploadReference(
          caller.userId,
          input.base64 || input.data_url || "",
          input.model
        )
      );
    }
    case "list_models":
      tools.list_models.schema.parse(args);
      return text({ models: publicModels(await availableModels()) });
    case "get_task": {
      const { task_id } = tools.get_task.schema.parse(args);
      const row = await taskView(db, caller.userId, task_id);
      return row ? text(row) : toolError("not_found", 404);
    }
    case "get_result": {
      const { task_id } = tools.get_result.schema.parse(args);
      const result = await consumeMcpResult(db, bucket, caller.userId, task_id);
      if (result.status === "ok") {
        return {
          content: [
            { data: result.data, mimeType: result.mimeType, type: "image" },
          ],
        };
      }
      const status = {
        consumed: 410,
        expired: 410,
        failed: 409,
        not_found: 404,
        not_ready: 409,
        unavailable: 503,
      };
      return toolError(result.status, status[result.status]);
    }
    case "generate_image":
    case "batch_generate_images":
      return submitImages(db, context, caller, name, args);
    default:
      return toolError("unknown_tool", 400);
  }
}

async function readRpcRequest(request: Request) {
  if (
    request.headers
      .get("Content-Type")
      ?.split(";", 1)[0]
      .trim()
      .toLowerCase() !== "application/json"
  ) {
    return rpcError(null, -32_600, "expected_json", 415);
  }
  const version = request.headers.get("MCP-Protocol-Version");
  if (version && !versions.includes(version)) {
    return rpcError(null, -32_600, "unsupported_protocol_version", 400);
  }
  const accept = request.headers.get("Accept");
  if (accept && !jsonAcceptPattern.test(accept)) {
    return rpcError(null, -32_600, "json_response_required", 406);
  }
  const body = await readBoundedJson(request, 12 * 1024 * 1024);
  if (!body.ok) {
    return rpcError(
      null,
      -32_700,
      body.reason,
      body.reason === "too_large" ? 413 : 400
    );
  }
  const parsed = envelope.safeParse(body.value);
  return parsed.success
    ? parsed.data
    : rpcError(null, -32_600, "invalid_request", 400);
}

async function dispatchRpc(
  env: Cloudflare.Env,
  context: ExecutionContext,
  caller: Caller,
  { id, method, params }: RpcRequest
) {
  if (id === undefined) {
    if (!method.startsWith("notifications/")) {
      return rpcError(null, -32_600, "request_id_required", 400);
    }
    return new Response(null, { headers: privateHeaders, status: 202 });
  }
  switch (method) {
    case "initialize": {
      if (typeof params?.protocolVersion !== "string") {
        return rpcError(id, -32_602, "invalid_params");
      }
      return rpcResult(id, {
        capabilities: { tools: {} },
        protocolVersion: versions.includes(params.protocolVersion)
          ? params.protocolVersion
          : versions[0],
        serverInfo: { name: "imagenation", version: "1.0" },
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: publicToolList });
    case "tools/call": {
      const input = toolCall.safeParse(params);
      if (!(input.success && Object.hasOwn(tools, input.data.name))) {
        return rpcError(id, -32_602, "invalid_tool");
      }
      try {
        const { name, arguments: args = {} } = input.data;
        return rpcResult(id, await callTool(env, context, caller, name, args));
      } catch (error) {
        if (error instanceof z.ZodError) {
          return rpcError(id, -32_602, "invalid_arguments");
        }
        if (isHttpError(error)) {
          const codes = {
            400: "invalid_request",
            402: "insufficient_credits",
            403: "forbidden",
            409: "conflict",
            429: "daily_limit",
          };
          return rpcResult(id, toolError(codes[error.status], error.status));
        }
        throw error;
      }
    }
    default:
      return rpcError(id, -32_601, "method_not_found");
  }
}

async function verifyCaller(
  env: Cloudflare.Env,
  caller: Caller,
  { method, params }: RpcRequest
) {
  if (caller.userPool !== "zenshi") {
    return;
  }
  if (!getZenshiOAuthConfig(env)) {
    throw new McpAccessError("session_revoked");
  }
  const force =
    method === "tools/call" &&
    (params?.name === "upload_image" ||
      params?.name === "generate_image" ||
      params?.name === "batch_generate_images");
  const verification = await verifyZenshiAccount(caller.userId, force);
  if (!verification.ok) {
    throw new McpAccessError(verification.reason);
  }
}

export async function handlePublicMcp(
  request: Request,
  env: Cloudflare.Env,
  context: ExecutionContext,
  userId: string
) {
  let id: Id = null;
  try {
    const origin = request.headers.get("Origin");
    if (
      origin &&
      origin !== new URL(env.BETTER_AUTH_URL || request.url).origin
    ) {
      return rpcError(null, -32_000, "invalid_origin", 403);
    }
    if (request.method !== "POST") {
      return rpcError(null, -32_000, "method_not_allowed", 405, {
        Allow: "POST",
      });
    }
    await consumeRateLimit(
      "MCP_LIMITER",
      publicReadKey("mcp-ip", request.headers)
    );
    const raw =
      bearerPattern.exec(request.headers.get("Authorization") ?? "")?.[1] ??
      null;
    const caller = await authenticateMcpKey(env.DB, userId, raw);
    await consumeRateLimit("MCP_LIMITER", `mcp-user:${caller.userId}`);
    const message = await readRpcRequest(request);
    if (message instanceof Response) {
      return message;
    }
    id = message.id ?? null;
    await verifyCaller(env, caller, message);
    return await dispatchRpc(env, context, caller, message);
  } catch (error) {
    if (error instanceof McpAccessError) {
      return rpcError(
        id,
        -32_001,
        error.code,
        error.status,
        error.status === 401 ? { "WWW-Authenticate": "Bearer" } : undefined
      );
    }
    if (error instanceof RateLimitError) {
      return rpcError(id, -32_000, "rate_limited", 429, {
        "Retry-After": "60",
      });
    }
    return rpcError(id, -32_603, "service_unavailable", 503);
  }
}
