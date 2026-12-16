import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { AdminTaskContent } from "@/components/admin-task-content";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  deleteAdminUser,
  getAdminUser,
  revokeAdminUserSessions,
  setAdminUserBan,
} from "@/lib/admin-users.functions";
import { formatMoment, taskStatus } from "@/lib/format";
import { grantAdminMcpPass } from "@/lib/mcp-access.functions";

export const Route = createFileRoute("/admin/users/$id")({
  component: UserDetails,
  loader: ({ params }) => getAdminUser({ data: params.id }),
});

const auditLabels: Record<string, string> = {
  "credits.adjusted": "调整积分",
  "mcp.pass_granted": "发放 / 延长 MCP 日卡",
  "user.banned": "封禁账号",
  "user.sessions_revoked": "撤销全部登录",
  "user.unbanned": "解除封禁",
};
type Action = "ban" | "revoke" | "delete" | "grant";

type ManagedUserView = Awaited<ReturnType<typeof getAdminUser>>["user"];

function UserDetails() {
  const { user, tasks, audit } = Route.useLoaderData();
  const protectedUser = user.role !== "customer";
  const banned = user.banned === 1;
  const customerStatus = banned ? "已封禁" : "正常";
  const statusLabel = protectedUser ? "管理员 · 受保护" : customerStatus;
  return (
    <section className="space-y-6">
      <header className="space-y-3">
        <Link
          className="text-sm text-muted-foreground underline underline-offset-4"
          to="/admin/accounts"
        >
          返回用户管理
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="break-words font-heading text-3xl font-medium tracking-[-0.05em] sm:text-4xl">
            {user.name}
          </h2>
          {user.userPool === "zenshi" ? (
            <Badge variant="secondary">Zenshi 用户</Badge>
          ) : null}
          <Badge variant={banned ? "destructive" : "secondary"}>
            {statusLabel}
          </Badge>
        </div>
        {user.userPool === "zenshi" ? (
          <p className="break-all text-sm text-muted-foreground">
            Zenshi 账号：
            {[user.externalUsername, user.externalEmail]
              .filter(Boolean)
              .join(" · ") || "社区用户"}
          </p>
        ) : null}
        <p className="break-all text-sm text-muted-foreground">{user.email}</p>
        <p className="break-all text-xs text-muted-foreground">
          用户编号 {user.id} · 注册于 {formatMoment(user.createdAt)}
        </p>
      </header>
      <div className="flex flex-wrap gap-x-8 gap-y-3 rounded-3xl border p-5 text-sm">
        <p>
          积分余额 <strong className="ml-2 tabular-nums">{user.balance}</strong>
        </p>
        <p>
          有效登录会话{" "}
          <strong className="ml-2 tabular-nums">{user.sessions}</strong>
        </p>
        <p>
          MCP 日卡到期时间：
          {user.mcpExpiresAt === null
            ? "未发放"
            : formatMoment(user.mcpExpiresAt)}
        </p>
        <Link
          className="underline underline-offset-4"
          search={{ userId: user.id }}
          to="/admin/ledger"
        >
          查看积分流水
        </Link>
      </div>
      {banned ? (
        <p className="rounded-2xl bg-muted/50 p-4 text-sm">
          封禁时间：{user.bannedAt ? formatMoment(user.bannedAt) : "—"}；原因：
          {user.banReason || "未填写"}
        </p>
      ) : null}
      <UserControls key={user.id} user={user} />
      <section aria-labelledby="user-tasks-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-medium" id="user-tasks-heading">
            最近生图记录
          </h3>
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            search={{ userId: user.id }}
            to="/admin/tasks"
          >
            查看全部任务
          </Link>
        </div>
        <p className="text-sm text-muted-foreground">
          显示最近 20 条，记录与图片保留 3
          天；进行中任务保留至结算。图片访问会记录管理日志。
        </p>
        {tasks.length ? (
          <ul className="divide-y rounded-3xl border">
            {tasks.map((task) => (
              <li className="space-y-3 p-5" key={task.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">
                    {task.errorCode === "admin_cancelled"
                      ? "已取消"
                      : taskStatus[task.status]}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {formatMoment(task.createdAt)}
                  </span>
                </div>
                <p className="text-sm">
                  {task.model} · {task.resolution} · {task.creditCost} 积分
                  {task.refunded ? "（已退还）" : ""}
                </p>
                <p className="break-all text-xs text-muted-foreground">
                  任务编号 {task.id}
                </p>
                {task.errorMessage ? (
                  <p className="text-sm text-muted-foreground">
                    {task.errorMessage}
                  </p>
                ) : null}
                <AdminTaskContent task={task} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-3xl border border-dashed p-5 text-sm text-muted-foreground">
            暂无保留期内的生图记录。
          </p>
        )}
      </section>
      <section aria-labelledby="user-audit-heading" className="space-y-4">
        <h3 className="text-lg font-medium" id="user-audit-heading">
          最近管理记录
        </h3>
        {audit.length ? (
          <ul className="divide-y rounded-3xl border">
            {audit.map((entry) => (
              <li className="space-y-1 px-5 py-4 text-sm" key={entry.id}>
                <p>
                  {auditLabels[entry.action] ?? entry.action} ·{" "}
                  {entry.actorName}
                </p>
                {entry.detail ? (
                  <p className="break-words text-muted-foreground">
                    {entry.detail}
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  {formatMoment(entry.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">暂无管理操作记录。</p>
        )}
      </section>
    </section>
  );
}

function actionDescription(action: Action | null, banned: boolean) {
  if (action === "grant") {
    return "未持卡或已过期时从现在起生效，尚在有效期内则从原到期时间延长 24 小时。日卡仅解除每日数量限制，生图仍正常扣积分。此操作会记入管理日志。";
  }
  if (action === "delete") {
    return "删除不可撤销，将清除账号、积分和生图记录；图片加入自动清理队列。有进行中任务时不能删除，请先封禁并等待结算。";
  }
  if (action === "ban") {
    return banned
      ? "解除后用户可以重新登录，已取消的任务不会恢复。请填写解除原因。"
      : "立即退出用户全部登录，禁止再次登录和生图。未开始任务会取消并退还积分，已开始任务正常结算。请填写封禁原因。";
  }
  return "退出该用户所有设备的登录。此操作不会封禁账号，用户可以重新登录。";
}

function UserControls({ user }: { user: ManagedUserView }) {
  const router = useRouter();
  const navigate = Route.useNavigate();
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const protectedUser = user.role !== "customer";
  const banned = user.banned === 1;
  const banLabel = banned ? "解除封禁" : "封禁账号";
  const titles = {
    ban: banLabel,
    delete: "删除用户",
    grant: "发放 / 延长 MCP 日卡 24 小时",
    revoke: "撤销全部登录",
  };
  const title = action ? titles[action] : "";
  const valid =
    action === "ban"
      ? reason.trim().length >= 2
      : action !== "delete" ||
        email.trim().toLowerCase() === user.email.toLowerCase();

  function open(next: Action) {
    setAction(next);
    setReason("");
    setEmail("");
    setError("");
    setNotice("");
  }

  async function confirm() {
    if (!action || busy || !valid) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (action === "delete") {
        await deleteAdminUser({
          data: { email: email.trim(), userId: user.id },
        });
      } else if (action === "ban") {
        await setAdminUserBan({
          data: { banned: !banned, reason: reason.trim(), userId: user.id },
        });
      } else if (action === "grant") {
        await grantAdminMcpPass({ data: { userId: user.id } });
      } else {
        await revokeAdminUserSessions({ data: user.id });
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败，请重试。");
      setBusy(false);
      return;
    }
    const deleted = action === "delete";
    setAction(null);
    setNotice(`${title}已完成。`);
    try {
      if (deleted) {
        await navigate({ to: "/admin/accounts" });
      } else {
        await router.invalidate();
      }
    } catch {
      setError("操作已成功，但页面刷新失败，请重新加载页面。");
    }
    setBusy(false);
  }

  return (
    <div className="space-y-3">
      <Button
        disabled={busy || banned}
        onClick={() => open("grant")}
        type="button"
        variant="outline"
      >
        {titles.grant}
      </Button>
      {protectedUser ? (
        <p className="text-sm text-muted-foreground">
          管理员账号受保护。封禁、撤销登录和删除仅适用于普通用户。
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={busy}
            onClick={() => open("ban")}
            type="button"
            variant={banned ? "outline" : "destructive"}
          >
            {banLabel}
          </Button>
          <Button
            disabled={busy}
            onClick={() => open("revoke")}
            type="button"
            variant="outline"
          >
            撤销全部登录
          </Button>
          <Button
            disabled={busy}
            onClick={() => open("delete")}
            type="button"
            variant="outline"
          >
            删除用户
          </Button>
        </div>
      )}
      <p aria-live="polite" className="text-sm">
        {notice}
      </p>
      {!action && error ? <FieldError>{error}</FieldError> : null}
      <AlertDialog
        onOpenChange={(next) => {
          if (!(next || busy)) {
            setAction(null);
          }
        }}
        open={action !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}？</AlertDialogTitle>
            <AlertDialogDescription>
              {actionDescription(action, banned)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="break-all text-sm">操作对象：{user.email}</p>
          {action === "ban" ? (
            <Input
              aria-label={banned ? "解封原因" : "封禁原因"}
              disabled={busy}
              maxLength={200}
              minLength={2}
              onChange={(event) => setReason(event.target.value)}
              placeholder="填写原因，至少 2 个字"
              value={reason}
            />
          ) : null}
          {action === "delete" ? (
            <Input
              aria-label="输入用户邮箱确认删除"
              autoComplete="off"
              disabled={busy}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="输入该用户完整邮箱确认"
              type="email"
              value={email}
            />
          ) : null}
          {error ? <FieldError>{error}</FieldError> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy || !valid}
              onClick={confirm}
              variant={
                action === "delete" || (action === "ban" && !banned)
                  ? "destructive"
                  : "default"
              }
            >
              {busy ? <Spinner data-icon="inline-start" /> : null}确认{title}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
