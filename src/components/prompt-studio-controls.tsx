import type { FormEvent } from "react";
import { GenerationStyleSelect } from "@/components/generation-style-picker";
import {
  INPUT_LABELS,
  MODE_EXAMPLES,
  MODE_LABELS,
  MODE_NOTES,
  PROMPT_MODES,
  SLOT_LABELS,
} from "@/components/prompt-studio-copy";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { MAX_PROMPT_LENGTH } from "@/lib/prompt-engine/index";
import type {
  EngineResult,
  Mode,
  Profile,
  Slot,
} from "@/lib/prompt-engine/types";

type Props = {
  activeProfiles: readonly Profile[];
  candidateAvailable: boolean;
  canRun: boolean;
  count: number;
  error: string;
  mode: Mode;
  onCountChange: (count: number) => void;
  onModeChange: (mode: Mode) => void;
  onModelChange: (modelId: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onTextChange: (text: string) => void;
  pending: boolean;
  profile: Profile;
  result: EngineResult | null;
  selectedSlots: Slot[];
  setSelectedSlots: (update: (slots: Slot[]) => Slot[]) => void;
  status: string;
  text: string;
};

export function PromptStudioControls({
  activeProfiles,
  candidateAvailable,
  canRun,
  count,
  error,
  mode,
  onCountChange,
  onModeChange,
  onModelChange,
  onSubmit,
  onTextChange,
  pending,
  profile,
  result,
  selectedSlots,
  setSelectedSlots,
  status,
  text,
}: Props) {
  let submitLabel = "生成提示词";
  if (pending) {
    submitLabel = "处理中…";
  } else if (mode === "organize") {
    submitLabel = "本地整理标签";
  }

  return (
    <section>
      <h3 className="mb-3 font-medium">创作设置</h3>
      <form className="grid gap-4" onSubmit={onSubmit}>
        <Field>
          <FieldLabel htmlFor="prompt-mode">处理方式</FieldLabel>
          <NativeSelect
            disabled={pending}
            id="prompt-mode"
            onChange={(event) => onModeChange(event.target.value as Mode)}
            value={mode}
          >
            {PROMPT_MODES.map((item) => (
              <NativeSelectOption key={item} value={item}>
                {MODE_LABELS[item]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <FieldGroup>
          <Field>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="prompt-idea">
                {INPUT_LABELS[mode]}
              </FieldLabel>
              <Button
                className="h-auto px-1 py-0 text-xs"
                disabled={pending}
                onClick={() => onTextChange(MODE_EXAMPLES[mode])}
                type="button"
                variant="ghost"
              >
                填入示例
              </Button>
            </div>
            <Textarea
              className="min-h-28 resize-y"
              disabled={pending}
              id="prompt-idea"
              maxLength={MAX_PROMPT_LENGTH}
              onChange={(event) => onTextChange(event.target.value)}
              placeholder={
                mode === "generate"
                  ? "例如，一只橘猫在雨后的街角看倒影。"
                  : "粘贴需要处理的提示词"
              }
              value={text}
            />
            <FieldDescription>
              {MODE_NOTES[mode]} {text.length}/{MAX_PROMPT_LENGTH}
            </FieldDescription>
          </Field>
        </FieldGroup>
        {mode === "edit" ? (
          <fieldset className="grid gap-2" disabled={pending}>
            <legend className="mb-2 text-sm font-medium">
              允许修改的栏位（角色锚点与未选栏位保持不变）
            </legend>
            <div className="grid grid-cols-2 gap-2">
              {Object.entries(SLOT_LABELS).map(([slot, label]) => (
                <label className="flex items-center gap-2 text-sm" key={slot}>
                  <input
                    checked={selectedSlots.includes(slot as Slot)}
                    onChange={(event) =>
                      setSelectedSlots((current) =>
                        event.target.checked
                          ? [...current, slot as Slot]
                          : current.filter((item) => item !== slot)
                      )
                    }
                    type="checkbox"
                  />
                  {label}
                </label>
              ))}
            </div>
            {candidateAvailable ? null : (
              <p className="text-xs text-muted-foreground">
                先生成或选择一个候选后再做局部修改。
              </p>
            )}
          </fieldset>
        ) : null}
        <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Field>
            <FieldLabel htmlFor="prompt-model" id="prompt-model-label">
              目标生图风格
            </FieldLabel>
            <GenerationStyleSelect
              disabled={pending || mode === "edit"}
              emptyLabel="通用自然语言适配"
              id="prompt-model"
              model={activeProfiles.length ? profile : undefined}
              models={activeProfiles}
              onModelChange={onModelChange}
            />
          </Field>
          {mode === "generate" || mode === "refine" ? (
            <Field>
              <FieldLabel htmlFor="prompt-count">候选数量</FieldLabel>
              <NativeSelect
                disabled={pending}
                id="prompt-count"
                onChange={(event) => onCountChange(Number(event.target.value))}
                value={count}
              >
                {[1, 2, 3].map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {value} 个
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          {activeProfiles.length === 0 ? "当前使用通用自然语言适配。 " : null}
          所有输入与输出先通过本地内容检查。
        </p>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <Button
          className="min-h-10"
          disabled={!canRun || (mode === "edit" && !candidateAvailable)}
          type="submit"
        >
          {submitLabel}
        </Button>
        <p
          aria-live="polite"
          className="text-xs text-muted-foreground"
          role="status"
        >
          {status || "BYOK 与本地 Mock 均不扣提示词优化积分。"}
        </p>
        {result ? <span className="sr-only">已有候选结果</span> : null}
      </form>
    </section>
  );
}
