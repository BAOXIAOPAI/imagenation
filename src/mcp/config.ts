import type { Env, GroupConfig, KeyConfig } from "./types.ts";
import { ApiError, isRecord } from "./types.ts";

const IDENTIFIER_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

const identifier = (value: unknown): value is string =>
  typeof value === "string" && IDENTIFIER_PATTERN.test(value);
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0;
const bounded = (value: unknown, maximum: number): value is number =>
  positive(value) && value <= maximum;
export function configuration(env: Env): {
  keys: KeyConfig[];
  groups: GroupConfig[];
} {
  const keys: unknown = JSON.parse(env.KEY_CONFIG);
  const groups: unknown = JSON.parse(env.GROUP_CONFIG);
  if (
    !Array.isArray(keys) ||
    keys.length < 1 ||
    keys.length > 5 ||
    !Array.isArray(groups) ||
    !groups.length ||
    groups.length > 5
  ) {
    throw new ApiError(503, "configuration_error");
  }
  for (const group of groups) {
    if (
      !(
        isRecord(group) &&
        identifier(group.id) &&
        bounded(group.concurrency, 5) &&
        bounded(group.callIntervalMs, 5000) &&
        bounded(group.submitIntervalMs, 86_400_000)
      )
    ) {
      throw new ApiError(503, "configuration_error");
    }
  }
  for (const key of keys) {
    if (
      !(isRecord(key) && identifier(key.id)) ||
      typeof key.name !== "string" ||
      key.name.length > 60 ||
      !identifier(key.endpointRef) ||
      !identifier(key.secretRef) ||
      !identifier(key.imageHostsRef) ||
      !identifier(key.groupId) ||
      !bounded(key.concurrency, 5) ||
      !bounded(key.callIntervalMs, 5000) ||
      !bounded(key.submitIntervalMs, 86_400_000) ||
      !groups.some((group) => group.id === key.groupId)
    ) {
      throw new ApiError(503, "configuration_error");
    }
  }
  if (
    new Set(keys.map((k) => k.id)).size !== keys.length ||
    new Set(groups.map((g) => g.id)).size !== groups.length
  ) {
    throw new ApiError(503, "configuration_error");
  }
  return { groups: groups as GroupConfig[], keys: keys as KeyConfig[] };
}
