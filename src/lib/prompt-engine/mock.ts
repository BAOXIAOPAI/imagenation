import { type Axis, type ProviderTask, parseExplicitSlots } from "./intent.ts";
import { type PromptProvider, providerMessages } from "./provider.ts";
import type { Slot, Slots } from "./types.ts";

type Triple = readonly [string, string, string];

const SENTENCE_END = /[。！]$/u;
const HAN = /\p{Script=Han}/u;
const LIGHTING_CUE =
  /光|日出|正午|深夜|闪电|\b(light|lighting|neon|night|sunrise|sunset|shadow|noon)\b/iu;
const FRAMING_CUE =
  /特写|俯拍|仰拍|远景|全景|对称|分割画面|构图|\b(close.up|wide shot|overhead|symmetr\w*|framing)\b/iu;

const compositions = {
  en: [
    "Separate the subject from the background and draw attention to the main action",
    "Use foreground framing with room around the subject",
    "Guide the eye diagonally through distinct foreground and background layers",
  ],
  zh: [
    "主体与背景分层，视线集中在主要动作上",
    "以近处景物框住画面，上下保留余量",
    "沿画面斜线组织视线，拉开前后层次",
  ],
} satisfies Record<string, Triple>;

const lighting = {
  en: [
    "Tie the gradation of light and shadow to the stated light source",
    "Use fill from the side to define contours while retaining shadows",
  ],
  zh: ["按场景中的光源表现明暗过渡", "用侧面补光勾出轮廓，保留阴影层次"],
};

const details = {
  en: [
    "",
    "Retain visible surface textures",
    "Define object edges with background contrast",
  ],
  zh: ["", "保留可见材质的细小纹理", "用背景明暗区分物体边界"],
};

function editSlots(task: ProviderTask, adapt: (text: string) => string): Slots {
  const explicit = parseExplicitSlots(task.source);
  if (explicit) {
    return Object.fromEntries(
      task.editable.flatMap((slot) => {
        const value = explicit.slots[slot];
        return value ? [[slot, adapt(value)]] : [];
      })
    );
  }
  if (task.editable.length > 1) {
    throw new Error(
      "离线演示一次可接受一个栏位的文字，或按「栏位：新内容」逐行填写。"
    );
  }
  return { [task.editable[0]]: adapt(task.source) };
}

function fillSourceSlots(
  task: ProviderTask,
  fill: (slot: Slot, text: string) => void,
  adapt: (text: string) => string
): void {
  if (
    task.mode !== "generate" ||
    Object.keys(task.locked.slots).length ||
    parseExplicitSlots(task.source)
  ) {
    return;
  }
  if (task.source.replace(SENTENCE_END, "") !== "一只橘猫在下雨的街角看倒影") {
    fill("subject", adapt(task.source));
    return;
  }
  fill("subject", "一只橘猫");
  fill("action", "橘猫低头看着水洼里的倒影");
  fill("setting", "背景是下雨的街角");
}

function candidateSlots(task: ProviderTask, axis: Axis): Slots {
  const adapt = (text: string) => text;
  if (task.mode === "edit") {
    return editSlots(task, adapt);
  }

  const chinese = HAN.test(task.source);
  const language = chinese ? "zh" : "en";
  const format = language;
  const index = task.axes.indexOf(axis);
  const slots: Slots = {};
  const fill = (slot: Slot, text: string) => {
    if (task.editable.includes(slot)) {
      slots[slot] = text;
    }
  };
  fillSourceSlots(task, fill, adapt);

  // The demo only adds lighting when the source does not contain a lighting cue.
  if (!LIGHTING_CUE.test(task.source)) {
    fill("lighting", lighting[format][index === 2 ? 1 : 0]);
  }
  const hasFraming = FRAMING_CUE.test(task.source);
  if (!hasFraming) {
    fill("composition", compositions[format][index]);
  }
  if ((hasFraming || !task.editable.includes("composition")) && index > 0) {
    fill("details", details[format][index]);
  }
  if (task.profile.dialect === "realistic-prose") {
    fill(
      "style",
      chinese
        ? "以自然的色调和真实材质呈现"
        : "Use natural tones and realistic materials"
    );
  }
  if (task.profile.dialect === "anime-prose") {
    fill(
      "style",
      chinese
        ? "保持轮廓清晰，按色块组织画面"
        : "Keep silhouettes clear and organize the image into distinct color areas"
    );
  }
  return slots;
}

export class MockProvider implements PromptProvider {
  // biome-ignore lint/suspicious/useAwait: Keep the provider contract, including rejection of invalid requests.
  async complete(task: ProviderTask) {
    const payload = {
      candidates: task.axes.map((axis) => ({
        axis,
        slots: candidateSlots(task, axis),
      })),
    };
    return {
      payload,
      usage: {
        estimated: true,
        inputTokens: Math.ceil(
          new TextEncoder().encode(JSON.stringify(providerMessages(task)))
            .length / 4
        ),
        outputTokens: Math.ceil(
          new TextEncoder().encode(JSON.stringify(payload)).length / 4
        ),
      },
    };
  }
}
