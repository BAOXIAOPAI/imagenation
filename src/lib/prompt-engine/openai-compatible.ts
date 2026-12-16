import {
  type ApprovedCompletion,
  approvedBody,
  approvedTask,
} from "./approval.ts";
import { isRecord, type ProviderTask } from "./intent.ts";
import { type ProviderResponse, providerMessages } from "./provider.ts";
import type { Usage } from "./types.ts";

export type ProviderErrorCode =
  | "provider_credentials"
  | "provider_rate_limit"
  | "provider_unavailable"
  | "provider_request_rejected"
  | "provider_transport"
  | "provider_timeout"
  | "provider_invalid_response";
const MESSAGES: Record<ProviderErrorCode, string> = {
  provider_credentials: "提示词服务的凭证不可用。",
  provider_invalid_response: "提示词服务返回了无法使用的响应。",
  provider_rate_limit: "提示词服务当前请求过多，请稍后再试。",
  provider_request_rejected: "提示词服务拒绝了请求，请检查模型兼容性。",
  provider_timeout: "提示词服务响应超时，请稍后重试。",
  provider_transport: "无法连接提示词服务。",
  provider_unavailable: "提示词服务暂时不可用。",
};
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly retryable: boolean;
  readonly supplierCostUnknown: boolean;
  readonly usage?: Usage;
  readonly retryAfterMs: number;
  constructor(
    code: ProviderErrorCode,
    retryable = false,
    supplierCostUnknown = false,
    usage?: Usage,
    retryAfterMs = 0
  ) {
    super(MESSAGES[code]);
    this.name = "ProviderError";
    this.code = code;
    this.retryable = retryable;
    this.supplierCostUnknown = supplierCostUnknown;
    this.usage = usage;
    this.retryAfterMs = retryAfterMs;
  }
}
export interface CompatibleConfig {
  allowedOrigins: readonly string[];
  apiKey: string;
  apiProtocol?: "chat-completions" | "responses";
  baseUrl: string;
  maxOutputTokens: number;
  model: string;
  outputTokenParameter?: "max_completion_tokens" | "max_tokens";
  responseFormat?: "json_schema" | "json_object";
  /** Only enable after the compatible service confirms support. */
  supportsIdempotency?: boolean;
  temperature?: number;
  timeoutMs?: number;
}
const RESPONSE_BYTES = 96 * 1024;
const HEADER_BREAK = /[\r\n]/u;
const TRAILING_SLASHES = /\/+$/u;
const RETRY_SECONDS = /^\d+(?:\.\d+)?$/u;
const INTEGER = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function containsCredential(value: unknown, apiKey: string): boolean {
  if (typeof value === "string") {
    return value.includes(apiKey);
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsCredential(item, apiKey));
  }
  if (isRecord(value)) {
    return Object.entries(value).some(
      ([key, item]) => key.includes(apiKey) || containsCredential(item, apiKey)
    );
  }
  return false;
}
export function validatedUsage(data: unknown): Usage | undefined {
  if (data === undefined) {
    return;
  }
  if (
    !(isRecord(data) && INTEGER(data.prompt_tokens)) ||
    data.prompt_tokens > 10_000_000 ||
    !INTEGER(data.completion_tokens) ||
    data.completion_tokens > 1_000_000
  ) {
    throw new ProviderError("provider_invalid_response");
  }
  const cached = isRecord(data.prompt_tokens_details)
    ? data.prompt_tokens_details.cached_tokens
    : undefined;
  if (
    cached !== undefined &&
    (!INTEGER(cached) || cached > data.prompt_tokens)
  ) {
    throw new ProviderError("provider_invalid_response");
  }
  return {
    inputTokens: data.prompt_tokens,
    outputTokens: data.completion_tokens,
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
  };
}
export function completionSchema(task: ProviderTask) {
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
function payloadFrom(
  data: unknown,
  task: ProviderTask,
  strict: boolean
): unknown {
  if (
    !isRecord(data) ||
    Object.keys(data).length !== 1 ||
    !Array.isArray(data.candidates) ||
    data.candidates.length !== task.axes.length
  ) {
    throw new ProviderError("provider_invalid_response");
  }
  return {
    candidates: data.candidates.map((value: unknown, index: number) => {
      if (
        !isRecord(value) ||
        Object.keys(value).length !== 2 ||
        value.axis !== task.axes[index] ||
        !isRecord(value.slots)
      ) {
        throw new ProviderError("provider_invalid_response");
      }
      const entries = Object.entries(value.slots);
      if (
        entries.some(
          ([slot, text]) =>
            !task.editable.some((key) => key === slot) ||
            (text !== null &&
              (typeof text !== "string" || !text.trim() || text.length > 2000))
        ) ||
        (strict && entries.length !== task.editable.length)
      ) {
        throw new ProviderError("provider_invalid_response");
      }
      return {
        axis: value.axis,
        slots: Object.fromEntries(entries.filter(([, text]) => text !== null)),
      };
    }),
  };
}
function cancelBody(response: Response | undefined): void {
  if (response?.body && !response.body.locked) {
    // A failed/late upstream body is never consumed or logged. Cleanup must not
    // delay the request deadline if an injected transport ignores cancellation.
    response.body.cancel().catch(() => undefined);
  }
}

async function readBounded(
  response: Response,
  signal: AbortSignal
): Promise<unknown> {
  if (
    !response.body ||
    Number(response.headers.get("content-length")) > RESPONSE_BYTES
  ) {
    cancelBody(response);
    throw new ProviderError("provider_invalid_response", false, true);
  }
  const reader = response.body.getReader();
  const abortReader = () => {
    // Cancel the locked reader itself, not response.body. This resolves a
    // stalled read even when the underlying transport ignores AbortSignal.
    reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", abortReader, { once: true });
  if (signal.aborted) {
    abortReader();
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    json = "";
  try {
    for (;;) {
      if (signal.aborted) {
        throw new ProviderError("provider_timeout", false, true);
      }
      // biome-ignore lint/performance/noAwaitInLoops: Stream chunks must be read in order and bounded before the next read.
      const { value, done } = await reader.read();
      if (signal.aborted) {
        throw new ProviderError("provider_timeout", false, true);
      }
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > RESPONSE_BYTES) {
        reader.cancel().catch(() => undefined);
        throw new ProviderError("provider_invalid_response", false, true);
      }
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode()) as unknown;
  } finally {
    signal.removeEventListener("abort", abortReader);
    reader.releaseLock();
  }
}

function retryDelay(header: string | null): number {
  if (header === null) {
    return 0;
  }
  const delay = RETRY_SECONDS.test(header)
    ? Number(header) * 1000
    : Date.parse(header) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}

function statusError(
  response: Response,
  supportsIdempotency: boolean
): ProviderError {
  const { status } = response;
  if (status === 401 || status === 403) {
    return new ProviderError("provider_credentials");
  }
  if (status === 429) {
    return new ProviderError(
      "provider_rate_limit",
      true,
      false,
      undefined,
      retryDelay(response.headers.get("retry-after"))
    );
  }
  if (status >= 500) {
    return new ProviderError("provider_unavailable", supportsIdempotency, true);
  }
  return new ProviderError("provider_request_rejected");
}

function completionText(data: Record<string, unknown>): string {
  if (!Array.isArray(data.choices) || data.choices.length !== 1) {
    throw new ProviderError("provider_invalid_response");
  }
  const choice: unknown = data.choices[0];
  if (
    !isRecord(choice) ||
    choice.finish_reason !== "stop" ||
    !isRecord(choice.message) ||
    choice.message.refusal ||
    typeof choice.message.content !== "string"
  ) {
    throw new ProviderError("provider_invalid_response");
  }
  return choice.message.content;
}

function responsesText(data: Record<string, unknown>): string {
  if (data.status !== "completed" || !Array.isArray(data.output)) {
    throw new ProviderError("provider_invalid_response");
  }
  const messages = data.output.filter(
    (item: unknown) => isRecord(item) && item.type === "message"
  );
  if (
    messages.length !== 1 ||
    data.output.some(
      (item: unknown) =>
        !(
          isRecord(item) && ["reasoning", "message"].includes(String(item.type))
        )
    )
  ) {
    throw new ProviderError("provider_invalid_response");
  }
  const message: unknown = messages[0];
  if (
    !isRecord(message) ||
    message.role !== "assistant" ||
    (message.status !== undefined && message.status !== "completed") ||
    !Array.isArray(message.content) ||
    message.content.length !== 1
  ) {
    throw new ProviderError("provider_invalid_response");
  }
  const content: unknown = message.content[0];
  if (
    !isRecord(content) ||
    content.type !== "output_text" ||
    typeof content.text !== "string"
  ) {
    throw new ProviderError("provider_invalid_response");
  }
  return content.text;
}

function responsesUsage(data: unknown): Usage | undefined {
  if (data === undefined) {
    return;
  }
  if (!isRecord(data)) {
    throw new ProviderError("provider_invalid_response");
  }
  return validatedUsage({
    completion_tokens: data.output_tokens,
    prompt_tokens: data.input_tokens,
    prompt_tokens_details: data.input_tokens_details,
  });
}

async function readCompletion(
  response: Response,
  task: ProviderTask,
  strict: boolean,
  signal: AbortSignal,
  apiKey: string,
  responses = false
): Promise<ProviderResponse> {
  let usage: Usage | undefined;
  try {
    const data = await readBounded(response, signal);
    if (!isRecord(data)) {
      throw new ProviderError("provider_invalid_response");
    }
    usage = responses ? responsesUsage(data.usage) : validatedUsage(data.usage);
    const payload = payloadFrom(
      JSON.parse(
        responses ? responsesText(data) : completionText(data)
      ) as unknown,
      task,
      strict
    );
    if (containsCredential(payload, apiKey)) {
      throw new ProviderError("provider_invalid_response");
    }
    return { payload, usage };
  } catch {
    // biome-ignore lint/style/useErrorCause: JSON/transport errors may contain private prompts, responses, URLs or credentials.
    throw new ProviderError(
      signal.aborted ? "provider_timeout" : "provider_invalid_response",
      false,
      signal.aborted || usage === undefined,
      usage
    );
  }
}

/** Server-only transport. It cannot dispatch an unreviewed task or raw body. */
export class OpenAICompatibleProvider {
  readonly #config: Readonly<CompatibleConfig>;
  readonly #endpoint: string;
  readonly #fetcher: typeof fetch;
  constructor(config: CompatibleConfig, fetcher: typeof fetch = fetch) {
    if (typeof window !== "undefined") {
      throw new Error("服务配置仅供服务端使用。");
    }
    let url: URL;
    try {
      url = new URL(config.baseUrl);
    } catch {
      // biome-ignore lint/style/useErrorCause: URL errors can contain a private provider URL or credentials.
      throw new Error("提示词服务的配置不正确。");
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !config.allowedOrigins.includes(url.origin) ||
      !config.model.trim() ||
      config.model.length > 160 ||
      !config.apiKey.trim() ||
      config.apiKey !== config.apiKey.trim() ||
      HEADER_BREAK.test(config.apiKey) ||
      !Number.isSafeInteger(config.maxOutputTokens) ||
      config.maxOutputTokens < 64 ||
      config.maxOutputTokens > 16_384 ||
      (config.temperature !== undefined &&
        (!Number.isFinite(config.temperature) ||
          config.temperature < 0 ||
          config.temperature > 2)) ||
      (config.timeoutMs !== undefined &&
        (!Number.isSafeInteger(config.timeoutMs) ||
          config.timeoutMs < 1 ||
          config.timeoutMs > 60_000)) ||
      (config.responseFormat !== undefined &&
        !["json_schema", "json_object"].includes(config.responseFormat)) ||
      (config.outputTokenParameter !== undefined &&
        !["max_tokens", "max_completion_tokens"].includes(
          config.outputTokenParameter
        )) ||
      (config.apiProtocol !== undefined &&
        !["chat-completions", "responses"].includes(config.apiProtocol))
    ) {
      throw new Error("提示词服务的配置不正确。");
    }
    this.#config = Object.freeze({
      ...config,
      allowedOrigins: Object.freeze([...config.allowedOrigins]),
    });
    this.#endpoint = `${url.href.replace(TRAILING_SLASHES, "")}/${config.apiProtocol === "responses" ? "responses" : "chat/completions"}`;
    this.#fetcher = fetcher;
  }
  prepare(task: ProviderTask): string {
    const messages = providerMessages(task);
    const request =
      this.#config.apiProtocol === "responses"
        ? {
            input: messages.slice(1),
            instructions: messages[0].content,
            max_output_tokens: this.#config.maxOutputTokens,
            model: this.#config.model,
            store: false,
            text: {
              format:
                this.#config.responseFormat === "json_object"
                  ? { type: "json_object" }
                  : {
                      name: "prompt_candidates",
                      schema: completionSchema(task),
                      strict: true,
                      type: "json_schema",
                    },
            },
            ...(this.#config.temperature === undefined
              ? {}
              : { temperature: this.#config.temperature }),
          }
        : {
            [this.#config.outputTokenParameter ?? "max_completion_tokens"]:
              this.#config.maxOutputTokens,
            messages,
            model: this.#config.model,
            response_format:
              this.#config.responseFormat === "json_object"
                ? { type: "json_object" }
                : {
                    json_schema: {
                      name: "prompt_candidates",
                      schema: completionSchema(task),
                      strict: true,
                    },
                    type: "json_schema",
                  },
            ...(this.#config.temperature === undefined
              ? {}
              : { temperature: this.#config.temperature }),
          };
    // Check actual strings before JSON escaping, including the nested task
    // serialized into messages[1].content by providerMessages().
    if (
      containsCredential(task, this.#config.apiKey) ||
      containsCredential(request, this.#config.apiKey)
    ) {
      throw new ProviderError("provider_credentials");
    }
    const body = JSON.stringify(request);
    if (body.includes(this.#config.apiKey)) {
      throw new ProviderError("provider_credentials");
    }
    return body;
  }
  async #request(
    body: string,
    requestId: string,
    signal: AbortSignal
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetcher(this.#endpoint, {
        body,
        headers: {
          authorization: `Bearer ${this.#config.apiKey}`,
          "content-type": "application/json",
          ...(this.#config.supportsIdempotency
            ? { "Idempotency-Key": requestId }
            : {}),
        },
        method: "POST",
        redirect: "error",
        signal,
      });
    } catch {
      // biome-ignore lint/style/useErrorCause: Transport errors can contain authorization headers and private upstream URLs.
      throw new ProviderError(
        signal.aborted ? "provider_timeout" : "provider_transport",
        false,
        true
      );
    }
    if (signal.aborted) {
      cancelBody(response);
      throw new ProviderError("provider_timeout", false, true);
    }
    if (!response.ok) {
      cancelBody(response);
      throw statusError(response, this.#config.supportsIdempotency === true);
    }
    return response;
  }
  async complete(
    approval: ApprovedCompletion,
    requestId: string,
    timeoutMs = this.#config.timeoutMs ?? 15_000
  ): Promise<ProviderResponse> {
    const body = approvedBody(approval);
    const task = approvedTask(approval);
    if (body !== this.prepare(task)) {
      throw new ProviderError("provider_request_rejected");
    }
    const controller = new AbortController();
    let response: Response | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const operation = async (): Promise<ProviderResponse> => {
      response = await this.#request(body, requestId, controller.signal);
      return readCompletion(
        response,
        task,
        this.#config.responseFormat !== "json_object",
        controller.signal,
        this.#config.apiKey,
        this.#config.apiProtocol === "responses"
      );
    };
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () => {
              controller.abort();
              cancelBody(response);
              reject(new ProviderError("provider_timeout", false, true));
            },
            Math.max(1, Math.min(timeoutMs, this.#config.timeoutMs ?? 15_000))
          );
        }),
      ]);
    } finally {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
    }
  }
}
