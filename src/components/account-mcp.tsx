import { useRouter } from "@tanstack/react-router";
import { Copy } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatMoment } from "@/lib/format";
import {
  createAccountMcpKey,
  type loadAccountMcp,
  revokeAccountMcpKey,
} from "@/lib/mcp-access.functions";

type AccountMcp = Awaited<ReturnType<typeof loadAccountMcp>>;
type PanelProps = { account: AccountMcp; onRefresh?: () => Promise<void> };

const resultPolicy =
  "图片在任务完成后 15 分钟内只能领取一次，领取后即删除，不进入网页历史。领取响应丢失也无法重新领取，请立即保存。";

function passPolicy(dailyLimit: number) {
  return `MCP 日卡生效期间可解除每日 ${dailyLimit} 次限制，生图仍按模型价格扣除积分；账号并发、请求频率及其他安全限制仍然有效。`;
}

function accessStatus(quota: AccountMcp["quota"]) {
  const site = `站点：${quota.enabled ? "已开放" : "未开放"}`;
  if (quota.passActive && quota.expiresAt !== null) {
    return `${site} · MCP 日卡生效中（已解除每日 ${quota.dailyLimit} 次限制，正常消耗积分 · 北京时间 ${formatMoment(quota.expiresAt)} 到期）`;
  }
  if (quota.requirePass) {
    return `${site} · 需要有效的 MCP 日卡（${quota.expiresAt === null ? "暂无有效日卡" : "日卡已过期"}）`;
  }
  return `${site} · 普通权限（每日 ${quota.dailyLimit} 张，已用 ${quota.used} / ${quota.dailyLimit}，剩余 ${quota.remaining}）· 兑换 MCP 日卡可解除每日 ${quota.dailyLimit} 次限制`;
}

function connectionGuide(url: string, quota: AccountMcp["quota"]) {
  const config = JSON.stringify(
    {
      mcpServers: {
        imagenation: {
          headers: { Authorization: "Bearer <你的API_KEY>" },
          type: "http",
          url,
        },
      },
    },
    null,
    2
  );
  const command = [
    `curl --request POST '${url.replaceAll("'", "'\\''")}'`,
    '  -H "Authorization: Bearer $IMAGENATION_MCP_KEY"',
    '  -H "Content-Type: application/json"',
    '  -H "Accept: application/json, text/event-stream"',
    `  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'`,
  ].join(" \\\n");
  const prompt = [
    "请帮我在当前 AI 客户端接入 Imagenation 的 Streamable HTTP MCP 服务。参考以下配置，保留我已配置的其他服务：",
    config,
    "<你的API_KEY> 是占位符，我会在可信客户端的密钥设置中自行替换。不要让我把真实密钥发到聊天里，也不要把它写入 URL 或输出到日志。",
    "连接后只调用 get_quota 查看积分余额、MCP 日卡及今日额度：daily_limit 为普通权限每日上限，daily_limit_exempt=true 表示日卡免除每日限制，此时 limit 和 remaining 均为 null，不代表积分免费。再调用 list_models 列出可用模型、尺寸和积分价格。验证连接时不要生图。",
    "需要生图时先让我确认提示词、模型、尺寸、张数和积分总价。单张用 generate_image（model、size、prompt），批量用 batch_generate_images（images 数组，1–5 张，按顺序执行）。重试提交要复用同一 idempotency_key 和相同参数。",
    "请先看 list_models 的 modes、max_refs 和 variants。改图用 mode=edit，先用 upload_image 上传 base64 或 data_url（PNG/JPG/WebP，每张最多 8 MB），将返回的本站 image 编号填入 image 或 images，24 小时有效，不占本站 R2。也可直接传 base64 或 data_url。多张大图请逐张上传。批量时每个任务单独填写。qwen21 最多 4 图，可选 variant=turbo（快速 8 步）和整数 seed。h3img 只支持改图，最多 16 图，可省略 size。提示词用 <image1>、<image2> 指代。",
    `用 get_task 按 task_id 查询进度；状态为 done 后，用 get_result 领取并立即保存图片。${resultPolicy}`,
    `${accessStatus(quota)}。${passPolicy(quota.dailyLimit)}普通权限按北京时间零点重置，同一账号的所有密钥共享。日卡期间的用量也会记录；到期后恢复普通额度限制，若当日已用达到上限，需等待次日或续卡。技术失败退回积分与提交当天额度，内容审核拒绝不退。`,
    "我的画图需求是：【在这里填写画面内容、风格、尺寸与张数】。若尚未填写，请先询问我，不要擅自提交。若当前助手不能配置远程 MCP 或自定义 Header，请明确说明限制并指导我在支持的客户端配置，不能声称已连接。",
  ].join("\n\n");
  return { command, config, prompt };
}

