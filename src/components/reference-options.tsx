import {
  ChevronDown,
  Dices,
  ImagePlus,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import { type DragEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { ModelOption } from "@/lib/catalog";
import { cn } from "@/lib/utils";

export type EditOptions = { images: string[]; variant?: string; seed?: number };

type UploadedRef = { id: string; preview: string; name: string };

const ACCEPTED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_REF_BYTES = 8 * 1024 * 1024;

function variantLabel(item: string) {
  return item === "turbo" ? "Turbo 快速" : item;
}

function ModeToggle({
  busy,
  mode,
  modes,
  onMode,
}: {
  busy: boolean;
  mode: "t2i" | "edit";
  modes: readonly ("t2i" | "edit")[];
  onMode: (m: "t2i" | "edit") => void;
}) {
  if (modes.length <= 1) {
    return null;
  }
  return (
    <div className="space-y-1.5">
      <span className="font-medium text-sm">生成模式</span>
      <div className="grid grid-cols-2 gap-1 rounded-xl border border-border/70 bg-muted/40 p-1">
        {modes.map((item) => {
          const active = mode === item;
          return (
            <button
              aria-pressed={active}
              className={cn(
                "flex h-8 items-center justify-center gap-1.5 rounded-lg font-medium text-xs transition-[background-color,color,box-shadow] duration-150",
                active
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
              disabled={busy}
              key={item}
              onClick={() => onMode(item)}
              type="button"
            >
              {item === "edit" ? (
                <Wand2 aria-hidden="true" className="size-3.5" />
              ) : (
                <Sparkles aria-hidden="true" className="size-3.5" />
              )}
              <span>{item === "edit" ? "改图 / 参考" : "文生图"}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ReferenceUploader({
  busy,
  images,
  maxRefs,
  onRemove,
  onUpload,
}: {
  busy: boolean;
  images: UploadedRef[];
  maxRefs: number;
  onRemove: (id: string) => void;
  onUpload: (files: File[]) => void;
}) {
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const remainingSlots = Math.max(0, maxRefs - images.length);

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setDragging(false);
    if (busy || remainingSlots <= 0) {
      return;
    }
    const dropped = Array.from(event.dataTransfer.files).filter((file) =>
      file.type.startsWith("image/")
    );
    if (dropped.length) {
      onUpload(dropped);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="font-medium text-sm" htmlFor={fileInputId}>
          参考图
        </label>
        <span className="tabular-nums text-muted-foreground text-xs">
          {images.length} / {maxRefs}
        </span>
      </div>

      <input
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        disabled={busy || remainingSlots <= 0}
        id={fileInputId}
        multiple
        onChange={(event) => {
          onUpload(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
        ref={fileInputRef}
        type="file"
      />

      {images.length > 0 ? (
        <div className="grid grid-cols-4 gap-2">
          {images.map((image, index) => (
            <div
              className="group relative aspect-square overflow-hidden rounded-xl border border-border/80 bg-muted/30"
              key={image.id}
            >
              <img
                alt={`参考图 ${index + 1}：${image.name}`}
                className="size-full object-cover"
                src={image.preview}
              />
              <span className="pointer-events-none absolute bottom-1 left-1 rounded-md bg-black/65 px-1.5 py-0.5 font-medium text-[10px] text-white backdrop-blur-xs">
                图{index + 1}
              </span>
              <button
                aria-label={`移除参考图 ${index + 1}`}
                className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-black/65 text-white transition hover:bg-black/85 disabled:opacity-50"
                disabled={busy}
                onClick={() => onRemove(image.id)}
                type="button"
              >
                <X aria-hidden="true" className="size-3" />
              </button>
            </div>
          ))}
          {remainingSlots > 0 ? (
            <button
              aria-label="继续添加参考图"
              className="flex aspect-square flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border/90 bg-muted/20 text-muted-foreground transition hover:border-foreground/35 hover:bg-muted/40 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              type="button"
            >
              {busy ? (
                <Spinner className="size-4" />
              ) : (
                <ImagePlus aria-hidden="true" className="size-4" />
              )}
              <span className="text-[11px]">添加</span>
            </button>
          ) : null}
        </div>
      ) : (
        <button
          className={cn(
            "flex w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed px-4 py-5 text-center transition",
            dragging
              ? "border-foreground/50 bg-muted/60"
              : "border-border/90 bg-muted/20 hover:border-foreground/35 hover:bg-muted/35",
            busy ? "pointer-events-none opacity-65" : ""
          )}
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
          onDragLeave={() => setDragging(false)}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDrop={handleDrop}
          type="button"
        >
          <span className="flex size-9 items-center justify-center rounded-full bg-background text-muted-foreground shadow-xs ring-1 ring-border/70">
            {busy ? (
              <Spinner className="size-4" />
            ) : (
              <ImagePlus aria-hidden="true" className="size-4" />
            )}
          </span>
          <span className="font-medium text-foreground text-xs">
            {busy ? "正在上传参考图…" : "点击上传或拖入参考图"}
          </span>
          <span className="text-[11px] text-muted-foreground">
            支持 PNG / JPG / WebP，单张 ≤ 8 MB
          </span>
        </button>
      )}

      <p className="text-[11px] text-muted-foreground leading-relaxed">
        提示词可用{" "}
        <code className="rounded bg-muted px-1 py-0.5 text-[10px]">
          &lt;image1&gt;
        </code>
        、
        <code className="rounded bg-muted px-1 py-0.5 text-[10px]">
          &lt;image2&gt;
        </code>{" "}
        指代对应参考图。
      </p>
      {busy && images.length > 0 ? (
        <p
          aria-live="polite"
          className="flex items-center gap-1.5 text-muted-foreground text-xs"
          role="status"
        >
          <Spinner className="size-3.5" />
          正在上传参考图…
        </p>
      ) : null}
    </div>
  );
}

function VariantSelector({
  onSelect,
  variant,
  variants,
}: {
  onSelect: (v: string) => void;
  variant: string;
  variants: string[];
}) {
  if (!variants.length) {
    return null;
  }
  return (
    <div className="space-y-1.5">
      <span className="font-medium text-sm">生成速度</span>
      <div className="flex flex-wrap gap-1.5">
        <button
          aria-pressed={variant === ""}
          className={cn(
            "h-8 rounded-full border px-3 font-medium text-xs transition",
            variant === ""
              ? "border-foreground bg-foreground text-background"
              : "border-border/80 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground"
          )}
          onClick={() => onSelect("")}
          type="button"
        >
          标准质量
        </button>
        {variants.map((item) => {
          const active = variant === item;
          return (
            <button
              aria-pressed={active}
              className={cn(
                "h-8 rounded-full border px-3 font-medium text-xs transition",
                active
                  ? "border-foreground bg-foreground text-background"
                  : "border-border/80 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground"
              )}
              key={item}
              onClick={() => onSelect(item)}
              type="button"
            >
              <span>{variantLabel(item)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AdvancedSeedSection({
  onChange,
  seed,
}: {
  onChange: (value: string) => void;
  seed: string;
}) {
  const seedInputId = useId();
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-xl border border-border/70 bg-muted/20">
      <button
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-muted-foreground text-xs transition hover:text-foreground"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <span className="font-medium">
          高级选项
          {seed === "" ? null : (
            <span className="ml-1.5 font-normal text-foreground tabular-nums">
              · 种子 {seed}
            </span>
          )}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-3.5 transition-transform duration-150",
            open ? "rotate-180" : ""
          )}
        />
      </button>
      {open ? (
        <div className="border-border/60 border-t px-3 pt-2.5 pb-3">
          <label
            className="mb-1.5 block text-muted-foreground text-xs"
            htmlFor={seedInputId}
          >
            随机种子（留空则自动随机）
          </label>
          <div className="flex items-center gap-1.5">
            <Input
              className="h-8 rounded-lg bg-background text-xs tabular-nums"
              id={seedInputId}
              max={Number.MAX_SAFE_INTEGER}
              min={0}
              onChange={(event) => onChange(event.target.value)}
              placeholder="自动随机"
              step={1}
              type="number"
              value={seed}
            />
            <Button
              aria-label="随机生成种子"
              className="size-8 shrink-0 rounded-lg"
              onClick={() =>
                onChange(String(Math.floor(Math.random() * 2_147_483_647)))
              }
              size="icon"
              title="随机生成种子"
              type="button"
              variant="outline"
            >
              <Dices aria-hidden="true" className="size-3.5" />
            </Button>
            {seed === "" ? null : (
              <Button
                aria-label="清空随机种子"
                className="size-8 shrink-0 rounded-lg"
                onClick={() => onChange("")}
                size="icon"
                title="清空"
                type="button"
                variant="ghost"
              >
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ReferenceOptions({
  model,
  mode,
  onMode,
  onChange,
  onBusy,
  onError,
}: {
  model: ModelOption;
  mode: "t2i" | "edit";
  onMode: (m: "t2i" | "edit") => void;
  onChange: (o: EditOptions) => void;
  onBusy: (b: boolean) => void;
  onError: (e: string) => void;
}) {
  const [images, setImages] = useState<UploadedRef[]>([]);
  const [variant, setVariant] = useState("");
  const [seed, setSeed] = useState("");
  const [busy, setBusy] = useState(false);

  const modes = model.modes?.length ? model.modes : (["t2i"] as const);
  const maxRefs = model.max_refs ?? 0;

  useEffect(() => {
    onChange({
      images: mode === "edit" ? images.map((i) => i.id) : [],
      seed: seed === "" ? undefined : Number(seed),
      variant: variant || undefined,
    });
  }, [images, variant, seed, mode, onChange]);

  const previews = useRef(new Set<string>());
  useEffect(() => {
    const urls = previews.current;
    return () => {
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  async function upload(files: File[]) {
    if (!files.length) {
      return;
    }
    if (images.length + files.length > maxRefs) {
      onError(`此模型最多支持 ${maxRefs} 张参考图。`);
      return;
    }
    if (
      files.some(
        (file) => file.size > MAX_REF_BYTES || !ACCEPTED_TYPES.has(file.type)
      )
    ) {
      onError("仅支持每张不超过 8 MB 的 PNG、JPG、WebP 图片。");
      return;
    }
    onError("");
    setBusy(true);
    onBusy(true);
    const added: UploadedRef[] = [];
    try {
      for (const file of files) {
        // biome-ignore lint/performance/noAwaitInLoops: One encoded upload at a time bounds browser and Worker memory.
        const data_url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("图片读取失败。"));
          reader.readAsDataURL(file);
        });
        const response = await fetch("/api/reference-upload", {
          body: JSON.stringify({ data_url, model: model.id }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        });
        const data = (await response.json()) as {
          image?: string;
          error?: string;
        };
        if (!(response.ok && data.image)) {
          throw new Error(data.error ?? "参考图上传失败。");
        }
        const preview = URL.createObjectURL(file);
        previews.current.add(preview);
        added.push({
          id: data.image,
          name: file.name,
          preview,
        });
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : "参考图上传失败。");
    } finally {
      setImages((current) => [...current, ...added]);
      setBusy(false);
      onBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <ModeToggle busy={busy} mode={mode} modes={modes} onMode={onMode} />
      {mode === "edit" ? (
        <ReferenceUploader
          busy={busy}
          images={images}
          maxRefs={maxRefs}
          onRemove={(id) =>
            setImages((current) => current.filter((item) => item.id !== id))
          }
          onUpload={upload}
        />
      ) : null}
      <VariantSelector
        onSelect={setVariant}
        variant={variant}
        variants={model.variants ?? []}
      />
      <AdvancedSeedSection onChange={setSeed} seed={seed} />
    </div>
  );
}
