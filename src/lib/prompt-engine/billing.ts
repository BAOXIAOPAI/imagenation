import { estimateTextCostMicros, type TextRate } from "./pricing.ts";
import type { Mode, Usage } from "./types.ts";

/** Server-owned policy. Tuple positions quote one, two, and three candidates. */
export interface BillingPolicy {
  prices: Partial<Record<Mode, readonly [number, number, number]>>;
  tokenRates?: TextRate;
  version: string;
}

export type BillingErrorCode =
  | "billing_idempotency_conflict"
  | "billing_insufficient_credits"
  | "billing_invalid_request"
  | "billing_pricing_unavailable";

const MESSAGES: Record<BillingErrorCode, string> = {
  billing_idempotency_conflict: "此请求编号已用于其他内容，请重新提交。",
  billing_insufficient_credits: "提示词优化积分不足。",
  billing_invalid_request: "提示词计费请求无效。",
  billing_pricing_unavailable: "此功能尚未配置积分价格。",
};

export class BillingError extends Error {
  readonly code: BillingErrorCode;

  constructor(code: BillingErrorCode) {
    super(MESSAGES[code]);
    this.name = "BillingError";
    this.code = code;
  }
}

export interface ReservationInput {
  count: number;
  feature: Mode;
  fingerprint: string;
  requestId: string;
  userId: string;
}

export interface BillingReservation {
  credits: number;
  id: string;
  pricingVersion: string;
  state: "reserved" | "free" | "settled" | "released";
}

export interface BillingReceipt {
  costEstimated?: boolean;
  costMicros?: number;
  credits: number;
  pricingVersion: string;
  state: "free" | "settled" | "released";
  supplierCostUnknown?: boolean;
  usage?: Usage;
}

interface StoredReservation {
  feature: Mode;
  fingerprint: string;
  quote: BillingReservation;
  rates?: TextRate;
  receipt?: BillingReceipt;
  requestedCount: number;
  userId: string;
}

const FEATURES: readonly Mode[] = ["generate", "refine", "edit", "organize"];
const FINGERPRINT = /^[a-f\d]{64}$/iu;
const VERSION = /^[\w.-]{1,80}$/u;

function creditInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function copyPolicy(policy: BillingPolicy): BillingPolicy {
  if (
    !VERSION.test(policy.version) ||
    Object.keys(policy.prices).some(
      (feature) => !FEATURES.includes(feature as Mode)
    )
  ) {
    throw new BillingError("billing_invalid_request");
  }
  const prices: BillingPolicy["prices"] = {};
  for (const feature of FEATURES) {
    const quote = policy.prices[feature];
    if (!quote) {
      continue;
    }
    if (
      quote.length !== 3 ||
      quote.some((credits) => !creditInteger(credits)) ||
      (feature === "organize" && quote.some((credits) => credits !== 0))
    ) {
      throw new BillingError("billing_invalid_request");
    }
    prices[feature] = [...quote];
  }
  const tokenRates = policy.tokenRates ? { ...policy.tokenRates } : undefined;
  if (tokenRates) {
    // Validate integer rates using the same cost function used at settlement.
    estimateTextCostMicros({ inputTokens: 0, outputTokens: 0 }, tokenRates);
  }
  return { prices, tokenRates, version: policy.version };
}

function validateUsage(usage: Usage | undefined): Usage | undefined {
  if (!usage) {
    return;
  }
  const cached = usage.cachedInputTokens ?? 0;
  if (
    !(
      creditInteger(usage.inputTokens) &&
      creditInteger(usage.outputTokens) &&
      creditInteger(cached)
    ) ||
    cached > usage.inputTokens ||
    (usage.estimated !== undefined && typeof usage.estimated !== "boolean")
  ) {
    throw new BillingError("billing_invalid_request");
  }
  return { ...usage };
}

function copyReceipt(receipt: BillingReceipt): BillingReceipt {
  return {
    ...receipt,
    ...(receipt.usage ? { usage: { ...receipt.usage } } : {}),
  };
}

/**
 * One-isolate, in-memory prototype only. No production balance or storage access.
 * All mutations are synchronous, so a reservation completes before another
 * async gateway continuation can reserve against the same spendable balance.
 * The gateway must moderate before reserve and coalesce in-flight provider work.
 */
export class PrototypeBilling {
  private readonly balances = new Map<string, number>();
  private readonly ids = new Map<string, string>();
  private readonly reservations = new Map<string, StoredReservation>();
  private readonly policyVersions = new Set<string>();
  private policy?: BillingPolicy;

  constructor(policy?: BillingPolicy) {
    if (policy) {
      this.policy = copyPolicy(policy);
      this.policyVersions.add(policy.version);
    }
  }

  get configured(): boolean {
    return this.policy !== undefined;
  }

  /** Trusted operator API; never take this object from a browser request. */
  setPolicy(policy: BillingPolicy): void {
    const next = copyPolicy(policy);
    if (this.policyVersions.has(next.version)) {
      throw new BillingError("billing_invalid_request");
    }
    this.policy = next;
    this.policyVersions.add(next.version);
  }

