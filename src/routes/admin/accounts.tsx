import {
  createFileRoute,
  getRouteApi,
  Link,
  useRouter,
} from "@tanstack/react-router";
import { useRef, useState } from "react";

import { AdminPagination } from "@/components/admin-pagination";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { adjustAccountCredits, listAccounts } from "@/lib/admin.functions";
import { listSearchSchema } from "@/lib/admin-filters";
import { formatMoment } from "@/lib/format";

const adminRoute = getRouteApi("/admin");

export const Route = createFileRoute("/admin/accounts")({
  component: AdminAccounts,
  loader: ({ deps }) => listAccounts({ data: deps }),
  loaderDeps: ({ search }) => search,
  validateSearch: listSearchSchema,
});

function AdminAccounts() {
  const { rows, hasMore } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { session } = adminRoute.useRouteContext();

  return (
    <section>
      <p className="text-muted-foreground text-sm">账号管理</p>
      <h2 className="mt-2 font-heading font-medium text-4xl tracking-[-0.05em]">
        用户管理
      </h2>
      <p className="mt-3 max-w-2xl text-muted-foreground text-sm leading-6">
        查看用户记录与图片，封禁、解封或删除用户，也可以调整积分。管理操作会记录。
      </p>

      <form
        className="mt-6 flex max-w-lg flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const q = String(
            new FormData(event.currentTarget).get("q") ?? ""
          ).trim();
          navigate({ search: { pool: search.pool, q: q || undefined } });
        }}
      >
        <Input
          aria-label="搜索用户"
          className="min-w-40 flex-1"
          defaultValue={search.q}
          key={search.q}
          maxLength={120}
          name="q"
          placeholder="按邮箱、昵称或社区账号搜索"
        />
        <Button type="submit" variant="outline">
          搜索
        </Button>
        <Link
          className={buttonVariants({ variant: "outline" })}
          search={{ q: session.user.email }}
          to="/admin/accounts"
        >
          查找我的账号
        </Link>
      </form>

      <div className="mt-4 flex flex-wrap gap-2">
        {(
          [
            { label: "全部", value: "all" },
            { label: "本站用户", value: "local" },
            { label: "Zenshi 用户", value: "zenshi" },
          ] as const
        ).map((item) => {
          const active = (search.pool ?? "all") === item.value;
          return (
            <Link
              className={buttonVariants({
                size: "sm",
                variant: active ? "default" : "outline",
              })}
              key={item.value}
              search={{
                pool: item.value === "all" ? undefined : item.value,
                q: search.q || undefined,
              }}
              to="/admin/accounts"
            >
              {item.label}
            </Link>
          );
        })}
      </div>

      {rows.length === 0 ? (
        <Empty className="mt-6 border">
          <EmptyHeader>
            <EmptyTitle>没有符合条件的用户。</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="mt-6 divide-y rounded-3xl border">
          {rows.map((account) => (
            <AccountRow
              account={account}
              isSelf={account.id === session.user.id}
              key={account.id}
            />
          ))}
        </ul>
      )}
      <AdminPagination
        hasMore={hasMore}
        onPage={(page) => navigate({ search: { ...search, page } })}
        page={search.page ?? 1}
      />
    </section>
  );
}

type AccountRowProps = {
  account: {
    balance: number;
    banned: boolean;
    createdAt: number;
    email: string;
    externalEmail: string | null;
    externalUsername: string | null;
    id: string;
    name: string;
    role: string;
    userPool: string;
  };
  isSelf: boolean;
};

