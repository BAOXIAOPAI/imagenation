import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { listModelsForAdmin, saveModel } from "@/lib/admin.functions";

export const Route = createFileRoute("/admin/models")({
  component: Models,
  loader: () => listModelsForAdmin(),
});

function Models() {
  const models = Route.useLoaderData();
  return (
    <section>
      <h2 className="font-heading font-medium text-4xl tracking-[-0.05em]">
        模型管理
      </h2>
      <p className="mt-3 text-sm text-muted-foreground">
        模型和尺寸由生图通道提供。可以设置面向用户的名称、积分和启用状态。
      </p>
      <Link
        className="mt-2 inline-block text-sm underline underline-offset-4"
        to="/admin/channels"
      >
        查看 MCP 渠道
      </Link>
      {models.length ? (
        <div className="mt-6 divide-y rounded-3xl border">
          {models.map((model) => (
            <ModelRow key={model.id} model={model} />
          ))}
        </div>
      ) : (
        <p className="mt-8 rounded-3xl border border-dashed p-5 text-sm text-muted-foreground">
          暂未发现可配置的模型。
        </p>
      )}
    </section>
  );
}

function ModelRow({
  model,
}: {
  model: Awaited<ReturnType<typeof listModelsForAdmin>>[number];
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    setBusy(true);
    try {
      await saveModel({
        data: {
          cost: Number(form.get("cost")),
          enabled: form.has("enabled"),
          id: model.id,
          label: String(form.get("label")),
        },
      });
      await router.invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  const availability = model.available ? "可用" : "无可用通道";

  return (
    <form
      className="grid gap-3 p-5 sm:grid-cols-[minmax(0,1fr)_7rem_auto_auto] sm:items-end"
      method="post"
      onSubmit={submit}
    >
      <div className="flex flex-wrap items-center gap-2 sm:col-span-4">
        <Badge
          variant={
            model.enabled && !model.available ? "destructive" : "secondary"
          }
        >
          {model.enabled ? availability : "已停用"}
        </Badge>
        <p className="break-all text-xs text-muted-foreground">
          {model.paid === true && (
            <strong className="text-amber-600">付费云端（默认停用） · </strong>
          )}
          {model.id} · {model.sizes.join(" / ") || "无固定尺寸"}
        </p>
      </div>
      <label className="grid gap-2 text-sm" htmlFor={`model-label-${model.id}`}>
        显示名称
        <Input
          defaultValue={model.label}
          id={`model-label-${model.id}`}
          maxLength={80}
          name="label"
          required
        />
      </label>
      <label className="grid gap-2 text-sm" htmlFor={`model-cost-${model.id}`}>
        每张积分
        <Input
          defaultValue={model.cost}
          id={`model-cost-${model.id}`}
          max={10_000}
          min={1}
          name="cost"
          required
          type="number"
        />
      </label>
      <label className="flex min-h-9 items-center gap-2 text-sm">
        <input defaultChecked={model.enabled} name="enabled" type="checkbox" />
        启用模型
      </label>
      <Button className="rounded-full" disabled={busy} type="submit">
        保存模型
      </Button>
      <FieldError className="sm:col-span-4">{error}</FieldError>
    </form>
  );
}
