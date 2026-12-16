import {
  ArrowDownToLine,
  ChevronRight,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { SLOT_LABELS } from "@/components/prompt-studio-copy";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { MAX_PROMPT_LENGTH } from "@/lib/prompt-engine/index";
import type {
  Candidate,
  EngineResult,
  Mode,
  Profile,
  Slot,
} from "@/lib/prompt-engine/types";

type Props = {
  candidate: Candidate | undefined;
  dirty: boolean;
  editedText: string | null;
  mode: Mode | null;
  onApply: () => void;
  onChooseCandidate: (index: number) => void;
  onEditedTextChange: (text: string | null) => void;
  onStartEdit: () => void;
  pending: boolean;
  profile: Profile | undefined;
  result: EngineResult | null;
  selected: number;
  sourceLabel: string;
  sourceText: string;
};

export function PromptStudioResults({
  candidate,
  dirty,
  editedText,
  mode,
  onApply,
  onChooseCandidate,
  onEditedTextChange,
  onStartEdit,
  pending,
  profile,
  result,
  selected,
  sourceLabel,
  sourceText,
}: Props) {
  const output = candidate ? (editedText ?? candidate.positive) : "";

  return (
    <section
      aria-busy={pending}
      aria-label="提示词候选结果"
      className="flex min-h-72 flex-col gap-4 border-t border-border/70 p-5 sm:p-7 lg:border-t-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">候选与手动编辑</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            结果来源清楚标记；修改后可直接回填。
          </p>
        </div>
        {result && profile ? (
          <span className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground">
            {profile.label} · {sourceLabel}
          </span>
        ) : null}
      </div>
      {result && candidate ? (
        <>
          <fieldset className="flex flex-wrap gap-2" disabled={pending}>
            <legend className="sr-only">选择候选</legend>
            {result.candidates.map((item, index) => (
              <label
                className="flex cursor-pointer items-center gap-2 rounded-full border border-border px-3 py-2 text-sm has-[:checked]:border-foreground has-[:checked]:bg-muted"
                key={item.id}
              >
                <input
                  checked={index === selected}
                  name="prompt-candidate"
                  onChange={() => onChooseCandidate(index)}
                  type="radio"
                />
                <span>{item.title}</span>
                {result.candidates.length > 1 ? (
                  <span className="text-xs text-muted-foreground">
                    {index + 1}
                  </span>
                ) : null}
              </label>
            ))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <CompareText label="处理前" text={sourceText} />
            <CompareText label="当前结果" text={output} />
          </div>
          <Field>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="prompt-output">正向提示词</FieldLabel>
              {dirty ? (
                <Button
                  className="h-auto px-1 py-0 text-xs"
                  onClick={() => onEditedTextChange(null)}
                  type="button"
                  variant="ghost"
                >
                  <RotateCcw data-icon="inline-start" />
                  恢复候选
                </Button>
              ) : null}
            </div>
            <Textarea
              className="min-h-44 resize-y"
              disabled={pending}
              id="prompt-output"
              maxLength={MAX_PROMPT_LENGTH}
              onChange={(event) => onEditedTextChange(event.target.value)}
              value={output}
            />
            <FieldDescription>
              {output.length}/{MAX_PROMPT_LENGTH} 字符
            </FieldDescription>
          </Field>
          <details className="rounded-xl border border-border/70 px-4 py-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-sm">
              <Sparkles aria-hidden="true" className="size-4" />
              提示词结构与校验
            </summary>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              {(Object.entries(SLOT_LABELS) as [Slot, string][]).map(
                ([slot, label]) => (
                  <div className="min-w-0" key={slot}>
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="break-words">
                      {candidate.draft.slots[slot] || "—"}
                    </dd>
                  </div>
                )
              )}
            </dl>
            {candidate.warnings.length ? (
              <ul className="mt-3 list-disc pl-5 text-xs text-muted-foreground">
                {candidate.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            ) : null}
          </details>
          <div className="mt-auto flex flex-wrap gap-2 pt-2">
            {mode === "organize" ? null : (
              <Button onClick={onStartEdit} type="button" variant="outline">
                <ChevronRight data-icon="inline-start" />
                局部修改此方案
              </Button>
            )}
            <Button
              className="sm:ml-auto"
              disabled={
                !output.trim() || output.length > MAX_PROMPT_LENGTH || pending
              }
              onClick={onApply}
              type="button"
            >
              <ArrowDownToLine data-icon="inline-start" />
              回填到生图表单
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-border/80 px-6 py-12 text-center">
          <Sparkles
            aria-hidden="true"
            className="size-6 text-muted-foreground"
          />
          <h4 className="mt-4 font-medium">写下一幅画面</h4>
          <p className="mt-2 max-w-sm text-sm text-muted-foreground">
            助手会展示可编辑候选、栏位结构与前后文本；满意后再回填主站。
          </p>
        </div>
      )}
    </section>
  );
}

function CompareText({ label, text }: { label: string; text: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-border/70 bg-muted/20 p-4">
      <h4 className="mb-2 text-xs text-muted-foreground">{label}</h4>
      <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm">
        {text}
      </p>
    </div>
  );
}
