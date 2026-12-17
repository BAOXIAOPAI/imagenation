import { Check, ChevronDown, Layers, Wand2 } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  EDIT_ONLY_STYLES,
  GENERATION_STYLES,
  generationStyleId,
  PREVIEW_STYLES,
  prefersEnglishPrompt,
  STYLE_PREVIEW_SCENES,
} from "@/lib/generation-styles";
import { cn } from "@/lib/utils";

const previewAssets = import.meta.glob<string>(
  "/src/assets/style-previews/*.webp",
  { eager: true, import: "default", query: "?url&no-inline" }
);

const CAROUSEL_INTERVAL_MS = 4000;

type StylePresentation = {
  label: string;
  description?: string;
  editOnly?: boolean;
  preferEnglish?: boolean;
  supportsEdit?: boolean;
};

type StyleModel = {
  id: string;
  label: string;
  modes?: ("t2i" | "edit")[];
};

type StylePickerProps = {
  model: StyleModel | undefined;
  models: readonly StyleModel[];
  onModelChange: (id: string) => void;
};

function isEditOnlyModel(model: StyleModel) {
  if (model.modes?.length) {
    return !model.modes.includes("t2i") && model.modes.includes("edit");
  }
  return EDIT_ONLY_STYLES.some(({ id }) => id === generationStyleId(model.id));
}

function previewUrls(id: string): string[] {
  const urls: string[] = [];
  for (const scene of STYLE_PREVIEW_SCENES) {
    const match =
      previewAssets[`/src/assets/style-previews/${id}-${scene.id}.webp`];
    if (match) {
      urls.push(match);
    }
  }
  const fallback = previewAssets[`/src/assets/style-previews/${id}.webp`];
  if (!urls.length && fallback) {
    urls.push(fallback);
  }
  return urls;
}

function presentation(model: StyleModel): StylePresentation {
  const canonicalId = generationStyleId(model.id);
  const style = GENERATION_STYLES.find(({ id }) => id === canonicalId);
  const editOnly = isEditOnlyModel(model);
  const supportsEdit =
    !editOnly &&
    (Boolean(model.modes?.includes("edit")) ||
      Boolean(style && "supportsEdit" in style && style.supportsEdit));
  const preferEnglish = Boolean(
    style && "preferEnglish" in style && style.preferEnglish
  );
  return style
    ? {
        description: style.description,
        editOnly,
        label: style.label,
        preferEnglish,
        supportsEdit,
      }
    : {
        description: editOnly ? "多图参考编辑 · 需上传参考图" : undefined,
        editOnly,
        label: editOnly ? "智能改图" : "自定义风格",
        preferEnglish: false,
        supportsEdit,
      };
}

function SelectOptionRow({
  index,
  isSelected,
  onChoose,
  onKeyDown,
  option,
  setRef,
}: {
  index: number;
  isSelected: boolean;
  onChoose: (id: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, index: number) => void;
  option: StyleModel;
  setRef: (element: HTMLButtonElement | null) => void;
}) {
  const style = presentation(option);
  return (
    <li
      className="flex min-w-0 items-center rounded-xl hover:bg-accent data-[selected=true]:bg-muted"
      data-selected={isSelected}
    >
      <button
        aria-pressed={isSelected}
        className="flex min-h-10 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onChoose(option.id)}
        onKeyDown={(event) => onKeyDown(event, index)}
        ref={setRef}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium">{style.label}</span>
          {style.editOnly ? (
            <span className="shrink-0 rounded bg-background/80 px-1.5 py-0.5 font-normal text-[10px] text-muted-foreground">
              仅改图
            </span>
          ) : null}
          {style.supportsEdit ? (
            <span className="shrink-0 rounded bg-background/80 px-1.5 py-0.5 font-normal text-[10px] text-muted-foreground">
              可改图
            </span>
          ) : null}
          {style.preferEnglish ? (
            <span className="shrink-0 rounded bg-background/80 px-1.5 py-0.5 font-normal text-[10px] text-muted-foreground">
              英文词
            </span>
          ) : null}
        </span>
        {isSelected ? (
          <Check aria-hidden="true" className="size-4 shrink-0" />
        ) : null}
      </button>
    </li>
  );
}

