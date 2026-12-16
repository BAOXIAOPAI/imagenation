import { Check, ChevronDown, Layers, ZoomIn } from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  GENERAL_STYLE,
  GENERATION_STYLES,
  generationStyleId,
  PREVIEW_STYLES,
} from "@/lib/generation-styles";
import { cn } from "@/lib/utils";

const previewAssets = import.meta.glob<string>(
  "/src/assets/style-previews/*.webp",
  { eager: true, import: "default", query: "?url&no-inline" }
);

type StylePresentation = {
  label: string;
  description?: string;
  previewUrl?: string;
  general?: boolean;
};

type StyleModel = { id: string; label: string };
type StylePickerProps = {
  model: StyleModel | undefined;
  models: readonly StyleModel[];
  onModelChange: (id: string) => void;
};

type Preview = {
  style: StylePresentation;
  url: string;
  choose?: () => void;
};

function presentation(model: StyleModel): StylePresentation {
  const style = GENERATION_STYLES.find(
    ({ id }) => id === generationStyleId(model.id)
  );
  return style
    ? {
        ...style,
        general: style.id === GENERAL_STYLE.id,
        previewUrl: previewUrl(style.id),
      }
    : { label: model.label };
}

function previewUrl(id: string): string | undefined {
  return previewAssets[`/src/assets/style-previews/${id}.webp`];
}

function StyleText({ style }: { style: StylePresentation }) {
  return (
    <span className="flex min-w-0 flex-col items-start text-left">
      <span className="whitespace-normal font-medium leading-snug">
        {style.label}
      </span>
      {style.description ? (
        <span className="mt-0.5 whitespace-normal text-muted-foreground text-xs leading-snug">
          {style.description}
        </span>
      ) : null}
    </span>
  );
}

function GeneralStyleIcon() {
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border text-muted-foreground">
      <Layers aria-hidden="true" className="size-4" />
    </span>
  );
}

function StyleThumbnail({ url }: { url: string }) {
  return (
    <img
      alt=""
      className="size-10 shrink-0 rounded-lg object-cover"
      decoding="async"
      height={40}
      src={url}
      width={40}
    />
  );
}

