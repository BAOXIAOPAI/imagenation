import { Link, useRouter } from "@tanstack/react-router";
import { RotateCcw, Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  GenerationStyleGallery,
  GenerationStyleSelect,
} from "@/components/generation-style-picker";
import { HomeNotices } from "@/components/home-notices";
import { HomeTools } from "@/components/home-tools";
import { PromptStudio } from "@/components/prompt-studio";
import {
  type EditOptions,
  ReferenceOptions,
} from "@/components/reference-options";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { ModelOption } from "@/lib/catalog";
import { formatMoment, taskStatus } from "@/lib/format";
import type { GenerationView } from "@/lib/generation.functions";
import {
  prefersEnglishPrompt,
  STYLE_PREVIEW_PROMPT,
} from "@/lib/generation-styles";
import type { BrowserByokConfig } from "@/lib/prompt-engine/browser-byok";
import type { PublishedAnnouncement } from "@/lib/site-announcement.functions";
import { cn } from "@/lib/utils";
import { type GenerateInput, MAX_PROMPT_LENGTH } from "@/lib/validation";

type ImageGeneratorProps = {
  announcement: PublishedAnnouncement | null;
  balance: number;
  creditExempt: boolean;
  dailyCheckIn: { claimed: boolean; reward: number };
  recent: GenerationView[];
  signedIn: boolean;
  models: ModelOption[];
  enabled: boolean;
  mock: boolean;
  promptStudioBeta: boolean;
};
type PendingRequest = { key: string; body: GenerateInput };
function selectedOptions(
  model: ModelOption | undefined,
  preferredMode: "t2i" | "edit",
  preferredSize: string
) {
  const { modes = ["t2i"], sizes }: Pick<ModelOption, "modes" | "sizes"> =
    model ?? { sizes: [] };
  const mode = modes.includes(preferredMode) ? preferredMode : modes[0];
  const fallback = mode === "edit" ? "auto" : "";
  const size = sizes.includes(preferredSize)
    ? preferredSize
    : (sizes[0] ?? fallback);
  return { mode, size };
}
function optionsReady(
  model: ModelOption | undefined,
  mode: string,
  options: EditOptions,
  uploading: boolean
) {
  const seedValid =
    options.seed === undefined ||
    (Number.isSafeInteger(options.seed) && options.seed >= 0);
  return (
    !uploading &&
    seedValid &&
    (mode !== "edit" ||
      (options.images.length > 0 &&
        options.images.length <= (model?.max_refs ?? 0)))
  );
}
function generationBody(
  model: string,
  mode: "t2i" | "edit",
  size: string,
  prompt: string,
  options: EditOptions
): GenerateInput {
  return {
    ...options,
    images: mode === "edit" ? options.images : undefined,
    mode,
    model,
    prompt: prompt.trim(),
    size: size === "auto" ? undefined : size,
  };
}

const TEST_PROMPT =
  "一只橘猫坐在洒着晨光的窗台上，窗外有绿叶，温暖的插画风格。";

function pollGeneration(taskId: string, signal: AbortSignal) {
  return fetch(`/api/generations/${taskId}`, { cache: "no-store", signal });
}

function terminal(generation: GenerationView) {
  return generation.status === "succeeded" || generation.status === "failed";
}

function submissionKey(previous: PendingRequest | null, body: GenerateInput) {
  if (previous && JSON.stringify(previous.body) === JSON.stringify(body)) {
    return previous.key;
  }
  return crypto.randomUUID();
}

function latestResult(
  signedIn: boolean,
  selection: GenerationView | null,
  active: GenerationView | undefined,
  recent: GenerationView[]
) {
  if (!signedIn) {
    return null;
  }
  return (
    selection ??
    active ??
    recent.find((item) => item.imageUrl) ??
    recent[0] ??
    null
  );
}

function submissionAvailable(
  model: ModelOption | undefined,
  size: string,
  prompt: string,
  affordable: boolean,
  signedIn: boolean,
  enabled: boolean,
  pending: boolean
) {
  return Boolean(
    model &&
      size &&
      prompt.trim() &&
      affordable &&
      signedIn &&
      enabled &&
      !pending
  );
}

