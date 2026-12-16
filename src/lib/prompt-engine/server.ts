import { ContentError } from "./approval.ts";
import { BillingError } from "./billing.ts";
import {
  GatewayError,
  type GatewayOptions,
  type GatewayResult,
  PromptGateway,
} from "./gateway.ts";
import { isRecord } from "./intent.ts";
import { RULE_VERSION } from "./moderation.ts";
import { type CompatibleConfig, ProviderError } from "./openai-compatible.ts";
import { PROFILES } from "./profiles.ts";
import { RequestError } from "./request.ts";

export interface PromptServerEnv {
  PROMPT_ALLOWED_ORIGIN?: string;
  PROMPT_API_KEY?: string;
  PROMPT_API_PROTOCOL?: string;
  PROMPT_BASE_URL?: string;
  PROMPT_ENABLE_LIVE?: string;
  PROMPT_MAX_OUTPUT_TOKENS?: string;
  PROMPT_MAX_RETRIES?: string;
  PROMPT_MODEL_ID?: string;
  PROMPT_OUTPUT_TOKEN_PARAMETER?: string;
  PROMPT_PROVIDER?: string;
  PROMPT_RESPONSE_FORMAT?: string;
  PROMPT_SUPPORTS_IDEMPOTENCY?: string;
  PROMPT_TIMEOUT_MS?: string;
}
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const BODY_BYTES = 48 * 1024;
const INTEGER = /^\d+$/u;
const PUBLIC_REQUEST_ID = /^[a-f\d-]{36}$/iu;
function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!INTEGER.test(value)) {
    throw new Error("提示词服务的配置不正确。");
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error("提示词服务的配置不正确。");
  }
  return number;
}
export function providerConfig(
  env: PromptServerEnv
): CompatibleConfig | undefined {
  if (env.PROMPT_PROVIDER === undefined || env.PROMPT_PROVIDER === "mock") {
    return;
  }
  if (
    env.PROMPT_PROVIDER !== "openai-compatible" ||
    env.PROMPT_ENABLE_LIVE !== "enabled" ||
    !env.PROMPT_BASE_URL ||
    !env.PROMPT_API_KEY ||
    !env.PROMPT_MODEL_ID ||
    !env.PROMPT_ALLOWED_ORIGIN ||
    (env.PROMPT_API_PROTOCOL !== undefined &&
      !["chat-completions", "responses"].includes(env.PROMPT_API_PROTOCOL)) ||
    (env.PROMPT_RESPONSE_FORMAT !== undefined &&
      !["json_schema", "json_object"].includes(env.PROMPT_RESPONSE_FORMAT)) ||
    (env.PROMPT_OUTPUT_TOKEN_PARAMETER !== undefined &&
      !["max_completion_tokens", "max_tokens"].includes(
        env.PROMPT_OUTPUT_TOKEN_PARAMETER
      )) ||
    (env.PROMPT_SUPPORTS_IDEMPOTENCY !== undefined &&
      !["true", "false"].includes(env.PROMPT_SUPPORTS_IDEMPOTENCY))
  ) {
    throw new Error("提示词服务的配置不正确。");
  }
  return {
    allowedOrigins: [env.PROMPT_ALLOWED_ORIGIN],
    apiKey: env.PROMPT_API_KEY,
    apiProtocol:
      env.PROMPT_API_PROTOCOL === "responses"
        ? "responses"
        : "chat-completions",
    baseUrl: env.PROMPT_BASE_URL,
    maxOutputTokens: integer(env.PROMPT_MAX_OUTPUT_TOKENS, 4096, 64, 16_384),
    model: env.PROMPT_MODEL_ID,
    outputTokenParameter:
      env.PROMPT_OUTPUT_TOKEN_PARAMETER === "max_tokens"
        ? "max_tokens"
        : "max_completion_tokens",
    responseFormat:
      env.PROMPT_RESPONSE_FORMAT === "json_object"
        ? "json_object"
        : "json_schema",
    supportsIdempotency: env.PROMPT_SUPPORTS_IDEMPOTENCY === "true",
    timeoutMs: integer(env.PROMPT_TIMEOUT_MS, 15_000, 1, 60_000),
  };
}
function json(value: unknown, status = 200): Response {
  return Response.json(value, {
    headers: {
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
    status,
  });
}
function publicFailure(error: unknown): {
  code: string;
  message: string;
  status: number;
} {
  let status = 500;
  if (error instanceof ContentError) {
    status = 422;
  } else if (error instanceof RequestError) {
    status = 400;
  } else if (error instanceof ProviderError) {
    status = error.code === "provider_timeout" ? 504 : 502;
  } else if (error instanceof BillingError) {
    status = error.code === "billing_insufficient_credits" ? 402 : 409;
  } else if (error instanceof GatewayError) {
    status = {
      gateway_busy: 429,
      idempotency_conflict: 409,
      prompt_failed: 502,
    }[error.code];
  } else {
    return {
      code: "prompt_failed",
      message: "提示词处理未完成，本次不扣积分，请稍后重试。",
      status,
    };
  }
  const { code, message } = error;
  return { code, message, status };
}
export function errorResponse(error: unknown, requestId?: string): Response {
  const { code, message, status } = publicFailure(error);
  return json(
    { error: { code, message }, ...(requestId ? { requestId } : {}) },
    status
  );
}
async function boundedJson(request: Request): Promise<unknown> {
  if (
    !request.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json") ||
    Number(request.headers.get("content-length")) > BODY_BYTES ||
    !request.body
  ) {
    throw new RequestError();
  }
  const reader = request.body.getReader();
  let bytes = 0,
    text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: Enforce byte limits while reading sequential chunks.
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      bytes += value.byteLength;
      if (bytes > BODY_BYTES) {
        await reader.cancel();
        throw new RequestError();
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    // biome-ignore lint/style/useErrorCause: JSON parse excerpts may contain unreviewed private text.
    throw new RequestError();
  } finally {
    reader.releaseLock();
  }
}
function envelope(raw: unknown): { requestId: string; request: unknown } {
  if (
    !isRecord(raw) ||
    Object.keys(raw).length !== 2 ||
    typeof raw.requestId !== "string" ||
    !Object.hasOwn(raw, "request")
  ) {
    throw new RequestError();
  }
  return { request: raw.request, requestId: raw.requestId };
}

function localBoundary(request: Request, url: URL): Response | undefined {
  if (!LOCAL_HOSTS.has(url.hostname)) {
    return json(
      { error: { code: "local_only", message: "独立原型仅限本地访问。" } },
      403
    );
  }
  const origin = request.headers.get("origin");
  if (
    (origin && origin !== url.origin) ||
    request.headers.get("sec-fetch-site") === "cross-site"
  ) {
    return json(
      { error: { code: "origin_rejected", message: "请求来源无效。" } },
      403
    );
  }
  if (url.search) {
    return errorResponse(new RequestError());
  }
}
type BatchItem =
  | ({ ok: true } & GatewayResult)
  | { ok: false; error: { code: string; message: string } };
async function runBatch(
  gateway: PromptGateway,
  body: unknown
): Promise<Response> {
  if (
    !isRecord(body) ||
    Object.keys(body).length !== 1 ||
    !Array.isArray(body.items) ||
    !body.items.length ||
    body.items.length > 8
  ) {
    throw new RequestError();
  }
  const items = body.items.map(envelope);
  const results: BatchItem[] = [];
  // Validate envelopes first; review/settle individual tasks independently.
  for (const item of items) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: Bound concurrency and preserve per-item settlement for the local batch prototype.
      const result = await gateway.run(
        "local-prototype",
        item.requestId,
        item.request
      );
      results.push({ ok: true, ...result });
    } catch (error) {
      const { code, message } = publicFailure(error);
      results.push({ error: { code, message }, ok: false });
    }
  }
  return json({ items: results });
}
async function optimize(
  gateway: PromptGateway,
  request: Request,
  batch: boolean
): Promise<Response> {
  let requestId: string | undefined;
  try {
    const body = await boundedJson(request);
    if (batch) {
      return await runBatch(gateway, body);
    }
    const item = envelope(body);
    requestId = PUBLIC_REQUEST_ID.test(item.requestId)
      ? item.requestId
      : undefined;
    return json(
      await gateway.run("local-prototype", item.requestId, item.request)
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
/** Standalone prototype: loopback only, no public auth or production bindings. */
export function createPromptServer(
  env: PromptServerEnv = {},
  options: Omit<GatewayOptions, "compatible"> = {}
) {
  const gateway = new PromptGateway({
    ...options,
    compatible: providerConfig(env),
    maxRetries: options.maxRetries ?? integer(env.PROMPT_MAX_RETRIES, 1, 0, 2),
  });
  return {
    fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const rejected = localBoundary(request, url);
      if (rejected) {
        return Promise.resolve(rejected);
      }
      if (url.pathname === "/api/prompts/status" && request.method === "GET") {
        return Promise.resolve(
          json({
            billing: { configured: gateway.billing.configured },
            models: PROFILES,
            provider: gateway.provider,
            ruleVersion: RULE_VERSION,
          })
        );
      }
      if (
        !["/api/prompts/optimize", "/api/prompts/batch"].includes(url.pathname)
      ) {
        return Promise.resolve(
          json({ error: { code: "not_found", message: "接口不存在。" } }, 404)
        );
      }
      if (request.method !== "POST") {
        return Promise.resolve(
          json(
            {
              error: {
                code: "method_not_allowed",
                message: "请求方法不支持。",
              },
            },
            405
          )
        );
      }
      return optimize(gateway, request, url.pathname === "/api/prompts/batch");
    },
    gateway,
  };
}
