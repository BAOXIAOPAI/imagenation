import { Link } from "@tanstack/react-router";
import { AlertCircle, ArrowRight, HardDrive } from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import type { ReportRange } from "@/lib/admin-metrics";
import { BACKLOG_WARNING_MS, rangeLabels } from "@/lib/admin-metrics";
import type { getAdminOverview } from "@/lib/admin-ops.functions";
import { formatMoment } from "@/lib/format";
import { cn } from "@/lib/utils";

type Overview = Awaited<ReturnType<typeof getAdminOverview>>;
const number = new Intl.NumberFormat("zh-CN");
const hours = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  timeZone: "Asia/Shanghai",
});
const days = new Intl.DateTimeFormat("zh-CN", {
  day: "numeric",
  month: "numeric",
  timeZone: "Asia/Shanghai",
});

const trendOptions = [
  { key: "submitted", label: "生图提交" },
  { key: "succeeded", label: "生成成功" },
  { key: "failed", label: "生成失败" },
  { key: "signups", label: "新注册用户" },
  { key: "redeemed", label: "卡密兑换" },
  { key: "spent", label: "积分消耗" },
] as const;

type Trend = (typeof trendOptions)[number]["key"];

export function MetricCards({
  range,
  report,
}: {
  range: ReportRange;
  report: Overview["report"];
}) {
  const { snapshot, totals } = report;
  const ended = totals.succeeded + totals.failed;
  const selected = rangeLabels[range];
  const cards = [
    {
      note: `${selected}新增 ${number.format(totals.signups)} 人`,
      title: "注册用户",
      value: number.format(snapshot.users),
    },
    {
      note: "按任务提交时间统计",
      title: `${selected}生图`,
      value: number.format(totals.submitted),
    },
    {
      note: ended
        ? `成功 ${number.format(totals.succeeded)} · 失败 ${number.format(totals.failed)}`
        : "所选时段暂无完成或失败任务",
      title: "任务成功率",
      value: ended ? `${((totals.succeeded / ended) * 100).toFixed(1)}%` : "—",
    },
    {
      note: `处理中 ${number.format(snapshot.running)} 个任务`,
      title: "当前排队",
      value: number.format(snapshot.queued),
    },
    {
      note: `${selected}核销成功`,
      title: "卡密兑换",
      value: number.format(totals.redeemed),
    },
    {
      note: `账户当前可用 ${number.format(snapshot.available)} 积分`,
      title: `${selected}积分消耗`,
      value: number.format(totals.spent),
    },
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
      {cards.map((card) => (
        <div
          className="min-w-0 rounded-2xl border bg-card px-4 py-3 sm:px-5 sm:py-4"
          key={card.title}
        >
          <dt className="text-sm text-muted-foreground">{card.title}</dt>
          <dd className="mt-1 font-heading text-2xl font-medium tabular-nums sm:text-3xl">
            {card.value}
          </dd>
          <dd className="mt-2 text-xs leading-relaxed text-muted-foreground">
            {card.note}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ActivityChart({
  buckets,
  range,
}: {
  buckets: Overview["report"]["buckets"];
  range: ReportRange;
}) {
  const [metric, setMetric] = useState<Trend>("submitted");
  const label =
    trendOptions.find((option) => option.key === metric)?.label ?? "生图提交";
  const formatter = range === "today" ? hours : days;
  const max = Math.max(0, ...buckets.map((bucket) => bucket[metric]));
  const axisMax = Math.ceil(max / 4) * 4;
  const skip = Math.max(1, Math.ceil(buckets.length / 7));

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <CardTitle>业务趋势</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            {range === "today" ? "逐小时统计" : "逐日统计"} · 北京时间
          </p>
        </div>
        <NativeSelect
          aria-label="趋势指标"
          onChange={(event) => {
            const selected = trendOptions.find(
              (option) => option.key === event.target.value
            );
            if (selected) {
              setMetric(selected.key);
            }
          }}
          value={metric}
        >
          {trendOptions.map((option) => (
            <NativeSelectOption key={option.key} value={option.key}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </CardHeader>
      <CardContent>
        {max > 0 ? (
          <>
            <div aria-hidden="true" className="flex gap-3">
              <div className="flex h-44 shrink-0 flex-col justify-between pb-1 text-xs text-muted-foreground tabular-nums">
                {[axisMax, axisMax / 2, 0].map((value) => (
                  <span key={value}>{number.format(value)}</span>
                ))}
              </div>
              <div className="min-w-0 flex-1">
                <div className="relative h-44">
                  <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
                    <div className="border-t border-dashed" />
                    <div className="border-t border-dashed" />
                    <div className="border-t" />
                  </div>
                  <div className="relative flex h-full items-end gap-1 px-1 sm:gap-2">
                    {buckets.map((bucket) => (
                      <div
                        className="flex h-full min-w-0 flex-1 items-end justify-center"
                        key={bucket.start}
                        title={`${formatter.format(bucket.start)} · ${label} ${number.format(bucket[metric])}`}
                      >
                        <div
                          className="w-full max-w-14 rounded-t bg-primary/85"
                          style={{
                            height: `${(bucket[metric] / axisMax) * 100}%`,
                          }}
                        />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="relative mt-2 h-6 px-1 text-[10px] text-muted-foreground sm:text-xs">
                  {buckets.map(
                    (bucket, index) =>
                      index % skip === 0 && (
                        <span
                          className="absolute -translate-x-1/2 whitespace-nowrap"
                          key={bucket.start}
                          style={{
                            left: `${buckets.length < 4 ? ((index + 0.5) / buckets.length) * 100 : Math.max(4, Math.min(96, ((index + 0.5) / buckets.length) * 100))}%`,
                          }}
                        >
                          {formatter.format(bucket.start)}
                        </span>
                      )
                  )}
                </div>
              </div>
            </div>
            <details className="mt-2 rounded-xl border px-3 py-2 text-sm">
              <summary className="cursor-pointer">查看{label}明细</summary>
              <table className="mt-2 w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2">时段</th>
                    <th className="py-2 text-right">{label}</th>
                  </tr>
                </thead>
                <tbody>
                  {buckets.map((bucket) => (
                    <tr className="border-b last:border-b-0" key={bucket.start}>
                      <td className="py-2">{formatter.format(bucket.start)}</td>
                      <td className="py-2 text-right tabular-nums">
                        {number.format(bucket[metric])}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </>
        ) : (
          <p className="grid min-h-44 place-items-center rounded-2xl border border-dashed px-4 text-center text-sm text-muted-foreground">
            所选时段暂无{label}记录。
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function formatBytes(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB"];
  const exponent = Math.min(
    units.length - 1,
    Math.floor(Math.log2(Math.max(1, bytes)) / 10)
  );
  return `${number.format(Math.round((bytes / 1024 ** exponent) * 100) / 100)} ${units[exponent]}`;
}

export function StoragePanel({ storage }: { storage: Overview["storage"] }) {
  const { limit, usage } = storage;
  const ratio = usage && limit ? usage.bytes / limit : null;
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle className="flex items-center gap-2">
          <HardDrive aria-hidden="true" className="size-4" />
          图片存储
        </CardTitle>
        <Badge variant={storage.reachable ? "secondary" : "destructive"}>
          {storage.reachable ? "R2 可访问" : "R2 访问异常"}
        </Badge>
      </CardHeader>
      <CardContent>
        {usage && limit && ratio !== null ? (
          <>
            <p className="text-xl font-medium tabular-nums">
              {formatBytes(usage.bytes)}{" "}
              <span className="text-sm font-normal text-muted-foreground">
                / {formatBytes(limit)}
              </span>
            </p>
            <div
              aria-label="应用图片存储预算"
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={Math.min(100, Math.round(ratio * 100))}
              className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
              role="progressbar"
            >
              <div
                className={cn(
                  "h-full rounded-full",
                  ratio >= 0.8 ? "bg-amber-600" : "bg-primary"
                )}
                style={{ width: `${Math.min(100, ratio * 100)}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {number.format(usage.objects)} 个已登记对象 · 包含上传预留
            </p>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            {usage
              ? `已登记 ${formatBytes(usage.bytes)}。`
              : "暂时无法读取容量记录。"}{" "}
            {limit
              ? `应用上限为 ${formatBytes(limit)}。`
              : "应用存储上限配置无效。"}
          </p>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          生图历史和图片保留 3 天，任务统计仅包含留存记录。此处显示应用预算。
        </p>
      </CardContent>
    </Card>
  );
}

type Alert = {
  message: string;
  action: "keys" | "queue" | "failed" | "settings";
};
function collectAlerts({
  report,
  keys,
  generationEnabled,
  unavailableModels,
  availableModels,
  storage,
}: Overview): Alert[] {
  const alerts: Alert[] = [];
  const { now, snapshot, totals } = report;
  if (!generationEnabled) {
    alerts.push({
      action: "settings",
      message: "全站生图已暂停，当前不会接受新任务。",
    });
  }
  if (!keys) {
    alerts.push({ action: "keys", message: "暂时无法读取 MCP 调度器状态。" });
  }
  const blocked =
    keys?.filter((key) => key.enabled && key.health === "paused").length ?? 0;
  if (blocked) {
    alerts.push({
      action: "keys",
      message: `${blocked} 个启用通道连接异常，请检查认证或配置。`,
    });
  }
  const cooling =
    keys?.filter(
      (key) => key.enabled && key.cooldownUntil > now && key.health !== "paused"
    ).length ?? 0;
  if (cooling) {
    alerts.push({
      action: "keys",
      message: `${cooling} 个通道处于冷却中，调度器会按配额等待。`,
    });
  }
  if (generationEnabled && availableModels === 0) {
    alerts.push({
      action: "keys",
      message: "当前没有可用的生图模型，请检查模型与通道。",
    });
  }
  if (unavailableModels) {
    alerts.push({
      action: "keys",
      message: `${unavailableModels} 个已启用模型没有可用通道。`,
    });
  }
  const oldest = snapshot.oldestQueuedAt;
  if (
    snapshot.queued >= 10 ||
    (oldest !== null && now - oldest >= BACKLOG_WARNING_MS)
  ) {
    alerts.push({
      action: "queue",
      message:
        oldest === null
          ? "排队任务增多，请检查调度器。"
          : `${snapshot.queued} 个任务排队，最早提交于 ${formatMoment(oldest)}。`,
    });
  }
  if (totals.failed) {
    alerts.push({
      action: "failed",
      message: `所选时段有 ${totals.failed} 个生成失败。失败任务的预留积分会原路退还。`,
    });
  }
  if (!(storage.reachable && storage.usage && storage.limit)) {
    alerts.push({
      action: "settings",
      message: "图片存储访问、用量记录或上限配置异常，请查看设置。",
    });
  }
  if (
    storage.usage &&
    storage.limit &&
    storage.usage.bytes >= storage.limit * 0.8
  ) {
    alerts.push({
      action: "settings",
      message: "图片存储已达到应用上限的 80%，请关注容量。",
    });
  }
  return alerts;
}

function AlertAction({ action }: { action: Alert["action"] }) {
  const className = "shrink-0 text-xs font-medium underline underline-offset-4";
  if (action === "keys") {
    return (
      <Link className={className} to="/admin/channels">
        查看通道
      </Link>
    );
  }
  if (action === "settings") {
    return (
      <Link className={className} to="/admin/settings">
        查看设置
      </Link>
    );
  }
  const state = action === "queue" ? "queued" : "failed";
  return (
    <Link className={className} search={{ state }} to="/admin/tasks">
      查看任务
    </Link>
  );
}

export function OperationsAlerts({ overview }: { overview: Overview }) {
  const alerts = collectAlerts(overview);
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>运行提醒</CardTitle>
        <Link
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          to="/admin/channels"
        >
          通道状态
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </Link>
      </CardHeader>
      <CardContent>
        {alerts.length ? (
          <ul className="divide-y rounded-xl border">
            {alerts.map((alert) => (
              <li
                className="flex items-start gap-3 px-3 py-2.5"
                key={alert.message}
              >
                <AlertCircle
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
                />
                <span className="flex-1 text-sm leading-relaxed">
                  {alert.message}
                </span>
                <AlertAction action={alert.action} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            当前没有需要处理的异常。
          </p>
        )}
      </CardContent>
    </Card>
  );
}
