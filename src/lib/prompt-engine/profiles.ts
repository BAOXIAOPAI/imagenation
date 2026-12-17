import { GENERATION_STYLES } from "../generation-styles.ts";
import { type Profile, type PromptDraft, SLOTS } from "./types.ts";

export const MAX_PROMPT_LENGTH = 2000;

const STYLE_DIALECTS: Record<
  (typeof GENERATION_STYLES)[number]["id"],
  Profile["dialect"]
> = {
  anima: "anime-prose",
  h3img: "generic-prose",
  mengyi: "generic-prose",
  moss: "anime-prose",
  qwen21: "qwen-prose",
  recipe_a: "realistic-prose",
  recipe_b: "anime-prose",
  recipe_c: "anime-prose",
};

export const PROFILES: readonly Profile[] = GENERATION_STYLES.map(
  ({ id, label }) => ({ dialect: STYLE_DIALECTS[id], id, label })
);

export const DIALECT_GUIDES: Record<Profile["dialect"], string> = {
  "anime-prose":
    "Use natural language by default. Prefer readable silhouette, shape, line, light, and color choices to speculative Danbooru or weight syntax. Respect existing instructions.",
  "generic-prose":
    "Use concise natural language and avoid undocumented model-specific syntax.",
  "qwen-prose":
    "Use fluent natural language in the user's language. Keep a clear subject-action-setting relationship, describe spatial arrangement and lighting concretely, and retain quoted visible text verbatim.",
  "realistic-prose":
    "Use natural language. Highlight observable framing, material, and lighting where helpful. Never invent brand, lens, or camera metadata.",
};

const SENTENCE_END = /[。！？.!?]$/u;
const CJK_SENTENCE_END = /[。！？]$/u;
const HAN = /\p{Script=Han}/u;

function positiveProse(slots: string[]): string {
  return slots
    .map((slot) =>
      SENTENCE_END.test(slot) ? slot : slot + (HAN.test(slot) ? "。" : ".")
    )
    .reduce(
      (text, line) =>
        text + (text && !CJK_SENTENCE_END.test(text) ? " " : "") + line,
      ""
    );
}

export function renderDraft(draft: PromptDraft, _profile: Profile) {
  const slots = SLOTS.flatMap((slot) =>
    draft.slots[slot] ? [draft.slots[slot]] : []
  );
  return { positive: positiveProse(slots), warnings: [] };
}