export function GenerationStyleSelect({
  disabled,
  emptyLabel = "暂无可用风格",
  id,
  model,
  models,
  onModelChange,
}: StylePickerProps & { disabled?: boolean; emptyLabel?: string; id: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const choices = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = model ? presentation(model) : undefined;
  const triggerLabel = selected ? selected.label : emptyLabel;
  const valueId = `${id}-value`;

  const t2iModels = models.filter((item) => !isEditOnlyModel(item));
  const editOnlyModels = models.filter((item) => isEditOnlyModel(item));
  const orderedModels = [...t2iModels, ...editOnlyModels];

  function choose(modelId: string) {
    onModelChange(modelId);
    setOpen(false);
  }

  function moveChoice(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowUp":
        next = (index + orderedModels.length - 1) % orderedModels.length;
        break;
      case "ArrowDown":
        next = (index + 1) % orderedModels.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = orderedModels.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    choices.current[next]?.focus();
  }

  return (
    <Popover
      onOpenChange={setOpen}
      open={open && !disabled && orderedModels.length > 0}
    >
      <PopoverTrigger
        aria-labelledby={`${id}-label ${valueId}`}
        className="flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-2xl border border-border bg-background px-3.5 text-left text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
        disabled={disabled || !orderedModels.length}
        id={id}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        ref={trigger}
        type="button"
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5" id={valueId}>
          <span className="truncate font-medium">{triggerLabel}</span>
          {selected?.editOnly ? (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-normal text-[10px] text-muted-foreground">
              仅改图
            </span>
          ) : null}
          {selected?.supportsEdit ? (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-normal text-[10px] text-muted-foreground">
              可改图
            </span>
          ) : null}
          {selected?.preferEnglish ? (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-normal text-[10px] text-muted-foreground">
              建议英文词
            </span>
          ) : null}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) gap-0 overflow-y-auto rounded-2xl border border-border p-1.5 shadow-none ring-0"
        initialFocus={() => {
          const index = orderedModels.findIndex(
            ({ id: modelId }) => modelId === model?.id
          );
          return choices.current[Math.max(0, index)];
        }}
      >
        <PopoverTitle className="sr-only">选择生图风格</PopoverTitle>
        {t2iModels.length > 0 ? (
          <div>
            {editOnlyModels.length > 0 ? (
              <p className="px-3 pt-1 pb-1 font-medium text-[11px] text-muted-foreground">
                文生图
              </p>
            ) : null}
            <ul className="grid gap-0.5">
              {t2iModels.map((option, index) => (
                <SelectOptionRow
                  index={index}
                  isSelected={option.id === model?.id}
                  key={option.id}
                  onChoose={choose}
                  onKeyDown={moveChoice}
                  option={option}
                  setRef={(element) => {
                    choices.current[index] = element;
                  }}
                />
              ))}
            </ul>
          </div>
        ) : null}
        {editOnlyModels.length > 0 ? (
          <div
            className={cn(
              t2iModels.length > 0 && "mt-1.5 border-border/70 border-t pt-1.5"
            )}
          >
            <p className="px-3 pt-1 pb-1 font-medium text-[11px] text-muted-foreground">
              图片编辑专用
            </p>
            <ul className="grid gap-0.5">
              {editOnlyModels.map((option, offset) => {
                const index = t2iModels.length + offset;
                return (
                  <SelectOptionRow
                    index={index}
                    isSelected={option.id === model?.id}
                    key={option.id}
                    onChoose={choose}
                    onKeyDown={moveChoice}
                    option={option}
                    setRef={(element) => {
                      choices.current[index] = element;
                    }}
                  />
                );
              })}
            </ul>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function StylePreviewCard({
  activeSlide,
  onSelect,
  onStep,
  option,
  selected,
  style,
}: {
  activeSlide: number;
  onSelect: () => void;
  onStep: (delta: -1 | 1) => void;
  option: StyleModel | undefined;
  selected: boolean;
  style: (typeof PREVIEW_STYLES)[number];
}) {
  const urls = previewUrls(style.id);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const stepRef = useRef(onStep);
  const lastSwipeAtRef = useRef(0);
  stepRef.current = onStep;

  useEffect(() => {
    if (urls.length <= 1) {
      return;
    }
    const frame = frameRef.current;
    let lastWheelAt = 0;
    let dragStartX: number | null = null;
    let dragStartY: number | null = null;
    let dragTriggered = false;

    const handleWheel = (event: WheelEvent) => {
      if (
        Math.abs(event.deltaX) <= Math.abs(event.deltaY) ||
        Math.abs(event.deltaX) < 10
      ) {
        return;
      }
      event.preventDefault();
      const now = Date.now();
      if (now - lastWheelAt < 320) {
        return;
      }
      lastWheelAt = now;
      stepRef.current(event.deltaX > 0 ? 1 : -1);
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) {
        return;
      }
      dragStartX = event.clientX;
      dragStartY = event.clientY;
      dragTriggered = false;
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (dragStartX === null || dragStartY === null || dragTriggered) {
        return;
      }
      const dx = event.clientX - dragStartX;
      const dy = event.clientY - dragStartY;
      if (Math.abs(dx) > 32 && Math.abs(dx) > Math.abs(dy)) {
        dragTriggered = true;
        lastSwipeAtRef.current = Date.now();
        stepRef.current(dx < 0 ? 1 : -1);
      }
    };

    const resetDrag = () => {
      dragStartX = null;
      dragStartY = null;
    };

    frame?.addEventListener("wheel", handleWheel, { passive: false });
    frame?.addEventListener("pointerdown", handlePointerDown);
    frame?.addEventListener("pointermove", handlePointerMove);
    frame?.addEventListener("pointerup", resetDrag);
    frame?.addEventListener("pointercancel", resetDrag);
    frame?.addEventListener("pointerleave", resetDrag);
    return () => {
      frame?.removeEventListener("wheel", handleWheel);
      frame?.removeEventListener("pointerdown", handlePointerDown);
      frame?.removeEventListener("pointermove", handlePointerMove);
      frame?.removeEventListener("pointerup", resetDrag);
      frame?.removeEventListener("pointercancel", resetDrag);
      frame?.removeEventListener("pointerleave", resetDrag);
    };
  }, [urls.length]);

  const currentIndex = urls.length
    ? ((activeSlide % urls.length) + urls.length) % urls.length
    : 0;
  const supportsEdit =
    Boolean(option?.modes?.includes("edit")) ||
    ("supportsEdit" in style && style.supportsEdit);
  const preferEnglish = "preferEnglish" in style && style.preferEnglish;

  return (
    <button
      aria-pressed={selected}
      className={cn(
        "group relative flex min-w-0 flex-col overflow-hidden rounded-3xl border bg-background text-left transition-[border-color,box-shadow] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        selected
          ? "border-foreground ring-1 ring-foreground"
          : "border-border enabled:hover:border-foreground/45",
        !option && "cursor-not-allowed opacity-60"
      )}
      disabled={!option}
      onClick={() => {
        if (Date.now() - lastSwipeAtRef.current < 400) {
          return;
        }
        onSelect();
      }}
      type="button"
    >
      <div
        className="relative aspect-square w-full select-none overflow-hidden border-border border-b bg-muted/25 touch-pan-y cursor-grab active:cursor-grabbing"
        ref={frameRef}
      >
        {urls.length > 0 ? (
          urls.map((url, index) => (
            <img
              alt={`${style.label} · ${STYLE_PREVIEW_SCENES[index]?.label ?? "示例"}`}
              className={cn(
                "pointer-events-none absolute inset-0 size-full object-cover transition-opacity duration-500 ease-out",
                index === currentIndex ? "opacity-100" : "opacity-0"
              )}
              decoding="async"
              draggable={false}
              height={512}
              key={url}
              loading={index === 0 ? "eager" : "lazy"}
              src={url}
              width={512}
            />
          ))
        ) : (
          <div className="grid size-full place-items-center text-muted-foreground">
            <Layers aria-hidden="true" className="size-7" />
          </div>
        )}
        {urls.length > 1 ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-2.5 flex justify-center gap-1.5"
          >
            {urls.map((url, index) => (
              <span
                className={cn(
                  "h-1.5 rounded-full transition-all duration-300",
                  index === currentIndex
                    ? "w-4 bg-white shadow-xs"
                    : "w-1.5 bg-white/55"
                )}
                key={url}
              />
            ))}
          </div>
        ) : null}
      </div>
      <span className="flex flex-1 flex-col gap-1 px-4 py-3.5">
        <span className="flex items-center gap-2 font-medium text-base leading-snug">
          <span className="truncate">{style.label}</span>
          {supportsEdit ? (
            <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-normal text-[11px] text-muted-foreground">
              可改图
            </span>
          ) : null}
          {preferEnglish ? (
            <span className="shrink-0 rounded-md bg-amber-500/12 px-1.5 py-0.5 font-normal text-[11px] text-amber-700 dark:text-amber-300">
              建议英文词
            </span>
          ) : null}
        </span>
        <span className="text-muted-foreground text-xs leading-relaxed">
          {style.description}
        </span>
        {option ? null : (
          <span className="text-muted-foreground text-xs">暂不可选</span>
        )}
      </span>
      {selected ? (
        <span className="absolute top-3 right-3 grid size-7 place-items-center rounded-full bg-foreground text-background shadow-xs">
          <Check aria-hidden="true" className="size-4" />
        </span>
      ) : null}
    </button>
  );
}

export function GenerationStyleGallery({
  model,
  models,
  onModelChange,
  onFillExample,
}: StylePickerProps & { onFillExample: (prompt?: string) => void }) {
  const [activeSlide, setActiveSlide] = useState(0);
  const [cardOffsets, setCardOffsets] = useState<Record<string, number>>({});
  const [paused, setPaused] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const node = sectionRef.current;
    const pause = () => setPaused(true);
    const resume = () => setPaused(false);
    node?.addEventListener("mouseenter", pause);
    node?.addEventListener("mouseleave", resume);
    node?.addEventListener("focusin", pause);
    node?.addEventListener("focusout", resume);
    return () => {
      node?.removeEventListener("mouseenter", pause);
      node?.removeEventListener("mouseleave", resume);
      node?.removeEventListener("focusin", pause);
      node?.removeEventListener("focusout", resume);
    };
  }, []);

  useEffect(() => {
    if (paused) {
      return;
    }
    const timer = window.setInterval(() => {
      setActiveSlide((current) => (current + 1) % STYLE_PREVIEW_SCENES.length);
    }, CAROUSEL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [paused]);

  const available = new Map(
    models.map((item) => [generationStyleId(item.id), item])
  );
  const editOnlyModels = models.filter((item) => isEditOnlyModel(item));
  const currentScene = STYLE_PREVIEW_SCENES[activeSlide];

  return (
    <section
      aria-labelledby="style-gallery-title"
      className="mx-auto w-full max-w-6xl space-y-6"
      ref={sectionRef}
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2">
          <h2
            className="font-semibold text-xl tracking-tight sm:text-2xl"
            id="style-gallery-title"
          >
            选择生图风格
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            {STYLE_PREVIEW_SCENES.map((scene, index) => (
              <button
                aria-pressed={activeSlide === index}
                className={cn(
                  "h-7 rounded-full border px-2.5 text-xs transition-colors",
                  activeSlide === index
                    ? "border-foreground bg-foreground text-background"
                    : "border-border/80 bg-background text-muted-foreground hover:border-foreground/35 hover:text-foreground"
                )}
                key={scene.id}
                onClick={() => {
                  setActiveSlide(index);
                  setCardOffsets({});
                }}
                type="button"
              >
                {scene.label}
              </button>
            ))}
          </div>
        </div>
        <Button
          className="min-h-9 rounded-full"
          onClick={() =>
            onFillExample(
              prefersEnglishPrompt(model?.id)
                ? currentScene.enPrompt
                : currentScene.prompt
            )
          }
          type="button"
          variant="outline"
        >
          填入当前示例词
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 sm:gap-6 xl:grid-cols-3">
        {PREVIEW_STYLES.map((style) => {
          const option = available.get(style.id);
          const selected = Boolean(option && option.id === model?.id);
          const slide = activeSlide + (cardOffsets[style.id] ?? 0);
          return (
            <StylePreviewCard
              activeSlide={slide}
              key={style.id}
              onSelect={() => option && onModelChange(option.id)}
              onStep={(delta) =>
                setCardOffsets((current) => ({
                  ...current,
                  [style.id]: (current[style.id] ?? 0) + delta,
                }))
              }
              option={option}
              selected={selected}
              style={style}
            />
          );
        })}
      </div>

      {editOnlyModels.length > 0 ? (
        <div className="space-y-2.5 pt-1">
          <h3 className="font-medium text-muted-foreground text-xs">
            图片编辑专用（非文生图，需上传参考图）
          </h3>
          <div className="grid gap-4 sm:grid-cols-2">
            {editOnlyModels.map((option) => {
              const style = presentation(option);
              const selected = option.id === model?.id;
              return (
                <button
                  aria-pressed={selected}
                  className={cn(
                    "relative flex items-center gap-3.5 rounded-2xl border bg-background p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    selected
                      ? "border-foreground ring-1 ring-foreground"
                      : "border-border hover:border-foreground/45"
                  )}
                  key={option.id}
                  onClick={() => onModelChange(option.id)}
                  type="button"
                >
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-muted/30 text-muted-foreground">
                    <Wand2 aria-hidden="true" className="size-4" />
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1.5 font-medium text-sm">
                      <span>{style.label}</span>
                      <span className="rounded bg-muted px-1.5 py-0.5 font-normal text-[10px] text-muted-foreground">
                        仅改图
                      </span>
                    </span>
                    {style.description ? (
                      <span className="mt-0.5 text-muted-foreground text-xs">
                        {style.description}
                      </span>
                    ) : null}
                  </span>
                  {selected ? (
                    <span className="ml-auto grid size-6 shrink-0 place-items-center rounded-full bg-foreground text-background">
                      <Check aria-hidden="true" className="size-3.5" />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}
