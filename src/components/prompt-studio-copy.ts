import type { Mode, Profile, Slot } from "@/lib/prompt-engine/types";

export const PROMPT_MODES: readonly Mode[] = [
  "generate",
  "refine",
  "edit",
  "organize",
];
export const MODE_LABELS: Record<Mode, string> = {
  edit: "局部修改",
  generate: "一句话生成",
  organize: "标签整理",
  refine: "润色提示词",
};
export const MODE_NOTES: Record<Mode, string> = {
  edit: "以当前选中的候选为基础，只修改指定栏位。",
  generate: "写下画面构想，生成多个可编辑的提示词候选。",
  organize: "在浏览器本地整理标签，不调用文本模型。",
  refine: "保留现有描述的核心意思，再按目标生图模型润色。",
};
export const INPUT_LABELS: Record<Mode, string> = {
  edit: "修改说明",
  generate: "画面构想",
  organize: "原始提示词或标签",
  refine: "现有提示词",
};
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
export const DIALECT_LABELS: Record<Profile["dialect"], string> = {
  "anime-prose": "插画描述",
  "generic-prose": "通用描述",
  "qwen-prose": "自然语言",
  "realistic-prose": "写实描述",
};
export const MODE_EXAMPLES: Record<Mode, string> = {
  edit: "把场景改为清晨的海边码头",
  generate: "一只橘猫在下雨的街角看倒影",
  organize: "red fox, mountain, red_fox, snow, pine trees",
  refine: "A red fox crossing a snowy forest, low angle, soft morning light.",
};
