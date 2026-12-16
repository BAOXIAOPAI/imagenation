import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ImageIcon } from "lucide-react";
import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { FieldError } from "@/components/ui/field";
import { formatMoment, taskStatus } from "@/lib/format";
import {
  deleteOwnGeneration,
  type GenerationView,
  listGenerations,
} from "@/lib/generation.functions";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/history")({
  component: History,
  head: () => ({ meta: [{ title: "生图历史 · Imagenation" }] }),
  loader: () => listGenerations(),
});

function History() {
  const generations = Route.useLoaderData();
  const router = useRouter();
  const processing = generations?.some(
    (row) => row.status === "running" || row.status === "queued"
  );
  useEffect(() => {
    if (!processing) {
      return;
    }
    const timer = setInterval(() => {
      router.invalidate();
    }, 3000);
    return () => clearInterval(timer);
  }, [processing, router]);

  return (
    <main className="mx-auto max-w-7xl px-5 pt-12 pb-24 sm:px-8">
      <h1 className="font-heading font-medium text-4xl tracking-[-0.05em]">
        生图历史
      </h1>
      <p className="mt-3 text-sm text-muted-foreground">
        生图历史和图片自任务结束起保留 3 天，到期自动清理。请及时下载。
      </p>
      {generations?.length ? (
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {generations.map((generation) => (
            <HistoryCard generation={generation} key={generation.id} />
          ))}
        </div>
      ) : (
        <Empty className="mt-8 min-h-60 border border-dashed">
          <EmptyHeader>
            <EmptyMedia>
              <ImageIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>
              {generations ? "暂时还没有作品" : "登录后查看历史"}
            </EmptyTitle>
            <EmptyDescription>
              {generations
                ? "生成的图片会出现在这里。"
                : "登录即可查看你的图片和任务状态。"}
            </EmptyDescription>
          </EmptyHeader>
          <Link
            className={cn(buttonVariants(), "rounded-full")}
            to={generations ? "/" : "/auth"}
          >
            {generations ? "开始生图" : "登录账号"}
          </Link>
        </Empty>
      )}
    </main>
  );
}

function HistoryCard({ generation }: { generation: GenerationView }) {
  return (
    <article className="flex flex-col gap-3 rounded-3xl border p-4">
      {generation.imageUrl ? (
        <a href={generation.imageUrl} rel="noopener" target="_blank">
          <img
            alt={generation.prompt.slice(0, 120)}
            className="aspect-square w-full rounded-2xl bg-muted object-contain"
            loading="lazy"
            src={generation.imageUrl}
          />
        </a>
      ) : (
        <div className="grid aspect-square place-content-center rounded-2xl bg-muted px-3 text-center text-sm text-muted-foreground">
          {generation.status === "succeeded"
            ? "图片已过期"
            : (generation.errorMessage ?? taskStatus[generation.status])}
        </div>
      )}
      <p className="line-clamp-3 break-words text-sm leading-6">
        {generation.prompt}
      </p>
      <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <span>{formatMoment(generation.createdAt)}</span>
        <span>{generation.resolution}</span>
        <span>
          {generation.refunded ? "积分已退还" : `${generation.creditCost} 积分`}
        </span>
      </p>
      {generation.status === "succeeded" || generation.status === "failed" ? (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="text-muted-foreground">
            {generation.expiresAt
              ? `保留至 ${formatMoment(generation.expiresAt)}`
              : null}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            {generation.imageUrl ? (
              <a
                className="underline underline-offset-4"
                download
                href={`${generation.imageUrl}?download=1`}
              >
                下载图片
              </a>
            ) : null}
            <DeleteHistoryAction id={generation.id} />
          </div>
        </div>
      ) : null}
    </article>
  );
}

function DeleteHistoryAction({ id }: { id: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    setBusy(true);
    setError("");
    try {
      await deleteOwnGeneration({ data: id });
      setOpen(false);
      await router.invalidate();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "暂时无法删除，请稍后再试。"
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog
      onOpenChange={(next) => {
        if (next) {
          setError("");
        }
        if (!busy) {
          setOpen(next);
        }
      }}
      open={open}
    >
      <AlertDialogTrigger render={<Button size="sm" variant="ghost" />}>
        删除记录
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这条生成记录？</AlertDialogTitle>
          <AlertDialogDescription>
            删除后图片和提示词将无法查看，请先下载要保留的图片。积分流水会继续保留。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <FieldError>{error}</FieldError>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={remove}
            variant="destructive"
          >
            {busy ? "正在删除…" : "确认删除"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
