import { createFileRoute, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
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
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  generateBatch,
  getCardAdmin,
  invalidateCode,
  savePack,
} from "@/lib/admin.functions";
import { formatMoment } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/admin/purchases")({
  component: CardAdmin,
  loader: () => getCardAdmin(),
});

const cardStates: Record<string, string> = {
  redeemed: "已核销",
  unused: "未使用",
  void: "已作废",
};

function CardAdmin() {
  const { packs, batches, cards } = Route.useLoaderData();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editId, setEditId] = useState("");
  const [openBatch, setOpenBatch] = useState("");
  const editing = packs.find((pack) => pack.id === editId);
  const available = packs.filter((pack) => pack.enabled);

  async function apply(operation: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await operation();
      await router.invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  function submitPack(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const form = event.currentTarget;
    apply(async () => {
      await savePack({
        data: {
          credits: Number(data.get("credits")),
          enabled: data.has("enabled"),
          id: editing?.id,
          mcpPassHours: Number(data.get("mcpPassHours")),
          name: String(data.get("name")),
          price: String(data.get("price")),
          purchaseUrl: String(data.get("purchaseUrl")),
        },
      });
      setEditId("");
      form.reset();
    });
  }

  function submitBatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    apply(async () => {
      const batch = await generateBatch({
        data: {
          count: Number(data.get("count")),
          packageId: String(data.get("packageId")),
        },
      });
      setOpenBatch(batch.id);
    });
  }

  return (
    <section>
      <h2 className="font-heading font-medium text-4xl tracking-[-0.05em]">
        套餐与兑换码
      </h2>
      <FieldError className="mt-4">{error}</FieldError>
      <form
        className="mt-6 grid gap-4 rounded-3xl border p-5 sm:grid-cols-3"
        key={editId}
        method="post"
        onSubmit={submitPack}
      >
        <h3 className="font-heading font-medium text-xl sm:col-span-3">
          {editing ? "编辑套餐" : "创建套餐"}
        </h3>
        <label className="grid gap-2 text-sm" htmlFor="pack-name">
          套餐名称
          <Input
            defaultValue={editing?.name}
            id="pack-name"
            maxLength={60}
            name="name"
            required
          />
        </label>
        <label className="grid gap-2 text-sm" htmlFor="pack-price">
          展示价格
          <Input
            defaultValue={editing?.display_price}
            id="pack-price"
            maxLength={50}
            name="price"
            placeholder="¥9.90"
            required
          />
        </label>
        <label className="grid gap-2 text-sm" htmlFor="pack-credits">
          兑换积分
          <Input
            defaultValue={editing?.credits}
            id="pack-credits"
            max={100_000}
            min={0}
            name="credits"
            required
            step={1}
            type="number"
          />
        </label>
        <label className="grid gap-2 text-sm" htmlFor="pack-mcp-pass-hours">
          MCP 通行时长（小时）
          <Input
            defaultValue={editing?.mcp_pass_hours ?? 0}
            id="pack-mcp-pass-hours"
            max={8760}
            min={0}
            name="mcpPassHours"
            required
            step={1}
            type="number"
          />
        </label>
        <p className="text-sm text-muted-foreground sm:col-span-2">
          积分与通行时长至少一项大于 0，可创建 0 积分、24 小时的纯通行套餐。
          通行时长仅解除 MCP 每日 50 次数量限制，仍正常扣积分。
        </p>
        <label
          className="grid gap-2 text-sm sm:col-span-3"
          htmlFor="pack-purchase-url"
        >
          购买链接（可选）
          <Input
            defaultValue={editing?.purchaseUrl}
            id="pack-purchase-url"
            maxLength={1000}
            name="purchaseUrl"
            placeholder="https://"
            type="url"
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            defaultChecked={editing ? Boolean(editing.enabled) : true}
            name="enabled"
            type="checkbox"
          />
          上架套餐
        </label>
        <div className="flex gap-2 sm:col-span-2">
          <Button className="rounded-full" disabled={busy} type="submit">
            {editing ? "保存套餐" : "创建套餐"}
          </Button>
          {editing ? (
            <Button
              className="rounded-full"
              onClick={() => setEditId("")}
              type="button"
              variant="outline"
            >
              取消编辑
            </Button>
          ) : null}
        </div>
      </form>
      {packs.length ? (
        <ul className="mt-4 divide-y rounded-3xl border">
          {packs.map((pack) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 p-4 text-sm"
              key={pack.id}
            >
              <span>
                {pack.name} · {pack.display_price} · {pack.credits} 积分 · MCP
                通行 {pack.mcp_pass_hours} 小时 ·{" "}
                {pack.enabled ? "已上架" : "已下架"}
              </span>
              <Button
                className="rounded-full"
                onClick={() => setEditId(pack.id)}
                size="sm"
                type="button"
                variant="outline"
              >
                编辑
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="mt-8 grid gap-4 rounded-3xl border p-5 sm:grid-cols-[minmax(0,1fr)_8rem_auto] sm:items-end"
        method="post"
        onSubmit={submitBatch}
      >
        <h3 className="font-heading font-medium text-xl sm:col-span-3">
          批量生成兑换码
        </h3>
        <label className="grid gap-2 text-sm" htmlFor="batch-package">
          选择套餐
          <NativeSelect id="batch-package" name="packageId" required>
            <NativeSelectOption value="">请选择</NativeSelectOption>
            {available.map((pack) => (
              <NativeSelectOption key={pack.id} value={pack.id}>
                {pack.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <label className="grid gap-2 text-sm" htmlFor="batch-count">
          数量（1–50）
          <Input
            defaultValue={10}
            id="batch-count"
            max={50}
            min={1}
            name="count"
            required
            type="number"
          />
        </label>
        <Button
          className="rounded-full"
          disabled={busy || !available.length}
          type="submit"
        >
          生成兑换码
        </Button>
      </form>
      <h3 className="mt-8 font-heading font-medium text-xl">兑换码批次</h3>
      {batches.length ? (
        <ul className="mt-3 divide-y rounded-3xl border">
          {batches.map((batch) => (
            <li className="p-4" key={batch.id}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{batch.package_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatMoment(batch.created_at)} · {batch.unused} 未使用 ·{" "}
                    {batch.redeemed} 已核销 · {batch.voided} 已作废
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    className="rounded-full"
                    onClick={() =>
                      setOpenBatch(openBatch === batch.id ? "" : batch.id)
                    }
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {openBatch === batch.id ? "收起" : "查看卡密状态"}
                  </Button>
                  {batch.unused ? (
                    <a
                      className={cn(
                        buttonVariants({ size: "sm", variant: "outline" }),
                        "rounded-full"
                      )}
                      href={`/api/admin/batches/${batch.id}`}
                    >
                      导出 CSV
                    </a>
                  ) : null}
                </div>
              </div>
              {openBatch === batch.id ? (
                <ul className="mt-3 divide-y rounded-2xl bg-muted/50 px-3">
                  {cards
                    .filter((card) => card.batch_id === batch.id)
                    .map((card) => (
                      <li
                        className="flex items-center justify-between gap-3 py-2 text-sm"
                        key={card.id}
                      >
                        <span>
                          尾号 {card.hint} · {card.credits} 积分 · MCP 通行{" "}
                          {card.mcp_pass_hours} 小时 ·{" "}
                          {cardStates[card.state] ?? card.state}
                        </span>
                        {card.state === "unused" ? (
                          <AlertDialog>
                            <AlertDialogTrigger
                              render={
                                <Button
                                  className="rounded-full"
                                  disabled={busy}
                                  size="sm"
                                  variant="ghost"
                                />
                              }
                            >
                              作废
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>
                                  作废兑换码 {card.hint}？
                                </AlertDialogTitle>
                                <AlertDialogDescription>
                                  作废后，此兑换码将无法核销。
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>取消</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() =>
                                    apply(() =>
                                      invalidateCode({ data: card.id })
                                    )
                                  }
                                >
                                  确认作废
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        ) : null}
                      </li>
                    ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">暂未生成兑换码。</p>
      )}
    </section>
  );
}
