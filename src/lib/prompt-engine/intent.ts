import { MAX_PROMPT_LENGTH } from "./profiles.ts";
import {
  type EngineRequest,
  type Profile,
  type PromptContext,
  type PromptDraft,
  SLOTS,
  type Slot,
} from "./types.ts";

export const SLOT_LABELS: Record<Slot, string> = {
  action: "动作",
  appearance: "外观",
  composition: "构图",
  details: "细节",
  lighting: "光线",
  setting: "场景",
  style: "画风",
  subject: "主体",
};

export const VARIANT_AXES = ["best_fit", "composition", "lighting"] as const;
export type Axis = (typeof VARIANT_AXES)[number];

export interface ProviderTask {
  axes: readonly Axis[];
  context?: PromptContext;
  editable: readonly Slot[];
  locked: PromptDraft;
  mode: Exclude<EngineRequest["mode"], "organize">;
  profile: Profile;
  source: string;
}

const LINE_BREAK = /\r?\n/u;
const EXPLICIT_SLOT = /^\s*([^:：]+)[:：]\s*(.+)$/u;

export function parseExplicitSlots(text: string): PromptDraft | undefined {
  const fields = text.split(LINE_BREAK).filter((line) => line.trim());
  const slots: PromptDraft["slots"] = {};
  for (const line of fields) {
    const pair = EXPLICIT_SLOT.exec(line);
    if (!pair) {
      return;
    }
    const name = pair[1].trim().toLowerCase();
    const slot = SLOTS.find((key) => key === name || SLOT_LABELS[key] === name);
    if (!slot || slots[slot] || !pair[2].trim()) {
      return;
    }
    slots[slot] = pair[2].trim();
  }
  return Object.keys(slots).length ? { slots } : undefined;
}

export function validateDraft(
  value: unknown,
  limit = MAX_PROMPT_LENGTH
): PromptDraft {
  if (
    !(
      isRecord(value) &&
      isRecord(value.slots) &&
      Object.keys(value).every((key) => key === "slots")
    )
  ) {
    throw new Error("提示词结构不正确。");
  }
  const slots: PromptDraft["slots"] = {};
  for (const [key, text] of Object.entries(value.slots)) {
    const slot = SLOTS.find((name) => name === key);
    if (
      !slot ||
      typeof text !== "string" ||
      !text.trim() ||
      text.length > limit
    ) {
      throw new Error("提示词包含未知栏位、空值或超长内容。");
    }
    slots[slot] = text;
  }
  return { slots };
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function planTask(
  request: EngineRequest & { mode: ProviderTask["mode"] },
  profile: Profile,
  count: number
): ProviderTask {
  const explicit = parseExplicitSlots(request.input);
  if (request.mode === "edit") {
    const editable = request.editSlots;
    if (
      !(
        request.base &&
        Object.values(request.base.slots).some((slot) => slot.trim()) &&
        Array.isArray(editable) &&
        editable.length
      ) ||
      editable.some((slot) => !SLOTS.includes(slot))
    ) {
      throw new Error("局部修改需要已选的候选和至少一个有效栏位。");
    }
    return {
      axes: ["best_fit"],
      context: request.context,
      editable: [...new Set(editable)],
      locked: request.base,
      mode: "edit",
      profile,
      source: request.input,
    };
  }

  // Free-form pasted text has no reliable field boundaries. Preserve it as a
  // literal block. Splitting it into editable fields is an explicit operation.
  const locked =
    request.base ??
    explicit ??
    (request.mode === "refine"
      ? { slots: { subject: request.input } }
      : { slots: {} });
  return {
    axes: VARIANT_AXES.slice(0, count),
    context: request.context,
    editable: SLOTS.filter((slot) => locked.slots[slot] === undefined),
    locked,
    mode: request.mode,
    profile,
    source: request.input,
  };
}
