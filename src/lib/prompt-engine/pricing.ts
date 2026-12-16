import type { Usage } from "./types.ts";

/** All prices use the same currency, in millionths of a unit per million tokens. */
export interface TextRate {
  cachedInputMicrosPerMillion?: number;
  inputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
}

export function estimateTextCostMicros(usage: Usage, rates: TextRate): number {
  const cached = usage.cachedInputTokens ?? 0;
  const cacheRate =
    rates.cachedInputMicrosPerMillion ?? rates.inputMicrosPerMillion;
  const numbers = [
    usage.inputTokens,
    usage.outputTokens,
    cached,
    rates.inputMicrosPerMillion,
    cacheRate,
    rates.outputMicrosPerMillion,
  ];
  if (
    numbers.some((value) => !Number.isSafeInteger(value) || value < 0) ||
    cached > usage.inputTokens
  ) {
    throw new RangeError("Invalid usage or rate");
  }
  const perMillion =
    BigInt(usage.inputTokens - cached) * BigInt(rates.inputMicrosPerMillion) +
    BigInt(cached) * BigInt(cacheRate) +
    BigInt(usage.outputTokens) * BigInt(rates.outputMicrosPerMillion);
  const rounded = (perMillion + 999_999n) / 1_000_000n;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Cost exceeds safe range");
  }
  return Number(rounded);
}
