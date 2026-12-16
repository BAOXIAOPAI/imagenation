export const SLOTS = [
  "subject",
  "action",
  "setting",
  "composition",
  "appearance",
  "lighting",
  "style",
  "details",
] as const;
export type Slot = (typeof SLOTS)[number];
export type Slots = Partial<Record<Slot, string>>;
export type Dialect =
  | "qwen-prose"
  | "anime-prose"
  | "realistic-prose"
  | "generic-prose";
export type Mode = "generate" | "refine" | "edit" | "organize";

export interface PromptDraft {
  slots: Slots;
}

export interface Profile {
  dialect: Dialect;
  id: string;
  label: string;
}

export interface Candidate {
  draft: PromptDraft;
  id: string;
  positive: string;
  title: string;
  warnings: string[];
}

export interface PromptContext {
  characters?: string[];
  history?: string[];
  instructions?: string[];
  styles?: string[];
}

export interface EngineRequest {
  base?: PromptDraft;
  context?: PromptContext;
  count?: number;
  editSlots?: Slot[];
  input: string;
  mode: Mode;
  modelId: string;
}

export interface Usage {
  cachedInputTokens?: number;
  estimated?: boolean;
  inputTokens: number;
  outputTokens: number;
}

export interface EngineResult {
  candidates: Candidate[];
  profile: Profile;
  usage?: Usage;
}