  /** Local test/demo funding only. This is not exposed by the HTTP handler. */
  setBalance(userId: string, credits: number): void {
    if (!(userId && creditInteger(credits))) {
      throw new BillingError("billing_invalid_request");
    }
    this.balances.set(userId, credits);
  }

  getBalance(userId: string): number {
    return this.balances.get(userId) ?? 0;
  }

  /** Preserve a spent/free/released key after a gateway response cache expires. */
  hasRequest(userId: string, requestId: string): boolean {
    return this.ids.has(JSON.stringify([userId, requestId]));
  }

  reserve(input: ReservationInput): BillingReservation {
    if (
      !input.userId ||
      input.userId.length > 200 ||
      !input.requestId ||
      input.requestId.length > 200 ||
      !FINGERPRINT.test(input.fingerprint) ||
      !FEATURES.includes(input.feature) ||
      !Number.isInteger(input.count) ||
      input.count < 1 ||
      input.count > 3 ||
      ((input.feature === "edit" || input.feature === "organize") &&
        input.count !== 1)
    ) {
      throw new BillingError("billing_invalid_request");
    }
    const key = JSON.stringify([input.userId, input.requestId]);
    const priorId = this.ids.get(key);
    const prior = priorId ? this.reservations.get(priorId) : undefined;
    if (prior) {
      if (
        prior.fingerprint !== input.fingerprint ||
        prior.feature !== input.feature ||
        prior.requestedCount !== input.count
      ) {
        throw new BillingError("billing_idempotency_conflict");
      }
      return { ...prior.quote };
    }
    const price = this.policy?.prices[input.feature];
    if (this.policy && input.feature !== "organize" && !price) {
      throw new BillingError("billing_pricing_unavailable");
    }
    const credits =
      input.feature === "organize" ? 0 : (price?.[input.count - 1] ?? 0);
    const balance = this.getBalance(input.userId);
    if (balance < credits) {
      throw new BillingError("billing_insufficient_credits");
    }
    const id = crypto.randomUUID();
    // Unconfigured local BYOK/Mock runs have no platform pricing version.
    // biome-ignore lint/suspicious/noUnnecessaryConditions: The prototype intentionally supports an unconfigured free mode.
    const pricingVersion = this.policy?.version ?? "unconfigured";
    const quote: BillingReservation = {
      credits,
      id,
      pricingVersion,
      state: credits === 0 ? "free" : "reserved",
    };
    this.balances.set(input.userId, balance - credits);
    this.ids.set(key, id);
    this.reservations.set(id, {
      feature: input.feature,
      fingerprint: input.fingerprint,
      quote,
      rates: this.policy?.tokenRates
        ? { ...this.policy.tokenRates }
        : undefined,
      requestedCount: input.count,
      userId: input.userId,
    });
    return { ...quote };
  }

  settle(
    id: string,
    usage?: Usage,
    options: { supplierCostUnknown?: boolean } = {}
  ): BillingReceipt {
    const stored = this.require(id);
    if (stored.receipt) {
      return copyReceipt(stored.receipt);
    }
    const receipt = this.receipt(stored, usage);
    receipt.supplierCostUnknown =
      receipt.supplierCostUnknown || options.supplierCostUnknown === true;
    receipt.state = stored.quote.credits === 0 ? "free" : "settled";
    stored.receipt = receipt;
    stored.quote.state = receipt.state;
    return copyReceipt(receipt);
  }

  release(
    id: string,
    options: { supplierCostUnknown?: boolean; usage?: Usage } = {}
  ): BillingReceipt {
    const stored = this.require(id);
    if (stored.receipt) {
      return copyReceipt(stored.receipt);
    }
    let receipt: BillingReceipt;
    try {
      receipt = this.receipt(stored, options.usage);
    } catch {
      // Optional upstream accounting must never prevent a user refund. Omit
      // invalid usage/cost rather than presenting unknown supplier cost as zero.
      receipt = {
        credits: stored.quote.credits,
        pricingVersion: stored.quote.pricingVersion,
        state: "released",
        supplierCostUnknown: true,
      };
    }
    receipt.state = "released";
    receipt.credits = 0;
    receipt.supplierCostUnknown =
      receipt.supplierCostUnknown || (options.supplierCostUnknown ?? true);
    const refunded = this.getBalance(stored.userId) + stored.quote.credits;
    if (!creditInteger(refunded)) {
      throw new BillingError("billing_invalid_request");
    }
    this.balances.set(stored.userId, refunded);
    stored.receipt = receipt;
    stored.quote.state = "released";
    return copyReceipt(receipt);
  }

  private require(id: string): StoredReservation {
    const stored = this.reservations.get(id);
    if (!stored) {
      throw new BillingError("billing_invalid_request");
    }
    return stored;
  }

  private receipt(stored: StoredReservation, usage?: Usage): BillingReceipt {
    const validated = validateUsage(usage);
    const measured = validated && !validated.estimated;
    return {
      credits: stored.quote.credits,
      pricingVersion: stored.quote.pricingVersion,
      state: "free",
      supplierCostUnknown: !(measured && stored.rates),
      ...(validated ? { usage: validated } : {}),
      ...(validated && stored.rates
        ? {
            costEstimated: validated.estimated ?? false,
            costMicros: estimateTextCostMicros(validated, stored.rates),
          }
        : {}),
    };
  }
}
