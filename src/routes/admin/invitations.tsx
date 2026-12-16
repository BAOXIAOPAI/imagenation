import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { Copy, Download } from "lucide-react";
import { useState } from "react";

import { AdminPagination } from "@/components/admin-pagination";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { listSearchSchema } from "@/lib/admin-filters";
import { formatMoment } from "@/lib/format";
import {
  generateInvitationBatch,
  listInvitationBatches,
  viewInvitationBatchCodes,
} from "@/lib/invitation.functions";
import { invitationDay } from "@/lib/invitation-policy";

export const Route = createFileRoute("/admin/invitations")({
  component: Invitations,
  loader: ({ deps }) => listInvitationBatches({ data: deps }),
  loaderDeps: ({ search }) => search,
  validateSearch: listSearchSchema.pick({ page: true }),
});

type GeneratedBatch = Awaited<ReturnType<typeof generateInvitationBatch>>;

function downloadCsv(batch: GeneratedBatch) {
  const blob = new Blob([batch.csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `invitation-codes-${batch.batchId}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function Invitations() {
  const { rows: batches, hasMore, usedToday } = Route.useLoaderData();
  const { page = 1 } = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copyMessage, setCopyMessage] = useState("");
  const [preview, setPreview] = useState<GeneratedBatch | null>(null);
  const [viewingBatchId, setViewingBatchId] = useState("");
  const [viewError, setViewError] = useState("");

  function refreshBatches() {
    return router.invalidate({ filter: (match) => match.routeId === Route.id });
  }

  function showCodes(batch: GeneratedBatch) {
    setCopyMessage("");
    setPreview(batch);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const batch = await generateInvitationBatch({
        data: {
          count: Number(form.get("count")),
          note: String(form.get("note") ?? "").trim(),
        },
      });
      showCodes(batch);
      if (page === 1) {
        await refreshBatches();
      } else {
        await navigate({ search: {}, to: "." });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "生成失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function openBatch(batchId: string) {
    setViewingBatchId(batchId);
    setViewError("");
    try {
      showCodes(await viewInvitationBatchCodes({ data: { batchId } }));
    } catch (cause) {
      setViewError(
        cause instanceof Error ? cause.message : "加载邀请码失败，请重试。"
      );
    } finally {
      setViewingBatchId("");
    }
  }

  async function copyCodes() {
    if (!preview) {
      return;
    }
    try {
      await navigator.clipboard.writeText(preview.codes.join("\n"));
      setCopyMessage("邀请码已复制到剪贴板。");
    } catch {
      setCopyMessage("无法访问剪贴板，请手动复制邀请码。");
    }
  }

  return (
    <section className="space-y-6">
      <header>
        <h2 className="font-heading text-3xl font-medium tracking-[-0.05em] sm:text-4xl">
          内测邀请码
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          每个邀请码只允许注册一个账号。新批次生成后可重新查看或下载。
        </p>
        <p className="mt-2 text-sm">
          今日全站已完成 {usedToday} 个邀请注册（不设全站每日上限）。
        </p>
      </header>

      <form
        className="grid gap-4 rounded-xl border p-5 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:items-end"
        method="post"
        onSubmit={submit}
      >
        <label className="grid gap-2 text-sm" htmlFor="invitation-count">
          生成数量
          <Input
            defaultValue={10}
            id="invitation-count"
            max={500}
            min={1}
            name="count"
            required
            type="number"
          />
        </label>
        <label className="grid gap-2 text-sm" htmlFor="invitation-note">
          批次备注
          <Input
            id="invitation-note"
            maxLength={120}
            name="note"
            placeholder="例如：第一轮体验用户"
          />
        </label>
        <Button disabled={busy || Boolean(viewingBatchId)} type="submit">
          {busy ? "正在生成…" : "批量生成"}
        </Button>
        <FieldError className="sm:col-span-3">{error}</FieldError>
      </form>

      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setPreview(null);
          }
        }}
        open={preview !== null}
      >
        <DialogContent>
          {preview ? (
            <>
              <DialogHeader className="pr-8">
                <DialogTitle>
                  批次邀请码 · {preview.codes.length} 个
                </DialogTitle>
                <DialogDescription>
                  此处显示该批次生成的全部邀请码，已使用的码无法再次注册。
                </DialogDescription>
              </DialogHeader>
              <textarea
                aria-label="批次邀请码"
                className="h-56 w-full rounded-lg border bg-muted/30 p-3 font-mono text-sm leading-6 outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
                readOnly
                value={preview.codes.join("\n")}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={copyCodes}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Copy aria-hidden="true" data-icon="inline-start" />
                  复制
                </Button>
                <Button
                  onClick={() => downloadCsv(preview)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Download aria-hidden="true" data-icon="inline-start" />
                  下载 CSV
                </Button>
                <span aria-live="polite" className="text-muted-foreground">
                  {copyMessage}
                </span>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <section aria-labelledby="invitation-batches-title">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-medium" id="invitation-batches-title">
            邀请码批次
          </h3>
          <Button
            onClick={refreshBatches}
            size="sm"
            type="button"
            variant="outline"
          >
            刷新
          </Button>
        </div>
        <FieldError>{viewError}</FieldError>
        {batches.length ? (
          <ul className="mt-3 divide-y border-y">
            {batches.map((batch) => (
              <li
                className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                key={batch.id}
              >
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">
                    {batch.note || "未命名批次"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatMoment(batch.createdAt)} · 共 {batch.totalCount} 个
                    {batch.memberDay !== null &&
                    batch.memberDay < invitationDay() &&
                    !batch.used
                      ? " · 已过期"
                      : ""}
                  </p>
                  {batch.memberDay !== null && batch.createdBy ? (
                    <Link
                      className="text-xs text-muted-foreground underline"
                      params={{ id: batch.createdBy }}
                      to="/admin/users/$id"
                    >
                      查看邀请人
                    </Link>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  <Badge variant="secondary">未使用 {batch.unused}</Badge>
                  <Badge variant="outline">处理中 {batch.reserved}</Badge>
                  <Badge variant="outline">已使用 {batch.used}</Badge>
                  <Badge variant="outline">已作废 {batch.voided}</Badge>
                  {batch.recoverable ? (
                    <Button
                      disabled={busy || Boolean(viewingBatchId)}
                      onClick={() => openBatch(batch.id)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {viewingBatchId === batch.id ? "加载中…" : "查看邀请码"}
                    </Button>
                  ) : (
                    <span className="self-center text-muted-foreground">
                      旧批次 · 原码无法找回
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 border-y border-dashed py-5 text-sm text-muted-foreground">
            暂无邀请码批次。
          </p>
        )}
        {hasMore || page > 1 ? (
          <AdminPagination
            hasMore={hasMore}
            onPage={(next) => navigate({ search: { page: next }, to: "." })}
            page={page}
          />
        ) : null}
      </section>
    </section>
  );
}