function CopyButton({ label, value }: { label: string; value: string }) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("已复制");
    } catch {
      setFeedback("无法访问剪贴板，请手动选择对应文本复制。");
    }
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button onClick={copy} size="sm" type="button" variant="outline">
        <Copy aria-hidden="true" />
        {label}
      </Button>
      <span aria-live="polite" className="text-muted-foreground text-xs">
        {feedback}
      </span>
    </span>
  );
}

function ConnectionSteps({ url, quota }: Pick<AccountMcp, "url" | "quota">) {
  const { command, config, prompt } = connectionGuide(url, quota);
  return (
    <>
      <section className="min-w-0 space-y-2 border-t pt-4">
        <h3 className="font-medium">第二步 · 连接 MCP 客户端</h3>
        <div className="flex flex-wrap items-center gap-2">
          <span>专属连接 URL</span>
          <CopyButton label="复制 URL" value={url} />
        </div>
        <code className="block select-all break-all">{url}</code>
        <p>
          连接方式选 Streamable HTTP，密钥填在 Authorization 请求头中，不要拼到
          URL。
        </p>
        <p>
          Claude Desktop / Cursor / Cherry Studio 等支持远程 MCP 的客户端：在
          MCP 或工具设置中添加服务，传输类型选 HTTP，填入上方 URL，再添加
          Header：<code>Authorization: Bearer {"<你的API_KEY>"}</code>。
        </p>
        <p className="text-muted-foreground">
          下方为通用 Streamable HTTP JSON
          模板。不同客户端版本的配置字段或远程服务支持可能不同；不接受 JSON
          时，按上方 URL + Header 方式填写。Claude / ChatGPT / Cursor /
          豆包等仅支持 MCP
          且允许该鉴权方式的版本可连接，单独发送提示词不会自动开通工具能力。
        </p>
        <details>
          <summary className="cursor-pointer font-medium">
            连接示例：JSON 配置与 curl 验证
          </summary>
          <div className="mt-3 space-y-2">
            <p>
              在可信客户端配置中将 <code>{"<你的API_KEY>"}</code>{" "}
              替换为已保存的密钥。
            </p>
            <CopyButton label="复制 JSON 配置" value={config} />
            <pre className="overflow-x-auto rounded-xl bg-muted p-3 text-xs">
              {config}
            </pre>
            <p>
              终端验证：先在本地设置环境变量 <code>IMAGENATION_MCP_KEY</code>
              。下方命令仅初始化连接，不消耗生图积分。
            </p>
            <CopyButton label="复制 curl 命令" value={command} />
            <pre className="overflow-x-auto rounded-xl bg-muted p-3 text-xs">
              {command}
            </pre>
          </div>
        </details>
      </section>
      <section className="min-w-0 space-y-2 border-t pt-4">
        <h3 className="font-medium">第三步 · 把接入提示词交给 AI</h3>
        <p>
          将提示词粘贴到支持 MCP 的 AI 客户端。它包含你的专属
          URL，不含真实密钥；只在可信客户端设置中填写密钥。
        </p>
        <CopyButton label="复制 AI 接入提示词" value={prompt} />
        <details>
          <summary className="cursor-pointer font-medium">
            查看提示词与七个工具的用法
          </summary>
          <pre className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-muted p-3 text-xs leading-relaxed">
            {prompt}
          </pre>
        </details>
      </section>
    </>
  );
}

