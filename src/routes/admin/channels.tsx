import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError } from "@/components/ui/field";
import { toggleKey } from "@/lib/admin.functions";
import { getAdminKeyPool, recheckChannel } from "@/lib/admin-ops.functions";
import { formatMoment } from "@/lib/format";
import type { KeyStatus } from "@/lib/scheduler";

export const Route = createFileRoute("/admin/channels")({
  component: Channels,
  loader: () => getAdminKeyPool(),
});

const failureLabels: Record<string, string> = {
  auth: "认证失败",
  config: "配置异常",
  image: "图片响应异常",
  internal: "服务异常",
  protocol: "协议响应异常",
  rate: "上游限流",
  rejected: "上游拒绝请求",
  timeout: "连接超时",
  upstream: "上游暂不可用",
};

function channelState(key: KeyStatus, now: number) {
  if (!key.enabled) {
    return "已停用";
  }
  if (key.health === "paused") {
    return "连接异常";
  }
  if (key.cooldownUntil > now) {
    return "冷却中";
  }
  return key.models.length ? "可用" : "等待发现";
}

function Channels() {
  const { keys, now } = Route.useLoaderData();
  const router = useRouter();
  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-heading text-3xl font-medium tracking-[-0.05em] sm:text-4xl">
            MCP 渠道
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            停用通道后停止分配新任务，已分配的任务仍由原通道查询。
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            className="text-sm underline underline-offset-4"
            to="/admin/models"
          >
            模型管理
          </Link>
          <Button
            onClick={() => router.invalidate()}
            size="sm"
            type="button"
            variant="outline"
          >
            刷新状态
          </Button>
        </div>
      </header>
      {keys?.length ? (
        <div className="grid gap-4">
          {keys.map((key) => (
            <ChannelCard channel={key} key={key.id} now={now} />
          ))}
        </div>
      ) : (
        <div className="rounded-3xl border border-dashed p-5">
          <p className="text-sm text-muted-foreground">
            {keys ? "暂无配置的 MCP 通道。" : "调度器暂时无法访问。"}
          </p>
        </div>
      )}
    </section>
  );
}

function ChannelCard({ channel, now }: { channel: KeyStatus; now: number }) {
  const router = useRouter();
  const [state, setState] = useState({ busy: false, error: "", notice: "" });
  const status = channelState(channel, now);

  async function apply(operation: () => Promise<unknown>, notice: string) {
    setState({ busy: true, error: "", notice: "" });
    try {
      await operation();
      await router.invalidate();
      setState({ busy: false, error: "", notice });
    } catch (error) {
      setState({
        busy: false,
        error: error instanceof Error ? error.message : "通道操作暂时失败。",
        notice: "",
      });
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <CardTitle className="flex items-center gap-2">
            {channel.name}
            <Badge
              variant={status === "连接异常" ? "destructive" : "secondary"}
            >
              {status}
            </Badge>
          </CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            {channel.id} · 共享组 {channel.groupId}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={
              state.busy || !channel.enabled || channel.cooldownUntil > now
            }
            onClick={() =>
              apply(
                () => recheckChannel({ data: channel.id }),
                "检查已完成，结果已刷新。"
              )
            }
            size="sm"
            type="button"
            variant="outline"
          >
            检查连接
          </Button>
          <Button
            disabled={state.busy}
            onClick={() =>
              apply(
                () =>
                  toggleKey({
                    data: { enabled: !channel.enabled, id: channel.id },
                  }),
                channel.enabled ? "通道已停用。" : "通道已启用。"
              )
            }
            size="sm"
            type="button"
            variant="outline"
          >
            {channel.enabled ? "停用" : "启用"}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">
              活跃任务 / 独立并发
            </dt>
            <dd className="mt-1 tabular-nums">
              {channel.active} / {channel.concurrency}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              累计调用 / 通道错误
            </dt>
            <dd className="mt-1 tabular-nums">
              {channel.calls} / {channel.failures}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              单通道调用 / 提交间隔
            </dt>
            <dd className="mt-1">
              {channel.callIntervalMs / 1000} 秒 /{" "}
              {channel.submitIntervalMs / 1000} 秒
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              共享组并发 / 调用 / 提交间隔
            </dt>
            <dd className="mt-1">
              {channel.groupConcurrency} 个 /{" "}
              {channel.groupCallIntervalMs / 1000} 秒 /{" "}
              {channel.groupSubmitIntervalMs / 1000} 秒
            </dd>
          </div>
          {channel.nextSubmitAt > now ? (
            <div>
              <dt className="text-xs text-muted-foreground">最早可再次提交</dt>
              <dd className="mt-1">{formatMoment(channel.nextSubmitAt)}</dd>
            </div>
          ) : null}
          {channel.lastError ? (
            <div>
              <dt className="text-xs text-muted-foreground">最近一次失败</dt>
              <dd className="mt-1">
                {failureLabels[channel.lastError] ?? "通道请求异常"}
                {channel.lastFailureAt
                  ? ` · ${formatMoment(channel.lastFailureAt)}`
                  : ""}
              </dd>
            </div>
          ) : null}
        </dl>
        <div className="border-t pt-4">
          <p className="text-sm font-medium">
            支持的模型{" "}
            <span className="font-normal text-muted-foreground">
              ({channel.models.length})
            </span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {channel.modelCheckedAt
              ? `最近发现于 ${formatMoment(channel.modelCheckedAt)}`
              : "暂无发现记录"}
          </p>
          {channel.models.length ? (
            <ul className="mt-2 flex flex-wrap gap-2">
              {channel.models.map((model) => (
                <li key={model.id}>
                  <Badge variant="outline">
                    {model.label} · {model.sizes.length} 个尺寸
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <FieldError>{state.error}</FieldError>
        <p aria-live="polite" className="text-sm">
          {state.notice}
        </p>
      </CardContent>
    </Card>
  );
}
