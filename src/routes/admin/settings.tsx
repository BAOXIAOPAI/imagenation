import { createFileRoute, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { StoragePanel } from "@/components/admin-overview";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { saveSettings } from "@/lib/admin.functions";
import { getAdminSettings } from "@/lib/admin-ops.functions";
import { saveAdminMcpSettings } from "@/lib/mcp-access.functions";

export const Route = createFileRoute("/admin/settings")({
  component: Settings,
  loader: () => getAdminSettings(),
});

function Settings() {
  const { settings, storage, mcp } = Route.useLoaderData();
  const router = useRouter();
  const [state, setState] = useState({ busy: false, error: "", notice: "" });

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setState({ busy: true, error: "", notice: "" });
    try {
      await saveSettings({
        data: {
          enabled: values.has("enabled"),
          requireInvitation: values.has("requireInvitation"),
          shopUrl: settings.shop_url,
        },
      });
      await router.invalidate();
      setState({ busy: false, error: "", notice: "设置已保存。" });
    } catch (error) {
      setState({
        busy: false,
        error:
          error instanceof Error ? error.message : "暂时无法保存站点设置。",
        notice: "",
      });
    }
  }

  return (
    <section className="space-y-6">
      <h2 className="font-heading text-3xl font-medium tracking-[-0.05em] sm:text-4xl">
        站点设置
      </h2>
      <form
        className="grid gap-5 rounded-3xl border p-5"
        method="post"
        onSubmit={save}
      >
        <label className="flex items-center gap-2 text-sm">
          <input
            defaultChecked={Boolean(settings.generation_enabled)}
            name="enabled"
            type="checkbox"
          />
          开放全站生图
        </label>
        <p className="text-xs text-muted-foreground">
          暂停后停止接收与发送新任务，已发往上游的任务继续处理。
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            defaultChecked={Boolean(settings.require_invitation)}
            name="requireInvitation"
            type="checkbox"
          />
          开启邀请制注册
        </label>
        <p className="text-xs text-muted-foreground">
          默认开放邮箱注册，邀请码选填；开启后邮箱注册必须填写有效邀请码。不影响
          Zenshi 登录，所有邮箱注册仍需通过人机验证。
        </p>
        <FieldError>{state.error}</FieldError>
        <p aria-live="polite" className="text-sm">
          {state.notice}
        </p>
        <Button
          className="w-fit rounded-full"
          disabled={state.busy}
          type="submit"
        >
          保存站点设置
        </Button>
      </form>
      <McpSettingsForm settings={mcp} />
      <StoragePanel storage={storage} />
    </section>
  );
}

function McpSettingsForm({
  settings,
}: {
  settings: Awaited<ReturnType<typeof getAdminSettings>>["mcp"];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await saveAdminMcpSettings({
        data: {
          dailyLimit: Number(values.get("dailyLimit")),
          enabled: values.has("enabled"),
          requirePass: values.has("requirePass"),
        },
      });
      setNotice("MCP 设置已保存。");
      await router.invalidate();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "无法保存 MCP 设置。"
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-4 text-sm" method="post" onSubmit={save}>
      <h3 className="text-lg font-medium">MCP 接入设置</h3>
      <label>
        <input
          defaultChecked={settings.enabled}
          name="enabled"
          type="checkbox"
        />{" "}
        开放 MCP 服务
      </label>
      <label>
        <input
          defaultChecked={settings.requirePass}
          name="requirePass"
          type="checkbox"
        />{" "}
        仅允许持有效 MCP 日卡的用户调用（默认关闭）
      </label>
      <label htmlFor="mcp-daily-limit">
        普通权限每日生图额度（北京时间，日卡有效时不受此数量限制）
        <Input
          className="mt-2 max-w-40"
          defaultValue={settings.dailyLimit}
          id="mcp-daily-limit"
          min={0}
          name="dailyLimit"
          required
          step={1}
          type="number"
        />
      </label>
      {error ? <FieldError>{error}</FieldError> : null}
      <p aria-live="polite">{notice}</p>
      <Button className="w-fit" disabled={busy} type="submit">
        保存 MCP 设置
      </Button>
    </form>
  );
}
