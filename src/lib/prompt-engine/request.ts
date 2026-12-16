import { isRecord, validateDraft } from "./intent.ts";
import { MAX_PROMPT_LENGTH, PROFILES } from "./profiles.ts";
import {
  type EngineRequest,
  type Mode,
  type PromptContext,
  type PromptDraft,
  SLOTS,
  type Slot,
} from "./types.ts";

export class RequestError extends Error {
  readonly code = "invalid_request";
  constructor() {
    super("请求格式不正确，请检查描述、模型和修改范围。");
    this.name = "RequestError";
  }
}
const MODES: readonly Mode[] = ["generate", "refine", "edit", "organize"];
const CONTEXT_KEYS = [
  "history",
  "characters",
  "styles",
  "instructions",
] as const;
const REQUEST_KEYS = [
  "input",
  "mode",
  "modelId",
  "count",
  "base",
  "editSlots",
  "context",
];

export function requestTexts(request: EngineRequest): string[] {
  const baseSlots = request.base ? Object.values(request.base.slots) : [];
  return [
    request.input,
    ...baseSlots,
    ...Object.values(request.context ?? {}).flat(),
  ];
}
function isMode(value: unknown): value is Mode {
  return MODES.some((mode) => mode === value);
}
function isSlot(value: unknown): value is Slot {
  return SLOTS.some((slot) => slot === value);
}
function contextOf(value: unknown): PromptContext | undefined {
  if (value === undefined) {
    return;
  }
  if (
    !(
      isRecord(value) &&
      Object.keys(value).every((key) =>
        CONTEXT_KEYS.some((allowed) => key === allowed)
      )
    )
  ) {
    throw new RequestError();
  }
  const context: PromptContext = {};
  for (const key of CONTEXT_KEYS) {
    const items: unknown = value[key];
    if (items === undefined) {
      continue;
    }
    if (!Array.isArray(items) || items.length > 8) {
      throw new RequestError();
    }
    const texts = items.filter(
      (item: unknown): item is string =>
        typeof item === "string" &&
        Boolean(item.trim()) &&
        item.length <= MAX_PROMPT_LENGTH
    );
    if (texts.length !== items.length) {
      throw new RequestError();
    }
    context[key] = texts;
  }
  return context;
}
function baseOf(value: unknown): PromptDraft | undefined {
  if (value === undefined) {
    return;
  }
  try {
    return validateDraft(value);
  } catch {
    // biome-ignore lint/style/useErrorCause: Do not retain untrusted input in public boundary errors.
    throw new RequestError();
  }
}
function editsOf(value: unknown): Slot[] | undefined {
  if (value === undefined) {
    return;
  }
  if (!(Array.isArray(value) && value.length) || value.length > SLOTS.length) {
    throw new RequestError();
  }
  const slots = value.filter(isSlot);
  if (slots.length !== value.length) {
    throw new RequestError();
  }
  return [...new Set(slots)];
}
function countOf(value: unknown, mode: Mode): number {
  const count = value ?? 1;
  if (
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 3 ||
    ((mode === "edit" || mode === "organize") && count !== 1)
  ) {
    throw new RequestError();
  }
  return count;
}
/** Strict allowlist: no client prices, provider options, messages, or audit overrides. */
export function parseEngineRequest(value: unknown): EngineRequest {
  if (
    !(
      isRecord(value) &&
      Object.keys(value).every((key) => REQUEST_KEYS.includes(key))
    )
  ) {
    throw new RequestError();
  }
  const { input, mode, modelId } = value;
  if (
    typeof input !== "string" ||
    !input.trim() ||
    input.length > MAX_PROMPT_LENGTH ||
    !isMode(mode) ||
    typeof modelId !== "string" ||
    !PROFILES.some((profile) => profile.id === modelId)
  ) {
    throw new RequestError();
  }
  const base = baseOf(value.base);
  const editSlots = editsOf(value.editSlots);
  const context = contextOf(value.context);
  if (
    (mode === "edit" &&
      !(base && Object.keys(base.slots).length && editSlots)) ||
    (mode !== "edit" && editSlots !== undefined) ||
    (mode === "organize" && base !== undefined)
  ) {
    throw new RequestError();
  }
  const request: EngineRequest = {
    count: countOf(value.count, mode),
    input,
    mode,
    modelId,
    ...(base ? { base } : {}),
    ...(editSlots ? { editSlots } : {}),
    ...(context ? { context } : {}),
  };
  if (
    requestTexts(request).reduce((sum, text) => sum + text.length, 0) > 12_000
  ) {
    throw new RequestError();
  }
  return request;
}
export async function fingerprint(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    ""
  );
}
export function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) {
      freezeDeep(item);
    }
    Object.freeze(value);
  }
  return value;
}
