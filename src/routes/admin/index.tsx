import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { type ReactElement, useState } from "react";
import { z } from "zod";
import {
  ActivityChart,
  MetricCards,
  OperationsAlerts,
  StoragePanel,
} from "@/components/admin-overview";
import { Button, buttonVariants } from "@/components/ui/button";
import { REPORT_RANGES, rangeLabels } from "@/lib/admin-metrics";
import { getAdminOverview } from "@/lib/admin-ops.functions";
import { formatMoment } from "@/lib/format";
import { cn } from "@/lib/utils";

const overviewSearch = z.object({
  range: z.enum(REPORT_RANGES).catch("today").optional(),
});

export const Route = createFileRoute("/admin/")({
  component: Overview,
  loader: ({ deps }) =>
    getAdminOverview({ data: overviewSearch.parse(deps).range ?? "today" }),
  loaderDeps: ({ search }) => search,
  validateSearch: overviewSearch,
});

function Overview(): ReactElement {
  const overview = Route.useLoaderData();
  const { range } = overview;
  const router = useRouter();
  const [refreshing, setRefreshing] = useState(false);
  async function refresh() {
    setRefreshing(true);
    try {
      await router.invalidate();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-heading text-3xl font-medium tracking-[-0.05em] sm:text-4xl">
            运营总览
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            更新于 {formatMoment(overview.report.now)} · 北京时间
          </p>
        </div>
        <Button
          aria-label="刷新运营数据"
          disabled={refreshing}
          onClick={refresh}
          size="sm"
          type="button"
          variant="outline"
        >
          <RefreshCw
            aria-hidden="true"
            className={cn("size-4", refreshing && "animate-spin")}
          />{" "}
          刷新
        </Button>
      </header>
      <nav
        aria-label="统计时段"
        className="flex w-fit flex-wrap gap-1 rounded-full border bg-muted/40 p-1"
      >
        {REPORT_RANGES.map((option) => (
          <Link
            aria-current={range === option ? "true" : undefined}
            className={cn(
              buttonVariants({
                size: "sm",
                variant: range === option ? "default" : "ghost",
              }),
              "rounded-full"
            )}
            key={option}
            search={{ range: option }}
            to="/admin"
          >
            {rangeLabels[option]}
          </Link>
        ))}
      </nav>
      <MetricCards range={range} report={overview.report} />
      <ActivityChart buckets={overview.report.buckets} range={range} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <OperationsAlerts overview={overview} />
        <StoragePanel storage={overview.storage} />
      </div>
    </section>
  );
}
