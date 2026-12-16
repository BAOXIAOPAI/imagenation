import { MockProvider, PromptEngine } from "./index.ts";
import { isRecord, type ProviderTask } from "./intent.ts";
import { moderateText } from "./moderation.ts";
import { PROFILES } from "./profiles.ts";
import { providerMessages } from "./provider.ts";
import type { EngineRequest, EngineResult, Usage } from "./types.ts";

export type BrowserByokProtocol = "chat-completions" | "responses";

export interface BrowserByokConfig {
  apiKey: string;
  baseUrl: string;
  maxOutputTokens: number;
  model: string;
  protocol?: BrowserByokProtocol;
  responseFormat?: "json_schema" | "json_object";
  temperature?: number;
  timeoutMs: number;
}

export class BrowserByokError extends Error {
  readonly code:
    | "config"
    | "cors"
    | "credentials"
    | "rate_limit"
    | "server"
    | "timeout"
    | "invalid_response"
    | "rejected";

  constructor(code: BrowserByokError["code"], message: string) {
    super(message);
    this.name = "BrowserByokError";
    this.code = code;
  }
}

const MAX_RESPONSE_BYTES = 96 * 1024;
const HEADER_BREAK = /[\r\n]/u;
const TRAILING_SLASHES = /\/+$/u;

function endpointFor(config: BrowserByokConfig, path: string): URL {
  let base: URL;
  try {
    base = new URL(config.baseUrl);
  } catch {
    // Do not retain URL parser errors because they may quote the user-supplied URL.
    // biome-ignore lint/style/useErrorCause: URL parsing errors may contain user-supplied credentials.
    throw new BrowserByokError("config", "API 地址格式不正确。");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  let decodedPath = base.pathname;
  try {
    decodedPath = decodeURIComponent(base.pathname);
  } catch {
    // Do not retain parser errors because they may include the user-supplied URL.
    // biome-ignore lint/style/useErrorCause: malformed URL text must not leak through error diagnostics.
    throw new BrowserByokError("config", "API 地址格式不正确。");
  }
  if (
    !["https:", ...(local ? ["http:"] : [])].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    (config.apiKey &&
      (base.href.includes(config.apiKey) ||
        decodedPath.includes(config.apiKey))) ||
    (typeof window !== "undefined" && base.origin === window.location.origin)
  ) {
    throw new BrowserByokError(
      "config",
      "API 地址必须是 HTTPS 地址，且不能包含凭证或查询参数。"
    );
  }
  const root = base.href.replace(TRAILING_SLASHES, "");
  return new URL(`${root}/${path}`);
}

export function validateBrowserByokConfig(config: BrowserByokConfig): void {
  endpointFor(config, "models");
  if (
    !config.apiKey.trim() ||
    config.apiKey !== config.apiKey.trim() ||
    HEADER_BREAK.test(config.apiKey) ||
    !config.model.trim() ||
    config.model.length > 160 ||
    !Number.isSafeInteger(config.maxOutputTokens) ||
    config.maxOutputTokens < 64 ||
    config.maxOutputTokens > 16_384 ||
    !Number.isSafeInteger(config.timeoutMs) ||
    config.timeoutMs < 1 ||
    config.timeoutMs > 60_000 ||
    (config.temperature !== undefined &&
      (!Number.isFinite(config.temperature) ||
        config.temperature < 0 ||
        config.temperature > 2)) ||
    (config.protocol !== undefined &&
      !["chat-completions", "responses"].includes(config.protocol)) ||
    (config.responseFormat !== undefined &&
      !["json_schema", "json_object"].includes(config.responseFormat))
  ) {
    throw new BrowserByokError("config", "AI 模型设置不完整或参数超出范围。");
  }
}

function schema(task: ProviderTask) {
  const fields = Object.fromEntries(
    task.editable.map((slot) => [
      slot,
      { maxLength: 2000, type: ["string", "null"] },
    ])
  );
  return {
    additionalProperties: false,
    properties: {
      candidates: {
        items: {
          additionalProperties: false,
          properties: {
            axis: { enum: task.axes, type: "string" },
            slots: {
              additionalProperties: false,
              properties: fields,
              required: [...task.editable],
              type: "object",
            },
          },
          required: ["axis", "slots"],
          type: "object",
        },
        maxItems: task.axes.length,
        minItems: task.axes.length,
        type: "array",
      },
    },
    required: ["candidates"],
    type: "object",
  };
}

function hasCredential(value: unknown, key: string): boolean {
  if (typeof value === "string") {
    return value.includes(key);
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasCredential(item, key));
  }
  if (isRecord(value)) {
    return Object.entries(value).some(
      ([name, item]) => name.includes(key) || hasCredential(item, key)
    );
  }
  return false;
}

