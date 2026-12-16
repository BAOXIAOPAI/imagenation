import { type Axis, isRecord, planTask, validateDraft } from "./intent.ts";
import { MAX_PROMPT_LENGTH, PROFILES, renderDraft } from "./profiles.ts";
import type { PromptProvider } from "./provider.ts";
import { organizeTags } from "./tags.ts";
import type {
  Candidate,
  EngineRequest,
  EngineResult,
  Profile,
  PromptDraft,
  Usage,
} from "./types.ts";

// biome-ignore lint/performance/noBarrelFile: This is the public entry point for the isomorphic package.
export { SLOT_LABELS } from "./intent.ts";
export { MockProvider } from "./mock.ts";
export { MAX_PROMPT_LENGTH, PROFILES } from "./profiles.ts";
export type { PromptProvider } from "./provider.ts";
export { organizeTags } from "./tags.ts";
export * from "./types.ts";

const titles: Record<Axis, string> = {
  best_fit: "贴合原意",
  composition: "构图变化",
  lighting: "光线与层次",
};

function checkCandidate(candidate: Candidate): Candidate {
  if (
    !candidate.positive.trim() ||
    candidate.positive.length > MAX_PROMPT_LENGTH
  ) {
    throw new Error("输出为空或超过工作台的 2000 字符上限。请缩短输入后重试。");
  }
  return candidate;
}

function readProviderDraft(
  value: unknown,
  axis: Axis,
  _profile: Profile
): PromptDraft {
  if (
    !isRecord(value) ||
    value.axis !== axis ||
    !Object.keys(value).every((key) => ["axis", "slots"].includes(key))
  ) {
    throw new Error("提示词服务返回了不符合约定的候选。");
  }
  return validateDraft({ slots: value.slots });
}

function verifiedUsage(usage: Usage | undefined): Usage | undefined {
  if (!usage) {
    return;
  }
  for (const tokens of [
    usage.inputTokens,
    usage.outputTokens,
    usage.cachedInputTokens ?? 0,
  ]) {
    if (!Number.isSafeInteger(tokens) || tokens < 0) {
      throw new Error("提示词服务返回了无效用量。");
    }
  }
  if ((usage.cachedInputTokens ?? 0) > usage.inputTokens) {
    throw new Error("提示词服务返回了无效缓存用量。");
  }
  return usage;
}

export class PromptEngine {
  private readonly provider: PromptProvider;
  private readonly profiles: readonly Profile[];

  constructor(
    provider: PromptProvider,
    profiles: readonly Profile[] = PROFILES
  ) {
    this.provider = provider;
    this.profiles = profiles;
  }

  async run(request: EngineRequest): Promise<EngineResult> {
    const profile = this.profiles.find(({ id }) => id === request.modelId);
    if (!profile) {
      throw new Error("此生图模型未配置提示词策略。");
    }
    const { mode } = request;
    if (
      mode !== "organize" &&
      mode !== "generate" &&
      mode !== "refine" &&
      mode !== "edit"
    ) {
      throw new Error("不支持的提示词操作。");
    }
    const input = typeof request.input === "string" ? request.input.trim() : "";
    if (!input || input.length > MAX_PROMPT_LENGTH) {
      throw new Error("请输入 1–2000 字符的内容。");
    }
    const count = request.count ?? 1;
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > 3 ||
      ((mode === "edit" || mode === "organize") && count !== 1)
    ) {
      throw new Error(
        "生成与润色支持 1–3 个候选，整理与局部修改每次处理一个。"
      );
    }
    if (mode === "organize") {
      const organized = organizeTags(input);
      return {
        candidates: [
          checkCandidate({
            draft: { slots: { subject: organized.text } },
            id: "organized",
            positive: organized.text,
            title: "整理结果",
            warnings: organized.warnings,
          }),
        ],
        profile,
      };
    }
    const base =
      request.base === undefined ? undefined : validateDraft(request.base);
    const task = planTask({ ...request, base, input, mode }, profile, count);
    const { payload, usage } = await this.provider.complete(task);
    if (
      !isRecord(payload) ||
      Object.keys(payload).length !== 1 ||
      !Array.isArray(payload.candidates) ||
      payload.candidates.length !== count
    ) {
      throw new Error("提示词服务返回的候选数量或结构不正确。");
    }
    const candidates = payload.candidates.map((value, index) => {
      const axis = task.axes[index];
      const output = readProviderDraft(value, axis, profile);
      const draft: PromptDraft = {
        slots: { ...task.locked.slots },
      };
      for (const slot of task.editable) {
        const field = output.slots[slot];
        if (field !== undefined) {
          const normalized = field.trim();
          if (!normalized) {
            throw new Error("提示词栏位整理后没有内容。");
          }
          draft.slots[slot] = normalized;
        }
      }
      if (
        mode === "edit" &&
        task.editable.every(
          (slot) => draft.slots[slot] === task.locked.slots[slot]
        )
      ) {
        throw new Error("所选栏位没有变化，请指定新的内容。");
      }
      const rendered = renderDraft(draft, profile);
      return checkCandidate({
        draft,
        id: axis,
        title: mode === "edit" ? "局部修改" : titles[axis],
        ...rendered,
      });
    });
    const signature = new Set(candidates.map(({ positive }) => positive));
    if (signature.size !== candidates.length) {
      throw new Error("候选内容重复，请减少候选数量或提供可变化的画面细节。");
    }
    return { candidates, profile, usage: verifiedUsage(usage) };
  }
}