function requestError(cause: unknown) {
  return cause instanceof Error && cause.message !== "Failed to fetch"
    ? cause.message
    : "连接中断，请重试提交。";
}

export function ImageGenerator({
  announcement,
  balance,
  creditExempt,
  dailyCheckIn,
  recent,
  signedIn,
  models,
  enabled,
  mock,
  promptStudioBeta,
}: ImageGeneratorProps) {
  const router = useRouter();
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const active = recent.find(
    (item) => item.status === "queued" || item.status === "running"
  );
  const [prompt, setPrompt] = useState("");
  const [modelId, setModelId] = useState("");
  const [preferredMode, setMode] = useState<"t2i" | "edit">("t2i");
  const [options, setOptions] = useState<EditOptions>({ images: [] });
  const [uploading, setUploading] = useState(false);
  function changeModel(id: string) {
    if (uploading) {
      return;
    }
    setModelId(id);
    setOptions({ images: [] });
  }
  const [preferredSize, setSize] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submittedId, setTaskId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selection, setResult] = useState<GenerationView | null>(null);
  const [promptStudioConfig, setPromptStudioConfig] =
    useState<BrowserByokConfig | null>(null);
  const taskId = submittedId ?? active?.id ?? null;
  const result = latestResult(signedIn, selection, active, recent);
  const request = useRef<PendingRequest | null>(null);
  const inProgress = useRef(false);

  const model = models.find((item) => item.id === modelId) ?? models[0];
  const { mode, size } = selectedOptions(model, preferredMode, preferredSize);
  const cost = creditExempt ? 0 : (model?.cost ?? 0);
  const affordable = balance >= cost;
  const pending = submitting || taskId !== null;

  useEffect(() => {
    if (!(taskId && signedIn)) {
      return;
    }
    const id = taskId;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;

    async function onResponse(response: Response) {
      if (signal.aborted) {
        return true;
      }
      if (response.status === 401 || response.status === 404) {
        setTaskId(null);
        setError("无法读取该任务，请重新登录后查看历史记录。");
        return true;
      }
      if (!response.ok) {
        return false;
      }
      const { generation } = (await response.json()) as {
        generation: GenerationView;
      };
      if (signal.aborted) {
        return true;
      }
      setResult((current) =>
        !current || current.id === generation.id ? generation : current
      );
      if (!terminal(generation)) {
        return false;
      }
      setTaskId(null);
      await router.invalidate();
      return true;
    }

    async function poll() {
      const stopped = await pollGeneration(id, signal)
        .then(onResponse)
        .catch(() => false);
      if (!(stopped || signal.aborted)) {
        timer = setTimeout(poll, 2000);
      }
    }

    timer = setTimeout(poll, 1000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [router, signedIn, taskId]);

  const canSubmit =
    optionsReady(model, mode, options, uploading) &&
    submissionAvailable(
      model,
      size,
      prompt,
      affordable,
      signedIn,
      enabled,
      pending
    );
  async function submit() {
    if (!(canSubmit && model) || inProgress.current) {
      return;
    }
    const body = generationBody(model.id, mode, size, prompt, options);
    const key = submissionKey(request.current, body);
    request.current = { body, key };
    inProgress.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/generate", {
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        method: "POST",
      });
      const payload = (await response.json()) as {
        generation?: GenerationView;
        error?: string;
      };
      if (!(response.ok && payload.generation)) {
        if (response.status >= 400 && response.status < 500) {
          request.current = null;
        }
        throw new Error(payload.error ?? "暂时无法提交生图，请重试。");
      }
      const { generation } = payload;
      setResult(generation);
      if (!terminal(generation)) {
        setTaskId(generation.id);
      }
      request.current = null;
      await router.invalidate();
    } catch (cause) {
      setError(requestError(cause));
    } finally {
      inProgress.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="grid min-h-[calc(100dvh-8.5rem)] lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
      <section
        aria-label="生图设置"
        className="flex flex-col gap-6 border-border/70 border-b px-5 py-6 sm:px-8 lg:border-r lg:border-b-0"
      >
        <HomeTools
          hasAnnouncement={Boolean(announcement)}
          onAnnouncementOpen={() => setAnnouncementOpen(true)}
          signedIn={signedIn}
        />
        <FieldGroup>
          <PromptInput
            availableModelIds={models.map((option) => option.id)}
            initialModelId={model?.id ?? ""}
            initialPrompt={prompt}
            onApply={(value) => {
              setPrompt(value);
              setError(null);
            }}
            onPromptChange={setPrompt}
            onPromptStudioConfigChange={setPromptStudioConfig}
            onSubmit={submit}
            promptStudioBeta={promptStudioBeta}
            promptStudioConfig={promptStudioConfig}
          />
          <GenerationOptions
            model={model}
            models={models}
            onModelChange={changeModel}
            onSizeChange={setSize}
            size={size}
          />
          {model !== undefined && (
            <ReferenceOptions
              key={model.id}
              mode={mode}
              model={model}
              onBusy={setUploading}
              onChange={setOptions}
              onError={setError}
              onMode={setMode}
            />
          )}
          {enabled ? null : (
            <p className="text-sm text-muted-foreground">
              生图暂时关闭，请稍后再试。
            </p>
          )}
          <FieldError>{error}</FieldError>

          <GenerationActions
            affordable={affordable}
            balance={balance}
            canSubmit={canSubmit}
            cost={cost}
            creditExempt={creditExempt}
            onClear={() => {
              setPrompt("");
              setError(null);
            }}
            onSubmit={submit}
            pending={pending}
            result={result}
            signedIn={signedIn}
          />
        </FieldGroup>
        <HomeNotices
          announcement={announcement}
          announcementOpen={announcementOpen}
          dailyCheckIn={dailyCheckIn}
          onAnnouncementOpenChange={setAnnouncementOpen}
          onSample={() => {
            setPrompt((current) => (current.trim() ? current : TEST_PROMPT));
            setError(null);
            document.getElementById("prompt")?.focus();
          }}
          signedIn={signedIn}
        />
      </section>

      <section
        aria-label="生图结果"
        className="flex min-w-0 flex-col gap-6 px-5 py-6 sm:px-8"
      >
        {import.meta.env.IMAGENATION_ALLOW_MOCK_UI && mock ? (
          <p className="text-xs text-muted-foreground">
            本地演示 · 使用模拟出图
          </p>
        ) : null}
        <ResultPane
          emptyState={
            <GenerationStyleGallery
              model={model}
              models={models}
              onFillExample={(examplePrompt) => {
                setPrompt(examplePrompt ?? STYLE_PREVIEW_PROMPT);
                setError(null);
                document.getElementById("prompt")?.focus();
              }}
              onModelChange={changeModel}
            />
          }
          pending={submitting || (pending && result?.id === taskId)}
          result={result}
        />

        {recent.length > 0 ? (
          <div>
            <div className="flex items-baseline justify-between">
              <h2 className="text-muted-foreground text-sm">最近生成</h2>
              <Link
                className="text-muted-foreground text-sm underline underline-offset-4 hover:text-foreground"
                to="/history"
              >
                查看全部
              </Link>
            </div>
            <ul className="mt-3 flex gap-2 overflow-x-auto pb-1">
              {recent.slice(0, 8).map((item) => (
                <li key={item.id}>
                  <button
                    className={cn(
                      "block size-20 overflow-hidden rounded-xl ring-1 ring-border transition-transform duration-150 ease-out-quint hover:scale-[1.03] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                      result?.id === item.id && "ring-2 ring-foreground"
                    )}
                    onClick={() => setResult(item)}
                    type="button"
                  >
                    {item.imageUrl ? (
                      <img
                        alt={item.prompt.slice(0, 80)}
                        className="size-full object-cover"
                        src={item.imageUrl}
                      />
                    ) : (
                      <span className="flex size-full items-center justify-center bg-muted text-muted-foreground text-xs">
                        {item.status === "succeeded"
                          ? "已过期"
                          : taskStatus[item.status]}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function GenerationActions({
  affordable,
  balance,
  canSubmit,
  cost,
  creditExempt,
  onClear,
  onSubmit,
  pending,
  result,
  signedIn,
}: {
  affordable: boolean;
  balance: number;
  canSubmit: boolean;
  cost: number;
  creditExempt: boolean;
  onClear: () => void;
  onSubmit: () => void;
  pending: boolean;
  result: GenerationView | null;
  signedIn: boolean;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        {signedIn ? (
          <Button
            className="min-h-11 flex-1 rounded-full"
            disabled={!canSubmit}
            onClick={onSubmit}
            type="button"
          >
            {pending ? (
              <>
                <Spinner data-icon="inline-start" />
                {result?.status === "queued" ? "排队中" : "生成中"}
              </>
            ) : (
              <>
                生成图片
                <span aria-hidden="true" className="opacity-60">
                  ·
                </span>
                {creditExempt ? (
                  "管理员免积分"
                ) : (
                  <span className="tabular-nums">{cost} 积分</span>
                )}
              </>
            )}
          </Button>
        ) : (
          <Link
            className={cn(
              buttonVariants(),
              "min-h-11 flex-1 rounded-full px-5"
            )}
            to="/auth"
          >
            登录后生成
          </Link>
        )}
        <Button
          aria-label="清空提示词"
          className="size-11 rounded-full"
          disabled={pending}
          onClick={onClear}
          size="icon"
          type="button"
          variant="ghost"
        >
          <RotateCcw aria-hidden="true" />
        </Button>
      </div>

      {signedIn && !affordable ? (
        <p className="text-muted-foreground text-sm">
          需要 {cost} 积分，当前余额 {balance} 积分。{" "}
          <Link className="underline underline-offset-4" to="/credits">
            获取积分
          </Link>
          .
        </p>
      ) : null}
    </div>
  );
}

function PromptInput({
  availableModelIds,
  initialModelId,
  initialPrompt,
  onApply,
  onPromptChange,
  onSubmit,
  promptStudioBeta,
  promptStudioConfig,
  onPromptStudioConfigChange,
}: {
  availableModelIds: string[];
  initialModelId: string;
  initialPrompt: string;
  onApply: (value: string) => void;
  onPromptChange: (value: string) => void;
  onSubmit: () => void;
  promptStudioBeta: boolean;
  promptStudioConfig: BrowserByokConfig | null;
  onPromptStudioConfigChange: (config: BrowserByokConfig | null) => void;
}) {
  return (
    <Field>
      <div className="flex items-center justify-between gap-3">
        <FieldLabel htmlFor="prompt">提示词</FieldLabel>
        {promptStudioBeta ? (
          <PromptStudioLauncher
            availableModelIds={availableModelIds}
            initialModelId={initialModelId}
            initialPrompt={initialPrompt}
            onApply={onApply}
            onSessionConfigChange={onPromptStudioConfigChange}
            sessionConfig={promptStudioConfig}
          />
        ) : null}
      </div>
      <Textarea
        className="min-h-44 resize-y text-base"
        id="prompt"
        maxLength={MAX_PROMPT_LENGTH}
        onChange={(event) => onPromptChange(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            onSubmit();
          }
        }}
        placeholder="例如：蓝调时刻的小巷，一家花店亮着暖灯，雨后的路面映出倒影。"
        value={initialPrompt}
      />
      <FieldDescription>回车生成，按 Shift + 回车换行</FieldDescription>
      {prefersEnglishPrompt(initialModelId) ? (
        <p className="text-amber-700 text-xs leading-relaxed dark:text-amber-300">
          当前所选风格建议使用英文提示词，中文可能无法准确还原画面。
        </p>
      ) : null}
    </Field>
  );
}

function PromptStudioLauncher({
  availableModelIds,
  initialModelId,
  initialPrompt,
  onApply,
  sessionConfig,
  onSessionConfigChange,
}: {
  availableModelIds: string[];
  initialModelId: string;
  initialPrompt: string;
  onApply: (value: string) => void;
  sessionConfig: BrowserByokConfig | null;
  onSessionConfigChange: (config: BrowserByokConfig | null) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button
            className="rounded-full"
            size="sm"
            type="button"
            variant="outline"
          />
        }
      >
        <Sparkles aria-hidden="true" data-icon="inline-start" />
        提示词助手
      </DialogTrigger>
      <DialogContent
        className="max-h-[90dvh] max-w-[calc(100%-2rem)] gap-0 overflow-hidden p-0 sm:max-w-6xl"
        showCloseButton
      >
        {open ? (
          <PromptStudio
            availableModelIds={availableModelIds}
            initialModelId={initialModelId}
            initialPrompt={initialPrompt}
            onApply={(value) => {
              onApply(value);
              setOpen(false);
            }}
            onSessionConfigChange={onSessionConfigChange}
            sessionConfig={sessionConfig}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function GenerationOptions({
  model,
  models,
  onModelChange,
  onSizeChange,
  size,
}: {
  model: ModelOption | undefined;
  models: ModelOption[];
  onModelChange: (value: string) => void;
  onSizeChange: (value: string) => void;
  size: string;
}) {
  return (
    <div className="grid gap-4">
      <Field>
        <FieldLabel htmlFor="model" id="model-label">
          生图风格
        </FieldLabel>
        <GenerationStyleSelect
          id="model"
          model={model}
          models={models}
          onModelChange={onModelChange}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="size">图片尺寸</FieldLabel>
        <NativeSelect
          disabled={!model || size === "auto"}
          id="size"
          onChange={(event) => onSizeChange(event.target.value)}
          value={size}
        >
          {size === "auto" && (
            <NativeSelectOption value="auto">跟随参考图</NativeSelectOption>
          )}
          {model ? (
            model.sizes.map((option) => (
              <NativeSelectOption key={option} value={option}>
                {option.replace("x", " × ")}
              </NativeSelectOption>
            ))
          ) : (
            <NativeSelectOption value="">—</NativeSelectOption>
          )}
        </NativeSelect>
      </Field>
    </div>
  );
}

function ResultPane({
  emptyState,
  pending,
  result,
}: {
  emptyState: ReactNode;
  pending: boolean;
  result: GenerationView | null;
}) {
  // The entrance plays on load, not on mount. A freshly generated image is a
  // cold fetch, so animating on mount would run the whole 350ms over an empty
  // box and the image would still pop in at the end.
  //
  // The id is stored rather than a boolean: comparing it to the current result
  // re-arms the entrance on the same render that switches image, so no frame
  // is ever painted carrying the previous image's animation.
  const [loadedId, setLoadedId] = useState<string | null>(null);

  if (pending) {
    return (
      <Empty className="min-h-72 border border-border border-dashed">
        <EmptyHeader>
          <EmptyMedia>
            <Spinner className="size-5" />
          </EmptyMedia>
          <EmptyTitle>
            {result?.status === "queued" ? "任务排队中" : "图片生成中"}
          </EmptyTitle>
          <EmptyDescription>
            你可以离开此页，任务会继续处理，完成后可在历史记录中查看。
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (!result) {
    return emptyState;
  }

  if (!result.imageUrl) {
    return (
      <Empty className="min-h-72 border border-border border-dashed">
        <EmptyHeader>
          <EmptyTitle>
            {result.status === "failed" ? "生成失败" : "图片已过期"}
          </EmptyTitle>
          <EmptyDescription>
            {result.status === "failed"
              ? (result.errorMessage ?? "请修改提示词后重试。")
              : "生图历史和图片在任务结束后保留 3 天。"}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <figure className="flex flex-1 flex-col gap-3">
      {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: onLoad is a resource event, not a user interaction. */}
      <img
        alt={result.prompt.slice(0, 120)}
        className={cn(
          "w-full rounded-3xl bg-muted object-contain ring-1 ring-border",
          loadedId === result.id && "rise-in-plain"
        )}
        key={result.id}
        onLoad={() => setLoadedId(result.id)}
        src={result.imageUrl}
        style={{ aspectRatio: result.aspectRatio.replace(":", " / ") }}
      />
      <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
        <span>{result.resolution}</span>
        <span aria-hidden="true">·</span>
        <span>{result.aspectRatio}</span>
        <span aria-hidden="true">·</span>
        <span className="tabular-nums">{result.creditCost} 积分</span>
        {result.expiresAt ? (
          <span>保留至 {formatMoment(result.expiresAt)}</span>
        ) : null}
        <a
          className="ml-auto underline underline-offset-4 hover:text-foreground"
          download
          href={`${result.imageUrl}?download=1`}
        >
          下载图片
        </a>
      </figcaption>
    </figure>
  );
}
