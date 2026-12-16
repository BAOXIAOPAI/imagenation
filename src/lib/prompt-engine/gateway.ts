import {
  type ApprovedCompletion,
  approveCompletion,
  ContentError,
  reviewTexts,
} from "./approval.ts";
import {
  BillingError,
  type BillingReceipt,
  PrototypeBilling,
} from "./billing.ts";
import { PromptEngine } from "./index.ts";
import type { ProviderTask } from "./intent.ts";
import { MockProvider } from "./mock.ts";
import {
  LocalTextModerator,
  RULE_VERSION,
  type TextModerator,
} from "./moderation.ts";
import {
  type CompatibleConfig,
  OpenAICompatibleProvider,
  ProviderError,
} from "./openai-compatible.ts";
import { type ProviderResponse, providerMessages } from "./provider.ts";
import {
  fingerprint,
  freezeDeep,
  parseEngineRequest,
  RequestError,
  requestTexts,
} from "./request.ts";
import type { EngineRequest, EngineResult, Usage } from "./types.ts";

export class GatewayError extends Error {
  readonly code: "idempotency_conflict" | "gateway_busy" | "prompt_failed";
  constructor(
    code: "idempotency_conflict" | "gateway_busy" | "prompt_failed",
    message: string
  ) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
  }
}
export interface GatewayAudit {
  attempts: number;
  decision: "allow" | "block" | "review" | "error";
  elapsedMs: number;
  inputCharacters: number;
  provider: "mock" | "openai-compatible";
  providerElapsedMs: number;
  requestId: string;
  ruleVersion: string;
  usage?: Usage;
}
export interface GatewayResult {
  gateway: {
    requestId: string;
    moderation: "allow";
    ruleVersion: string;
    elapsedMs: number;
    providerElapsedMs: number;
    attempts: number;
    provider: "mock" | "openai-compatible";
    usage?: Usage;
    billing: BillingReceipt;
  };
  result: EngineResult;
}
export interface GatewayOptions {
  audit?: (entry: GatewayAudit) => void;
  billing?: PrototypeBilling;
  compatible?: CompatibleConfig;
  fetcher?: typeof fetch;
  maxRetries?: number;
  moderator?: TextModerator;
  retryDelayMs?: number;
}
interface Job {
  done: boolean;
  expires: number;
  fingerprint: string;
  promise: Promise<GatewayResult>;
}
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/iu;
function addUsage(
  left: Usage | undefined,
  right: Usage | undefined
): Usage | undefined {
  if (!right) {
    return left;
  }
  if (!left) {
    return {
      ...right,
      cachedInputTokens: right.cachedInputTokens ?? 0,
    };
  }
  return {
    cachedInputTokens:
      (left.cachedInputTokens ?? 0) + (right.cachedInputTokens ?? 0),
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    ...(left.estimated || right.estimated ? { estimated: true } : {}),
  };
}
function retryDelay(
  error: ProviderError,
  retry: number,
  deadline: number,
  options: GatewayOptions
): number | undefined {
  const delay = Math.max(
    error.retryAfterMs,
    (options.retryDelayMs ?? 100) * 2 ** retry
  );
  if (
    !error.retryable ||
    retry >= (options.maxRetries ?? 1) ||
    performance.now() + delay >= deadline
  ) {
    return;
  }
  return delay;
}
export class PromptGateway {
  readonly provider: "mock" | "openai-compatible";
  readonly billing: PrototypeBilling;
  readonly #moderator: TextModerator;
  readonly #compatible?: OpenAICompatibleProvider;
  readonly #mock = new MockProvider();
  readonly #jobs = new Map<string, Job>();
  readonly #active = new Map<string, number>();
  readonly #options: GatewayOptions;
  constructor(options: GatewayOptions = {}) {
    if (typeof window !== "undefined") {
      throw new Error("服务配置仅供服务端使用。");
    }
    if (
      !Number.isInteger(options.maxRetries ?? 1) ||
      (options.maxRetries ?? 1) < 0 ||
      (options.maxRetries ?? 1) > 2 ||
      !Number.isInteger(options.retryDelayMs ?? 100) ||
      (options.retryDelayMs ?? 100) < 0 ||
      (options.retryDelayMs ?? 100) > 2000
    ) {
      throw new Error("提示词服务的配置不正确。");
    }
    this.#options = {
      ...options,
      compatible: options.compatible ? { ...options.compatible } : undefined,
    };
    this.provider = options.compatible ? "openai-compatible" : "mock";
    this.#compatible = options.compatible
      ? new OpenAICompatibleProvider(options.compatible, options.fetcher)
      : undefined;
    this.#moderator = options.moderator ?? new LocalTextModerator();
    this.billing = options.billing ?? new PrototypeBilling();
  }
  async run(
    userId: string,
    requestId: string,
    raw: unknown
  ): Promise<GatewayResult> {
    if (!(UUID.test(requestId) && userId) || userId.length > 160) {
      throw new RequestError();
    }
    // Parse/copy synchronously before the first await. Caller mutation cannot change dispatch.
    const request = freezeDeep(parseEngineRequest(raw));
    const hash = await fingerprint(request);
    const key = JSON.stringify([userId, requestId]);
    for (const [id, job] of this.#jobs) {
      if (job.done && job.expires < Date.now()) {
        this.#jobs.delete(id);
      }
    }
    const previous = this.#jobs.get(key);
    if (previous) {
      if (previous.fingerprint !== hash) {
        throw new GatewayError(
          "idempotency_conflict",
          "此请求编号已用于其他内容，请重新提交。"
        );
      }
      return structuredClone(await previous.promise);
    }
    if (this.billing.hasRequest(userId, requestId)) {
      throw new GatewayError(
        "idempotency_conflict",
        "此请求的回放期限已结束，请使用新的请求编号。 "
      );
    }
    if (this.#jobs.size >= 200) {
      throw new GatewayError("gateway_busy", "提示词服务繁忙，请稍后重试。");
    }
    const promise = this.#execute(userId, requestId, hash, request);
    const job: Job = {
      done: false,
      expires: Date.now() + 15 * 60_000,
      fingerprint: hash,
      promise,
    };
    this.#jobs.set(key, job);
    promise.then(
      () => {
        job.done = true;
      },
      () => {
        job.done = true;
      }
    );
    return structuredClone(await promise);
  }
  #prepare(task: ProviderTask): string {
    return this.#compatible
      ? this.#compatible.prepare(task)
      : JSON.stringify({ messages: providerMessages(task) });
  }
  #dispatch(
    approval: ApprovedCompletion,
    task: ProviderTask,
    requestId: string,
    remaining: number,
    timing: { providerElapsedMs: number }
  ): Promise<ProviderResponse> {
    const start = performance.now();
    const call = this.#compatible
      ? this.#compatible.complete(approval, requestId, remaining)
      : this.#mock.complete(task);
    return call.finally(() => {
      timing.providerElapsedMs += performance.now() - start;
    });
  }
  async #execute(
    userId: string,
    requestId: string,
    hash: string,
    request: EngineRequest
  ): Promise<GatewayResult> {
    const start = performance.now();
    const inputCharacters = requestTexts(request).reduce(
      (sum, text) => sum + text.length,
      0
    );
    let reservation: string | undefined;
    let attempts = 0;
    const timing = { providerElapsedMs: 0 };
    let usage: Usage | undefined;
    let supplierCostUnknown = false;
    let active = false;
    let decision: GatewayAudit["decision"] = "allow";
    try {
      await reviewTexts(requestTexts(request), this.#moderator);
      if ((this.#active.get(userId) ?? 0) >= 2) {
        throw new GatewayError(
          "gateway_busy",
          "已有提示词任务处理中，请稍后重试。"
        );
      }
      this.#active.set(userId, (this.#active.get(userId) ?? 0) + 1);
      active = true;
      const reserve = () => {
        reservation ??= this.billing.reserve({
          count: request.count ?? 1,
          feature: request.mode,
          fingerprint: hash,
          requestId,
          userId,
        }).id;
        return reservation;
      };
      if (request.mode === "organize") {
        reserve();
      }
      const dispatchId = await fingerprint([userId, requestId]);
      const engine = new PromptEngine({
        complete: (rawTask) => {
          const task = freezeDeep(structuredClone(rawTask));
          const deadline =
            performance.now() + (this.#options.compatible?.timeoutMs ?? 15_000);
          const attempt = async (retry: number): Promise<ProviderResponse> => {
            // Construct once per attempt. Actual fetch receives this exact approved string.
            const body = this.#prepare(task);
            const approval = await approveCompletion(
              task,
              body,
              this.#moderator
            );
            reserve();
            const remaining = deadline - performance.now();
            if (remaining <= 0) {
              throw new ProviderError("provider_timeout", false, attempts > 0);
            }
            try {
              attempts += 1;
              const response = await this.#dispatch(
                approval,
                task,
                dispatchId,
                remaining,
                timing
              );
              usage = addUsage(usage, response.usage);
              if (!response.usage && this.#compatible) {
                supplierCostUnknown = true;
              }
              return response;
            } catch (error) {
              if (!(error instanceof ProviderError)) {
                throw error;
              }
              usage = addUsage(usage, error.usage);
              supplierCostUnknown ||= error.supplierCostUnknown;
              const delay = retryDelay(error, retry, deadline, this.#options);
              if (delay === undefined) {
                throw error;
              }
              await new Promise((resolve) => setTimeout(resolve, delay));
              return attempt(retry + 1);
            }
          };
          return attempt(0);
        },
      });
      const result = await engine.run(request);
      // A safe request does not guarantee safe provider output. Check every
      // rendered candidate before making it visible to the caller.
      await Promise.all(
        result.candidates.map(({ draft, positive }) =>
          reviewTexts(
            [positive, ...Object.values(draft.slots)],
            this.#moderator
          )
        )
      );
      const billing = this.billing.settle(reservation ?? reserve(), usage, {
        supplierCostUnknown,
      });
      return {
        gateway: {
          attempts,
          billing,
          elapsedMs: Math.round(performance.now() - start),
          moderation: "allow",
          provider: this.provider,
          providerElapsedMs: Math.round(timing.providerElapsedMs),
          requestId,
          ruleVersion: RULE_VERSION,
          usage,
        },
        result,
      };
    } catch (error) {
      if (error instanceof ContentError) {
        ({ decision } = error);
      } else {
        decision = "error";
      }
      if (reservation) {
        this.billing.release(reservation, { supplierCostUnknown, usage });
      }
      if (
        error instanceof ContentError ||
        error instanceof ProviderError ||
        error instanceof BillingError ||
        error instanceof RequestError ||
        error instanceof GatewayError
      ) {
        throw error;
      }
      // biome-ignore lint/style/useErrorCause: Never retain untrusted provider text in an exception cause.
      throw new GatewayError(
        "prompt_failed",
        "提示词处理未完成，本次不扣积分，请修改描述或稍后重试。"
      );
    } finally {
      if (active) {
        const remaining = (this.#active.get(userId) ?? 1) - 1;
        if (remaining) {
          this.#active.set(userId, remaining);
        } else {
          this.#active.delete(userId);
        }
      }
      const audit: GatewayAudit = {
        attempts,
        decision,
        elapsedMs: Math.round(performance.now() - start),
        inputCharacters,
        provider: this.provider,
        providerElapsedMs: Math.round(timing.providerElapsedMs),
        requestId,
        ruleVersion: RULE_VERSION,
        ...(usage ? { usage } : {}),
      };
      try {
        this.#options.audit?.(structuredClone(audit));
      } catch {
        console.warn("prompt_audit_unavailable");
      }
    }
  }
}