function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      new BrowserByokError("timeout", "API 请求已取消或超时。")
    );
  }
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () =>
      reject(new BrowserByokError("timeout", "API 请求已取消或超时。"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([operation, aborted]).finally(() => {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  });
}

function usage(
  value: unknown,
  protocol: BrowserByokProtocol
): Usage | undefined {
  if (value === undefined) {
    return;
  }
  if (!isRecord(value)) {
    throw new BrowserByokError(
      "invalid_response",
      "API 返回了无法使用的用量信息。"
    );
  }
  const input =
    protocol === "responses" ? value.input_tokens : value.prompt_tokens;
  const output =
    protocol === "responses" ? value.output_tokens : value.completion_tokens;
  const details =
    protocol === "responses"
      ? value.input_tokens_details
      : value.prompt_tokens_details;
  const cached = isRecord(details) ? details.cached_tokens : undefined;
  if (
    typeof input !== "number" ||
    !Number.isSafeInteger(input) ||
    input < 0 ||
    input > 10_000_000 ||
    typeof output !== "number" ||
    !Number.isSafeInteger(output) ||
    output < 0 ||
    output > 1_000_000 ||
    (cached !== undefined &&
      (typeof cached !== "number" ||
        !Number.isSafeInteger(cached) ||
        cached < 0 ||
        cached > input))
  ) {
    throw new BrowserByokError(
      "invalid_response",
      "API 返回了无法使用的用量信息。"
    );
  }
  return {
    inputTokens: input,
    outputTokens: output,
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
  };
}

async function boundedJson(
  response: Response,
  signal: AbortSignal
): Promise<unknown> {
  if (
    !response.body ||
    Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES
  ) {
    throw new BrowserByokError(
      "invalid_response",
      "API 返回的数据过大或格式不支持。"
    );
  }
  const reader = response.body.getReader();
  const abort = () => reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", abort, { once: true });
  let bytes = 0;
  let text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (;;) {
      // Streaming reads are intentionally sequential to enforce the response byte cap.
      // biome-ignore lint/performance/noAwaitInLoops: each chunk must be counted before reading the next one.
      const { done, value } = await abortable(reader.read(), signal);
      if (signal.aborted) {
        throw new BrowserByokError("timeout", "API 响应超时，请稍后重试。");
      }
      if (done) {
        break;
      }
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        throw new BrowserByokError(
          "invalid_response",
          "API 返回的数据过大或格式不支持。"
        );
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    if (error instanceof BrowserByokError) {
      throw error;
    }
    // Do not retain parser errors because they can contain response text or credentials.
    // biome-ignore lint/style/useErrorCause: raw response text must not be retained in the public error.
    throw new BrowserByokError(
      "invalid_response",
      "API 返回了无法使用的 JSON。"
    );
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
}

function reviewBrowserText(text: string, output = false): void {
  if (moderateText(text).decision !== "allow") {
    throw new BrowserByokError(
      "rejected",
      output
        ? "返回内容未通过 Imagenation 内容检查；API 服务可能已产生费用。"
        : "内容未通过安全预审，请修改描述后重新提交。未调用你的 API。"
    );
  }
}

function reviewRequest(request: EngineRequest): void {
  const texts = [
    request.input,
    ...(request.base ? Object.values(request.base.slots) : []),
    ...Object.values(request.context ?? {}).flat(),
  ];
  for (const value of texts) {
    reviewBrowserText(value);
  }
  reviewBrowserText(texts.join("\n"));
}

function responseText(
  data: Record<string, unknown>,
  protocol: BrowserByokProtocol
): string {
  if (protocol === "responses") {
    if (data.status !== "completed" || !Array.isArray(data.output)) {
      throw new BrowserByokError(
        "invalid_response",
        "API 返回了无法使用的响应。"
      );
    }
    const messages = data.output.filter(
      (item) => isRecord(item) && item.type === "message"
    );
    const content =
      messages.length === 1 && isRecord(messages[0])
        ? messages[0].content
        : undefined;
    const part =
      Array.isArray(content) && content.length === 1 && isRecord(content[0])
        ? content[0]
        : undefined;
    if (part?.type !== "output_text" || typeof part.text !== "string") {
      throw new BrowserByokError(
        "invalid_response",
        "API 返回了无法使用的响应。"
      );
    }
    return part.text;
  }
  const { choices } = data;
  const choice =
    Array.isArray(choices) && choices.length === 1 ? choices[0] : undefined;
  if (
    !isRecord(choice) ||
    choice.finish_reason !== "stop" ||
    !isRecord(choice.message) ||
    typeof choice.message.content !== "string"
  ) {
    throw new BrowserByokError(
      "invalid_response",
      "API 返回了无法使用的响应。"
    );
  }
  return choice.message.content;
}

function normalizePayload(value: unknown, task: ProviderTask): unknown {
  if (
    !(
      isRecord(value) &&
      Object.keys(value).length === 1 &&
      Array.isArray(value.candidates) &&
      value.candidates.length === task.axes.length
    )
  ) {
    throw new BrowserByokError(
      "invalid_response",
      "API 返回了无法使用的候选结构。"
    );
  }
  return {
    candidates: value.candidates.map((candidate: unknown, index: number) => {
      if (
        !(
          isRecord(candidate) &&
          Object.keys(candidate).length === 2 &&
          candidate.axis === task.axes[index] &&
          isRecord(candidate.slots)
        )
      ) {
        throw new BrowserByokError(
          "invalid_response",
          "API 返回了无法使用的候选结构。"
        );
      }
      const slots = Object.entries(candidate.slots);
      if (
        slots.some(
          ([slot, text]) =>
            !task.editable.some((key) => key === slot) ||
            (text !== null &&
              (typeof text !== "string" || !text.trim() || text.length > 2000))
        )
      ) {
        throw new BrowserByokError(
          "invalid_response",
          "API 返回了无法使用的候选结构。"
        );
      }
      return {
        axis: candidate.axis,
        slots: Object.fromEntries(slots.filter(([, text]) => text !== null)),
      };
    }),
  };
}

function errorForStatus(status: number): BrowserByokError {
  if (status === 401 || status === 403) {
    return new BrowserByokError("credentials", "API Key 或模型权限无效。");
  }
  if (status === 429) {
    return new BrowserByokError("rate_limit", "API 请求过多，请稍后重试。");
  }
  if (status >= 500) {
    return new BrowserByokError("server", "API 服务暂时不可用，请稍后重试。");
  }
  return new BrowserByokError(
    "rejected",
    "API 拒绝了请求，请检查地址、模型和协议设置。"
  );
}

function requestBody(
  config: BrowserByokConfig,
  task: ProviderTask,
  protocol: BrowserByokProtocol
): unknown {
  const messages = providerMessages(task);
  return protocol === "responses"
    ? {
        input: messages.slice(1),
        instructions: messages[0].content,
        max_output_tokens: config.maxOutputTokens,
        model: config.model,
        store: false,
        text: {
          format:
            config.responseFormat === "json_object"
              ? { type: "json_object" }
              : {
                  name: "prompt_candidates",
                  schema: schema(task),
                  strict: true,
                  type: "json_schema",
                },
        },
        ...(config.temperature === undefined
          ? {}
          : { temperature: config.temperature }),
      }
    : {
        max_completion_tokens: config.maxOutputTokens,
        messages,
        model: config.model,
        response_format:
          config.responseFormat === "json_object"
            ? { type: "json_object" }
            : {
                json_schema: {
                  name: "prompt_candidates",
                  schema: schema(task),
                  strict: true,
                },
                type: "json_schema",
              },
        ...(config.temperature === undefined
          ? {}
          : { temperature: config.temperature }),
      };
}

function parseProviderData(
  data: unknown,
  apiKey: string,
  protocol: BrowserByokProtocol,
  task: ProviderTask
): { payload: unknown; usage?: Usage } {
  if (!isRecord(data) || hasCredential(data, apiKey)) {
    throw new BrowserByokError(
      "invalid_response",
      "API 返回了无法使用的响应。"
    );
  }
  const text = responseText(data, protocol);
  if (hasCredential(text, apiKey)) {
    throw new BrowserByokError(
      "invalid_response",
      "API 返回了无法使用的响应。"
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    // Keep raw model output out of public diagnostics.
    // biome-ignore lint/style/useErrorCause: model output can contain sensitive user content or credentials.
    throw new BrowserByokError(
      "invalid_response",
      "API 返回了无法使用的响应。"
    );
  }
  reviewBrowserText(JSON.stringify(payload), true);
  return {
    payload: normalizePayload(payload, task),
    usage: usage(data.usage, protocol),
  };
}

function requestError(error: unknown, signal: AbortSignal): BrowserByokError {
  if (error instanceof BrowserByokError) {
    return error;
  }
  if (signal.aborted) {
    return new BrowserByokError("timeout", "API 响应超时，请稍后重试。");
  }
  if (error instanceof TypeError) {
    return new BrowserByokError(
      "cors",
      "连接失败：可能是 API 不支持 CORS 或网络不可用。若 API 地址正常，请使用支持浏览器跨域调用的服务商接口。"
    );
  }
  return new BrowserByokError("invalid_response", "API 返回了无法使用的响应。");
}

class BrowserProvider {
  private readonly config: BrowserByokConfig;
  private readonly fetcher: typeof fetch;
  private readonly parentSignal?: AbortSignal;
  constructor(
    config: BrowserByokConfig,
    fetcher: typeof fetch,
    parentSignal?: AbortSignal
  ) {
    this.config = config;
    this.fetcher = fetcher;
    this.parentSignal = parentSignal;
  }

  async complete(
    task: ProviderTask
  ): Promise<{ payload: unknown; usage?: Usage }> {
    const protocol = this.config.protocol ?? "chat-completions";
    const body = requestBody(this.config, task, protocol);
    if (
      hasCredential(task, this.config.apiKey) ||
      hasCredential(body, this.config.apiKey)
    ) {
      throw new BrowserByokError("credentials", "请求内容不能包含 API Key。");
    }
    reviewBrowserText(JSON.stringify(body));
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    this.parentSignal?.addEventListener("abort", abortFromCaller, {
      once: true,
    });
    if (this.parentSignal?.aborted) {
      controller.abort();
    }
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    const endpoint = endpointFor(
      this.config,
      protocol === "responses" ? "responses" : "chat/completions"
    );
    try {
      const response = await abortable(
        this.fetcher.call(globalThis, endpoint, {
          body: JSON.stringify(body),
          credentials: "omit",
          headers: {
            authorization: `Bearer ${this.config.apiKey}`,
            "content-type": "application/json",
          },
          method: "POST",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: controller.signal,
        }),
        controller.signal
      );
      if (!response.ok) {
        throw errorForStatus(response.status);
      }
      const data = await boundedJson(response, controller.signal);
      return parseProviderData(data, this.config.apiKey, protocol, task);
    } catch (error) {
      throw requestError(error, controller.signal);
    } finally {
      clearTimeout(timer);
      this.parentSignal?.removeEventListener("abort", abortFromCaller);
    }
  }
}

export async function runBrowserByok(
  request: EngineRequest,
  config: BrowserByokConfig,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<EngineResult> {
  validateBrowserByokConfig(config);
  reviewRequest(request);
  const result = await new PromptEngine(
    new BrowserProvider(config, fetcher, signal)
  ).run(request);
  for (const candidate of result.candidates) {
    reviewBrowserText(candidate.positive, true);
    for (const value of Object.values(candidate.draft.slots)) {
      reviewBrowserText(value, true);
    }
  }
  return result;
}

export async function testBrowserByok(
  config: BrowserByokConfig,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const testConfig = {
    ...config,
    maxOutputTokens: Math.min(config.maxOutputTokens, 512),
  };
  await runBrowserByok(
    {
      count: 1,
      input: "A red fox in a snowy forest",
      mode: "generate",
      modelId: "qwen21",
    },
    testConfig,
    signal,
    fetcher
  );
}

export async function runBrowserLocal(
  request: EngineRequest
): Promise<EngineResult> {
  reviewRequest(request);
  const result = await new PromptEngine(new MockProvider()).run(request);
  for (const candidate of result.candidates) {
    reviewBrowserText(candidate.positive, true);
  }
  return result;
}

export function supportedPlatformModels(): readonly string[] {
  return PROFILES.map((profile) => profile.id);
}
