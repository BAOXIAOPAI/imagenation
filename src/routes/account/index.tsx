import {
  createFileRoute,
  getRouteApi,
  Link,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useState } from "react";

import { MemberInvitationCard } from "@/components/member-invitation-card";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getSession } from "@/lib/auth.functions";
import { authClient } from "@/lib/auth-client";
import { loadMemberInvitation } from "@/lib/invitation.functions";
import {
  isTotpCode,
  normalizeTotpInput,
  twoFactorErrorMessage,
} from "@/lib/totp-input";
import { cn } from "@/lib/utils";

const rootApi = getRouteApi("__root__");

export const Route = createFileRoute("/account/")({
  component: AccountPage,
  head: () => ({
    meta: [{ title: "我的账号 · Imagenation" }],
  }),
  loader: async () => {
    const session = await getSession();
    const invitation = session ? await loadMemberInvitation() : null;
    return {
      invitation,
      session,
    };
  },
});

function AccountPage() {
  const { session, invitation } = Route.useLoaderData();
  const { balance } = rootApi.useLoaderData();
  const navigate = useNavigate();
  const router = useRouter();

  if (!session) {
    return (
      <main className="mx-auto max-w-xl px-5 pt-20 pb-32 text-center sm:px-8">
        <h1 className="font-heading font-medium text-4xl tracking-[-0.05em]">
          登录 Imagenation
        </h1>
        <p className="mt-4 text-muted-foreground">
          登录后查看你的图片、积分和邀请资格。
        </p>
        <Link
          className={cn(buttonVariants(), "mt-8 min-h-11 rounded-full px-5")}
          to="/auth"
        >
          登录
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-3xl px-5 pt-12 pb-24 sm:px-8">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-heading font-medium text-4xl tracking-[-0.05em]">
          {session.user.name}
        </h1>
        {session.user.userPool === "zenshi" ? (
          <Badge variant="secondary">Zenshi 高级用户</Badge>
        ) : null}
      </div>
      <p className="mt-3 text-muted-foreground text-sm">
        {session.user.userPool === "zenshi"
          ? session.user.externalEmail ||
            session.user.externalUsername ||
            "Zenshi 社区账号"
          : session.user.email}
      </p>

      <div className="mt-10 grid gap-4 sm:grid-cols-2">
        <Link className="rounded-3xl border p-6 hover:bg-muted" to="/credits">
          <p className="text-muted-foreground text-sm">积分余额</p>
          <p className="mt-2 font-heading font-medium text-4xl tracking-[-0.05em] tabular-nums">
            {balance}
          </p>
          <p className="mt-2 text-muted-foreground text-sm">
            每日签到、邀请好友或查看积分明细。
          </p>
        </Link>
        <Link className="rounded-3xl border p-6 hover:bg-muted" to="/history">
          <p className="font-medium">我的作品</p>
          <p className="mt-2 text-muted-foreground text-sm leading-6">
            查看生图任务和生成结果。
          </p>
        </Link>
      </div>

      {invitation ? <MemberInvitationCard invitation={invitation} /> : null}

      {session.user.role === "admin" ? (
        <>
          <Link
            className="mt-4 block rounded-3xl border p-6 hover:bg-muted"
            to="/admin"
          >
            <p className="font-medium">管理后台</p>
            <p className="mt-2 text-muted-foreground text-sm leading-6">
              管理用户积分、邀请码和生图通道。
            </p>
          </Link>
          <AdminSecurityPanel
            enabled={session.user.twoFactorEnabled === true}
          />
        </>
      ) : null}

      <Button
        className="mt-10 rounded-full"
        onClick={async () => {
          await authClient.signOut();
          await router.invalidate();
          await navigate({ to: "/" });
        }}
        type="button"
        variant="outline"
      >
        退出登录
      </Button>
    </main>
  );
}

function AdminSecurityPanel({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setupKey, setSetupKey] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  async function begin() {
    setError("");
    setWorking(true);
    try {
      const result = await authClient.twoFactor.enable({ password });
      if (result.error) {
        throw new Error(twoFactorErrorMessage(result.error));
      }
      const binding = result.data;
      const key =
        binding && new URL(binding.totpURI).searchParams.get("secret");
      if (!(key && binding?.backupCodes.length)) {
        throw new Error("暂时无法取得绑定信息，请重新生成。");
      }
      setSetupKey(key);
      setBackupCodes(binding.backupCodes);
      setPassword("");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "暂时无法启用验证器。"
      );
    } finally {
      setWorking(false);
    }
  }

  async function verify() {
    if (working || !isTotpCode(code)) {
      return;
    }
    setError("");
    setWorking(true);
    try {
      const result = await authClient.twoFactor.verifyTotp({
        code,
      });
      if (result.error) {
        throw new Error(twoFactorErrorMessage(result.error));
      }
      setPassword("");
      setCode("");
      setSetupKey("");
      setBackupCodes([]);
      setCopied(false);
      await router.invalidate();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "验证码验证失败。");
    } finally {
      setWorking(false);
    }
  }

  async function copySetupKey() {
    try {
      await navigator.clipboard.writeText(setupKey);
      setCopied(true);
    } catch {
      setError("无法访问剪贴板，请手动选择并复制设置密钥。");
    }
  }

  function restart() {
    setSetupKey("");
    setBackupCodes([]);
    setCode("");
    setCopied(false);
    setError("");
  }

  return (
    <section className="mt-4 rounded-3xl border p-6">
      <p className="font-medium">管理员账号安全</p>
      <p className="mt-2 text-muted-foreground text-sm leading-6">
        {enabled
          ? "验证器已启用。每次登录管理员账号时都需要一次性验证码。"
          : "请绑定验证器后再进入管理后台。使用任意支持 TOTP 的验证器应用。"}
      </p>
      {enabled || setupKey ? null : (
        <div className="mt-5">
          <p className="mb-3 text-muted-foreground text-sm leading-6">
            第一步：验证当前 Imagenation 登录密码，不是验证器的 6 位动态码。
          </p>
          <div className="flex gap-2">
            <Input
              aria-label="当前 Imagenation 登录密码，不是 6 位动态码"
              autoComplete="current-password"
              className="h-9 max-w-xs"
              onChange={(event) => setPassword(event.target.value)}
              placeholder="当前登录密码"
              type="password"
              value={password}
            />
            <Button
              disabled={working || !password}
              onClick={begin}
              type="button"
            >
              验证密码并生成绑定信息
            </Button>
          </div>
        </div>
      )}
      {!enabled && setupKey ? (
        <div className="mt-5 space-y-4 text-sm">
          <p className="text-muted-foreground leading-6">
            在 Mac「密码」的 Imagenation
            条目中，将本次设置密钥填入「设置验证码」。已有验证码时，请替换旧的验证设置。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 select-all break-all rounded-2xl bg-muted p-3 text-xs">
              {setupKey}
            </code>
            <Button onClick={copySetupKey} type="button" variant="outline">
              {copied ? "已复制" : "复制设置密钥"}
            </Button>
          </div>
          <p className="text-muted-foreground leading-6">
            第二步：先保存一次性备用码，再输入验证器显示的 6 位验证码完成绑定：
          </p>
          <code className="block rounded-2xl bg-muted p-3 text-xs leading-6 break-all">
            {backupCodes.join(" · ")}
          </code>
          <div className="flex gap-2">
            <Input
              aria-label="验证器当前显示的 6 位动态验证码"
              autoComplete="one-time-code"
              className="h-9 max-w-xs"
              inputMode="numeric"
              onChange={(event) =>
                setCode(normalizeTotpInput(event.target.value))
              }
              placeholder="6 位验证码"
              value={code}
            />
            <Button
              disabled={working || !isTotpCode(code)}
              onClick={verify}
              type="button"
            >
              完成绑定
            </Button>
          </div>
          <Button
            disabled={working}
            onClick={restart}
            type="button"
            variant="ghost"
          >
            重新生成绑定信息
          </Button>
        </div>
      ) : null}
      {error ? <p className="mt-3 text-destructive text-sm">{error}</p> : null}
    </section>
  );
}