function AccountRow({ account, isSelf }: AccountRowProps) {
  const router = useRouter();
  const adjustmentRequest = useRef<{
    credits: number;
    note: string;
    requestId: string;
    userId: string;
  } | null>(null);
  const [open, setOpen] = useState(false);
  const [credits, setCredits] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const creditDelta = Number(credits);
  const canSubmit =
    Number.isInteger(creditDelta) &&
    creditDelta !== 0 &&
    creditDelta >= -10_000 &&
    creditDelta <= 10_000 &&
    note.trim().length >= 2;

  async function apply() {
    setBusy(true);
    setError("");
    setNotice("");
    const request = adjustmentRequest.current ?? {
      credits: creditDelta,
      note: note.trim(),
      requestId: crypto.randomUUID(),
      userId: account.id,
    };
    adjustmentRequest.current = request;

    try {
      await adjustAccountCredits({
        data: request,
      });
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "调整失败，请检查输入后重试。"
      );
      setBusy(false);
      return;
    }

    // The server confirmed the mutation. A later refresh failure must never
    // leave the old key available for a second adjustment.
    adjustmentRequest.current = null;
    setCredits("");
    setNote("");
    setOpen(false);
    try {
      await router.invalidate();
    } catch {
      setError("调整已成功，但余额刷新失败，请重新加载页面。");
    }
    setNotice(
      `已为 ${isSelf ? "当前账号" : account.email} ${request.credits > 0 ? "增加" : "扣除"} ${Math.abs(request.credits)} 积分。`
    );
    setBusy(false);
  }

  return (
    <li className="px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block truncate font-medium text-sm">
            {account.name}
            {account.userPool === "zenshi" ? (
              <Badge className="ml-2" variant="secondary">
                Zenshi
              </Badge>
            ) : null}
            {account.role === "admin" ? (
              <Badge className="ml-2" variant="secondary">
                管理员
              </Badge>
            ) : null}
            {isSelf ? (
              <Badge className="ml-2" variant="outline">
                当前账号
              </Badge>
            ) : null}
            {account.banned ? (
              <Badge className="ml-2" variant="destructive">
                已封禁
              </Badge>
            ) : null}
          </span>
          <span className="block truncate text-muted-foreground text-xs">
            {account.userPool === "zenshi"
              ? `${account.externalEmail || account.externalUsername || "Zenshi 社区账号"} (${account.email})`
              : account.email}{" "}
            · 注册于 {formatMoment(account.createdAt)}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-4">
          <span className="font-medium tabular-nums">
            {account.balance} 积分
          </span>
          <Link
            className="text-xs underline underline-offset-4"
            search={{ userId: account.id }}
            to="/admin/ledger"
          >
            流水
          </Link>
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            params={{ id: account.id }}
            to="/admin/users/$id"
          >
            管理 / 详情
          </Link>
          <Button
            className="min-h-9 rounded-full"
            onClick={() => setOpen((value) => !value)}
            size="sm"
            type="button"
            variant="outline"
          >
            调整积分
          </Button>
        </span>
      </div>
      {notice ? (
        <p aria-live="polite" className="mt-2 text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}

      {open ? (
        <div className="mt-4 grid gap-3 rounded-2xl bg-muted/50 p-4 sm:grid-cols-[8rem_1fr_auto]">
          <Input
            aria-label="积分增减"
            disabled={busy || adjustmentRequest.current !== null}
            max={10_000}
            min={-10_000}
            onChange={(event) => setCredits(event.target.value)}
            placeholder="例如 10 或 -4"
            step={1}
            type="number"
            value={credits}
          />
          <Input
            aria-describedby={`credit-note-help-${account.id}`}
            aria-label="调整原因"
            disabled={busy || adjustmentRequest.current !== null}
            maxLength={200}
            minLength={2}
            onChange={(event) => setNote(event.target.value)}
            placeholder="填写原因，将计入积分流水"
            value={note}
          />
          <p
            className="text-xs leading-relaxed text-muted-foreground sm:col-span-3"
            id={`credit-note-help-${account.id}`}
          >
            正数增加积分，负数扣除积分。原因至少填写 2 个字，会记录到积分流水。
          </p>
          <Button
            className="min-h-10 rounded-full"
            disabled={busy || !canSubmit}
            onClick={apply}
            type="button"
          >
            {busy ? <Spinner data-icon="inline-start" /> : null}
            确认调整
          </Button>
          <FieldError className="sm:col-span-3">{error}</FieldError>
        </div>
      ) : null}
    </li>
  );
}