function KeyManagement({
  keys,
  onRefresh,
}: Pick<AccountMcp, "keys"> & Pick<PanelProps, "onRefresh">) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);

  async function refresh() {
    try {
      await (onRefresh ? onRefresh() : router.invalidate());
    } catch {
      setError("操作已成功，密钥列表未刷新。请保存新密钥后重新加载页面。");
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || secret || !name.trim()) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const issued = await createAccountMcpKey({ data: { name: name.trim() } });
      setConfirmId(null);
      setSecret(issued.secret);
      setName("");
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法创建密钥。");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(keyId: string) {
    if (busy) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      await revokeAccountMcpKey({ data: { keyId } });
      setConfirmId(null);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法撤销密钥。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="min-w-0 space-y-2 border-t pt-4">
      <h3 className="font-medium">第一步 · 准备 API 密钥</h3>
      <p>已有完整密钥可直接使用；若未保存，可为此客户端创建一把新密钥。</p>
      <form className="flex flex-wrap items-center gap-2" onSubmit={create}>
        <Input
          aria-label="密钥名称"
          className="max-w-xs"
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          placeholder="密钥名称，例如：工作电脑"
          required
          value={name}
        />
        <Button
          disabled={busy || Boolean(secret) || !name.trim()}
          type="submit"
        >
          创建密钥
        </Button>
      </form>
      {secret ? (
        <div aria-live="polite" className="space-y-2 border-l-2 pl-3">
          <p>
            完整密钥仅显示这一次，请立即保存。不要放进连接 URL
            或分享给他人。复制下方配置或提示词后，可在可信客户端本地用这把密钥替换占位符；隐藏后只能使用已保存的密钥，或重新创建。
          </p>
          <code className="block select-all break-all">{secret}</code>
          <CopyButton label="复制完整密钥" value={secret} />{" "}
          <Button
            onClick={() => setSecret("")}
            size="sm"
            type="button"
            variant="outline"
          >
            已保存，隐藏密钥
          </Button>
        </div>
      ) : null}
      {keys.length ? (
        <ul className="divide-y">
          {keys.map((key) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 py-2"
              key={key.id}
            >
              <div className="min-w-0">
                <span className="break-all font-medium">{key.name}</span> ·{" "}
                <code>{key.prefix}…</code>
                <p className="text-xs text-muted-foreground">
                  创建于 {formatMoment(key.createdAt)}
                </p>
              </div>
              {key.revokedAt === null ? (
                <div className="flex gap-2">
                  {confirmId === key.id ? (
                    <>
                      <Button
                        disabled={busy}
                        onClick={() => revoke(key.id)}
                        size="sm"
                        type="button"
                        variant="destructive"
                      >
                        确认撤销
                      </Button>
                      <Button
                        disabled={busy}
                        onClick={() => setConfirmId(null)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        取消
                      </Button>
                    </>
                  ) : (
                    <Button
                      disabled={busy || Boolean(secret)}
                      onClick={() => setConfirmId(key.id)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      撤销
                    </Button>
                  )}
                </div>
              ) : (
                <span className="text-muted-foreground">
                  已撤销 · {formatMoment(key.revokedAt)}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">尚无 API 密钥。</p>
      )}
      {error ? <FieldError>{error}</FieldError> : null}
    </section>
  );
}

export function AccountMcpPanel({ account, onRefresh }: PanelProps) {
  const titleId = useId();
  const { keys, quota, url, userId } = account;
  return (
    <section
      aria-labelledby={titleId}
      className="mt-8 min-w-0 space-y-4 text-sm first:mt-0"
    >
      <header className="space-y-2">
        <h2 className="font-medium text-xl" id={titleId}>
          MCP 接入
        </h2>
        <p>{accessStatus(quota)}</p>
        <p>
          今日已用 {quota.used} 张；积分余额 {quota.balance}。
          <br />
          普通权限额度按北京时间零点重置（{quota.dayKey}），所有密钥共享。
        </p>
        <p className="text-muted-foreground">
          {passPolicy(quota.dailyLimit)}
          {resultPolicy}
        </p>
      </header>
      <p className="rounded-xl bg-muted p-3">
        小白三步接入指南：1. 创建密钥 → 2. 复制配置或提示词 → 3. 告诉 AI
        用什么画图。
      </p>
      <KeyManagement key={userId} keys={keys} onRefresh={onRefresh} />
      <ConnectionSteps key={url} quota={quota} url={url} />
    </section>
  );
}
