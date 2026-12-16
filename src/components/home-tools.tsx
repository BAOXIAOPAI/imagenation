import { Link } from "@tanstack/react-router";
import { Megaphone, Plug, ShoppingBag } from "lucide-react";
import { useState } from "react";
import { AccountMcpPanel } from "@/components/account-mcp";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { loadAccountMcp } from "@/lib/mcp-access.functions";
import { cn } from "@/lib/utils";

type AccountMcp = Awaited<ReturnType<typeof loadAccountMcp>>;

function McpAccess({ signedIn }: { signedIn: boolean }) {
  const [account, setAccount] = useState<AccountMcp | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function refresh() {
    setAccount(await loadAccountMcp());
  }

  async function onOpenChange(open: boolean) {
    // Unmount the one-time key on close; never persist it between dialog visits.
    if (!open) {
      setAccount(null);
      setError("");
      return;
    }
    if (!signedIn) {
      return;
    }
    setError("");
    setLoading(true);
    try {
      await refresh();
    } catch {
      setError("MCP 接入暂时无法读取，请确认已登录后重试。");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange}>
      <DialogTrigger render={<Button type="button" variant="outline" />}>
        <Plug aria-hidden="true" />
        MCP 接入
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader className="pr-7">
          <DialogTitle>连接 AI 助手画图</DialogTitle>
          <DialogDescription>
            在支持 MCP
            的客户端使用本站生图工具，所有密钥共享你的账号积分与额度。
          </DialogDescription>
        </DialogHeader>
        {signedIn ? (
          <>
            {loading ? <p role="status">正在读取 MCP 接入…</p> : null}
            {error ? (
              <div role="alert">
                <p>{error}</p>
                <Button
                  onClick={() => onOpenChange(true)}
                  type="button"
                  variant="outline"
                >
                  重试
                </Button>
              </div>
            ) : null}
            {account ? (
              <AccountMcpPanel account={account} onRefresh={refresh} />
            ) : null}
          </>
        ) : (
          <div className="space-y-4 text-sm">
            <p>
              三步接入：登录后创建密钥 → 复制配置或提示词 → 告诉 AI 用什么画图。
            </p>
            <p>
              可查看模型、查询额度、单张或批量生图。普通用户默认无需通行证，
              每日最多 50 张；兑换 24 小时 MCP 日卡可解除每日数量限制，
              生图仍正常扣积分，实际开放状态以登录后面板为准。结果 15
              分钟内仅可领取一次，请立即保存。
            </p>
            <Link className={cn(buttonVariants(), "rounded-full")} to="/auth">
              登录后管理 MCP 接入
            </Link>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function HomeTools({
  hasAnnouncement,
  onAnnouncementOpen,
  signedIn,
}: {
  hasAnnouncement: boolean;
  onAnnouncementOpen: () => void;
  signedIn: boolean;
}) {
  return (
    <nav aria-label="工作台快捷入口" className="flex flex-wrap gap-2">
      {hasAnnouncement ? (
        <Button onClick={onAnnouncementOpen} type="button" variant="outline">
          <Megaphone aria-hidden="true" />
          公告
        </Button>
      ) : null}
      <McpAccess key={String(signedIn)} signedIn={signedIn} />
      <Link className={buttonVariants({ variant: "outline" })} to="/shop">
        <ShoppingBag aria-hidden="true" />
        积分商城
      </Link>
    </nav>
  );
}