function StylePreviewDialog({
  close,
  preview,
  returnFocus,
}: {
  close: () => void;
  preview: Preview | null;
  returnFocus: { current: HTMLElement | null };
}) {
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
      open={preview !== null}
    >
      <DialogContent
        className="z-[60] max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] gap-3 overflow-y-auto border border-border p-4 shadow-none sm:max-w-[35rem]"
        finalFocus={returnFocus}
      >
        {preview ? (
          <>
            <DialogHeader className="min-h-9 pr-10">
              <DialogTitle className="text-lg">
                {preview.style.label}
              </DialogTitle>
              <DialogDescription>{preview.style.description}</DialogDescription>
            </DialogHeader>
            <img
              alt={`${preview.style.label}风格示例`}
              className="mx-auto max-h-[min(66dvh,512px)] w-auto max-w-full rounded-xl object-contain"
              height={512}
              src={preview.url}
              width={512}
            />
            {preview.choose ? (
              <Button
                className="justify-self-end"
                onClick={() => {
                  preview.choose?.();
                  close();
                }}
                type="button"
              >
                使用此风格
              </Button>
            ) : null}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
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
  const [preview, setPreview] = useState<Preview | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const choices = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = model && presentation(model);
  const valueId = `${id}-value`;

  function choose(modelId: string) {
    onModelChange(modelId);
    setOpen(false);
  }

  function moveChoice(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowUp":
        next = (index + models.length - 1) % models.length;
        break;
      case "ArrowDown":
        next = (index + 1) % models.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = models.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    choices.current[next]?.focus();
  }

  return (
    <>
      <Popover
        onOpenChange={setOpen}
        open={open && !disabled && models.length > 0}
      >
        <PopoverTrigger
          aria-labelledby={`${id}-label ${valueId}`}
          className="flex min-h-14 w-full min-w-0 items-center gap-2.5 rounded-2xl border border-border bg-background px-3 py-2 text-left text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
          disabled={disabled || !models.length}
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
          {selected?.general ? <GeneralStyleIcon /> : null}
          {selected?.previewUrl ? (
            <StyleThumbnail url={selected.previewUrl} />
          ) : null}
          <span className="min-w-0 flex-1" id={valueId}>
            {selected ? (
              <StyleText style={selected} />
            ) : (
              <span>{emptyLabel}</span>
            )}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) gap-0 overflow-y-auto rounded-2xl border border-border p-1 shadow-none ring-0"
          initialFocus={() => {
            const index = models.findIndex(
              ({ id: modelId }) => modelId === model?.id
            );
            return choices.current[Math.max(0, index)];
          }}
        >
          <PopoverTitle className="sr-only">选择生图风格</PopoverTitle>
          <ul className="grid gap-0.5">
            {models.map((option, index) => {
              const style = presentation(option);
              const isSelected = option.id === model?.id;
              const url = style.previewUrl;
              return (
                <li
                  className="group/row flex min-w-0 items-center rounded-xl hover:bg-accent data-[selected=true]:bg-muted"
                  data-selected={isSelected}
                  key={option.id}
                >
                  <button
                    aria-pressed={isSelected}
                    className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => choose(option.id)}
                    onKeyDown={(event) => moveChoice(event, index)}
                    ref={(element) => {
                      choices.current[index] = element;
                    }}
                    type="button"
                  >
                    {style.general ? <GeneralStyleIcon /> : null}
                    <StyleText style={style} />
                    {isSelected ? (
                      <Check
                        aria-hidden="true"
                        className="ml-auto size-4 shrink-0"
                      />
                    ) : null}
                  </button>
                  {url ? (
                    <button
                      aria-label={`放大预览 ${style.label}`}
                      className="relative -order-1 ml-2 shrink-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => {
                        setOpen(false);
                        setPreview({
                          choose: () => choose(option.id),
                          style,
                          url,
                        });
                      }}
                      type="button"
                    >
                      <StyleThumbnail url={url} />
                      <span className="absolute right-0 bottom-0 grid size-5 place-items-center rounded-tl-md rounded-br-lg border border-border bg-background text-foreground">
                        <ZoomIn aria-hidden="true" className="size-3" />
                      </span>
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </PopoverContent>
      </Popover>
      <StylePreviewDialog
        close={() => setPreview(null)}
        preview={preview}
        returnFocus={trigger}
      />
    </>
  );
}

export function GenerationStyleGallery({
  model,
  models,
  onModelChange,
  onFillExample,
}: StylePickerProps & { onFillExample: () => void }) {
  const available = new Map(
    models.map((item) => [generationStyleId(item.id), item])
  );
  const generalModel = available.get(GENERAL_STYLE.id);

  return (
    <section
      aria-labelledby="style-gallery-title"
      className="mx-auto w-full max-w-3xl"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2
          className="font-semibold text-xl tracking-tight sm:text-2xl"
          id="style-gallery-title"
        >
          挑一个喜欢的风格，开始生成
        </h2>
        <Button
          className="min-h-9 rounded-full"
          onClick={onFillExample}
          type="button"
          variant="outline"
        >
          填入同款示例词
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        {PREVIEW_STYLES.map((style) => {
          const option = available.get(style.id);
          const selected = Boolean(option && option.id === model?.id);
          const url = previewUrl(style.id);
          return (
            <button
              aria-pressed={selected}
              className={cn(
                "group relative flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-background text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                selected
                  ? "border-foreground ring-1 ring-foreground"
                  : "border-border enabled:hover:border-foreground/50",
                !option && "cursor-not-allowed"
              )}
              disabled={!option}
              key={style.id}
              onClick={() => option && onModelChange(option.id)}
              type="button"
            >
              {url ? (
                <img
                  alt=""
                  className="aspect-square w-full border-border border-b object-cover"
                  decoding="async"
                  height={512}
                  src={url}
                  width={512}
                />
              ) : null}
              <span className="flex flex-1 flex-col gap-1 px-3 py-3">
                <span
                  className={cn(
                    "font-medium text-sm leading-snug",
                    selected && !url && "pr-6"
                  )}
                >
                  {style.label}
                </span>
                <span className="text-muted-foreground text-xs leading-relaxed">
                  {style.description}
                </span>
                {option ? null : (
                  <span className="text-muted-foreground text-xs">
                    暂不可选
                  </span>
                )}
              </span>
              {selected ? (
                <span className="absolute top-2 right-2 grid size-6 place-items-center rounded-full bg-foreground text-background">
                  <Check aria-hidden="true" className="size-3.5" />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {generalModel ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button
            aria-pressed={generalModel.id === model?.id}
            className="min-h-9 rounded-full aria-pressed:border-foreground"
            onClick={() => onModelChange(generalModel.id)}
            type="button"
            variant="outline"
          >
            <Layers aria-hidden="true" data-icon="inline-start" />
            {GENERAL_STYLE.label}
          </Button>
          <p className="text-muted-foreground text-xs">
            {GENERAL_STYLE.description}
          </p>
        </div>
      ) : null}
    </section>
  );
}
