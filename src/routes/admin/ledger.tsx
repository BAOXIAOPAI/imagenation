import { createFileRoute, Link } from "@tanstack/react-router";
import { AdminPagination } from "@/components/admin-pagination";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { listAdminLedger } from "@/lib/admin.functions";
import {
  ledgerLabels,
  ledgerReasons,
  ledgerSearchSchema,
} from "@/lib/admin-filters";
import { formatMoment } from "@/lib/format";

export const Route = createFileRoute("/admin/ledger")({
  component: Ledger,
  loader: ({ deps }) => listAdminLedger({ data: deps }),
  loaderDeps: ({ search }) => search,
  validateSearch: ledgerSearchSchema,
});

function Ledger() {
  const { rows, hasMore } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <section className="space-y-6">
      <header>
        <h2 className="font-heading text-3xl font-medium tracking-[-0.05em] sm:text-4xl">
          积分流水
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          查看次数卡充值、任务扣费、失败退款和手动调整。
        </p>
      </header>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const q = String(form.get("q") ?? "").trim();
          const reason = ledgerReasons.find(
            (item) => item === form.get("reason")
          );
          navigate({
            search: { q: q || undefined, reason, userId: search.userId },
          });
        }}
      >
        <Input
          aria-label="搜索流水"
          className="min-w-40 flex-1"
          defaultValue={search.q}
          key={search.q}
          maxLength={120}
          name="q"
          placeholder="邮箱、昵称或业务编号"
        />
        <NativeSelect
          aria-label="流水类型"
          defaultValue={search.reason ?? ""}
          key={search.reason}
          name="reason"
        >
          <NativeSelectOption value="">全部类型</NativeSelectOption>
          {ledgerReasons.map((reason) => (
            <NativeSelectOption key={reason} value={reason}>
              {ledgerLabels[reason]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button type="submit" variant="outline">
          筛选
        </Button>
      </form>
      {search.userId ? (
        <Link
          className="text-sm underline underline-offset-4"
          params={{ id: search.userId }}
          to="/admin/users/$id"
        >
          当前用户详情
        </Link>
      ) : null}
      {rows.length ? (
        <ul className="divide-y rounded-3xl border">
          {rows.map((entry) => (
            <li
              className="flex items-start justify-between gap-4 p-4"
              key={entry.id}
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">
                    {ledgerLabels[entry.reason]}
                  </Badge>
                  <span className="break-all text-sm">
                    {entry.user.name || entry.user.email}
                  </span>
                </div>
                <p className="break-all text-xs text-muted-foreground">
                  {entry.user.email} · {formatMoment(entry.createdAt)}
                </p>
                {entry.note ? (
                  <p className="break-words text-sm">{entry.note}</p>
                ) : null}
                <p className="break-all text-xs text-muted-foreground">
                  业务编号 {entry.refId}
                </p>
              </div>
              <span className="shrink-0 font-medium tabular-nums">
                {entry.delta > 0 ? "+" : ""}
                {entry.delta}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-3xl border border-dashed p-5 text-sm text-muted-foreground">
          暂无符合条件的积分变动。
        </p>
      )}
      <AdminPagination
        hasMore={hasMore}
        onPage={(page) => navigate({ search: { ...search, page } })}
        page={search.page ?? 1}
      />
    </section>
  );
}
