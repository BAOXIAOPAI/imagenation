import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { AdminPagination } from "@/components/admin-pagination";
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { listAdminTasks } from "@/lib/admin.functions";
import { taskSearchSchema } from "@/lib/admin-filters";
import { cancelAdminTask, wakeQueue } from "@/lib/admin-ops.functions";
import { formatMoment, taskStatus } from "@/lib/format";

export const Route = createFileRoute("/admin/tasks")({
  component: Tasks,
  loader: ({ deps }) => listAdminTasks({ data: deps }),
  loaderDeps: ({ search }) => search,
  validateSearch: taskSearchSchema,
});

const states = { all: "全部状态", ...taskStatus, cancelled: "已取消" };
type Task = Awaited<ReturnType<typeof listAdminTasks>>["rows"][number];

function Tasks() {
  const { rows, hasMore } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const [state, setState] = useState({ busy: false, error: "", notice: "" });

  async function apply(operation: () => Promise<unknown>, notice: string) {
    setState({ busy: true, error: "", notice: "" });
    try {
      await operation();
      await router.invalidate();
      setState({ busy: false, error: "", notice });
    } catch (error) {
      setState({
        busy: false,
        error: error instanceof Error ? error.message : "操作暂时失败。",
        notice: "",
      });
    }
  }

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-heading text-3xl font-medium tracking-[-0.05em] sm:text-4xl">
          生图任务
        </h2>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={state.busy}
            onClick={() => router.invalidate()}
            size="sm"
            type="button"
            variant="outline"
          >
            刷新
          </Button>
          <Button
            disabled={state.busy}
            onClick={() =>
              apply(() => wakeQueue(), "已检查队列并请求调度器唤醒。")
            }
            size="sm"
            type="button"
            variant="outline"
          >
            唤醒队列
          </Button>
        </div>
      </header>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const next = taskSearchSchema.parse({
            q: form.get("q"),
            state: form.get("state"),
            userId: search.userId,
          });
          navigate({ search: next });
        }}
      >
        <Input
          aria-label="搜索任务"
          className="min-w-40 flex-1"
          defaultValue={search.q}
          key={search.q}
          maxLength={120}
          name="q"
          placeholder="邮箱或任务编号"
        />
        <NativeSelect
          aria-label="任务状态"
          defaultValue={search.state ?? "all"}
          key={search.state}
          name="state"
        >
          {Object.entries(states).map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button type="submit" variant="outline">
          筛选
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        任务记录与图片保留 3 天。查看、下载用户图片会记录管理日志。
        {search.userId ? (
          <Link
            className="ml-2 underline underline-offset-4"
            params={{ id: search.userId }}
            to="/admin/users/$id"
          >
            当前用户详情
          </Link>
        ) : null}
      </p>
      {state.error ? <FieldError>{state.error}</FieldError> : null}
      <p aria-live="polite" className="text-sm">
        {state.notice}
      </p>
      {rows.length ? (
        <ul className="divide-y rounded-3xl border">
          {rows.map((task) => (
            <TaskRow
              busy={state.busy}
              key={task.id}
              onCancel={() =>
                apply(
                  () => cancelAdminTask({ data: task.id }),
                  task.creditCost > 0
                    ? "排队任务已取消，预留积分已退还。"
                    : "排队任务已取消。"
                )
              }
              task={task}
            />
          ))}
        </ul>
      ) : (
        <p className="rounded-3xl border border-dashed p-5 text-sm text-muted-foreground">
          暂无符合条件的生图任务。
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

function TaskRow({
  task,
  onCancel,
  busy,
}: {
  task: Task;
  onCancel: () => void;
  busy: boolean;
}) {
  const cancelled = task.errorCode === "admin_cancelled";
  return (
    <li className="grid gap-2 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={
              task.status === "failed" && !cancelled
                ? "destructive"
                : "secondary"
            }
          >
            {cancelled ? "已取消" : taskStatus[task.status]}
          </Badge>
          <Link
            className="break-all text-sm underline underline-offset-4"
            params={{ id: task.userId }}
            to="/admin/users/$id"
          >
            {task.email}
          </Link>
          <span className="text-xs text-muted-foreground">
            {formatMoment(task.createdAt)}
          </span>
        </div>
        {task.canCancel ? (
          <AlertDialog>
            <AlertDialogTrigger
              render={<Button disabled={busy} size="sm" variant="outline" />}
            >
              取消任务
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>取消这个排队任务？</AlertDialogTitle>
                <AlertDialogDescription>
                  {task.creditCost > 0
                    ? "取消后，预留积分将原路退还给用户。"
                    : "取消后，任务将从队列移除。"}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>保留任务</AlertDialogCancel>
                <AlertDialogAction onClick={onCancel}>
                  确认取消
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : null}
      </div>
      <p className="text-sm">
        {task.model} · {task.resolution} · {task.creditCost} 积分
        {task.refunded ? "（已退还）" : ""}
        {task.key ? ` · ${task.key}` : ""}
      </p>
      <p className="break-all text-xs text-muted-foreground">
        任务编号 {task.id}
        {task.completedAt ? ` · 结束于 ${formatMoment(task.completedAt)}` : ""}
      </p>
      {task.errorMessage ? (
        <p className="text-sm text-muted-foreground">{task.errorMessage}</p>
      ) : null}
      <AdminTaskContent task={task} />
    </li>
  );
}
