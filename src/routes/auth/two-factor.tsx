import {
  createFileRoute,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import {
  isTotpCode,
  normalizeTotpInput,
  twoFactorErrorMessage,
} from "@/lib/totp-input";

export const Route = createFileRoute("/auth/two-factor")({
  component: TwoFactorPage,
  head: () => ({ meta: [{ title: "验证管理员身份 · Imagenation" }] }),
});

function TwoFactorPage() {
  const { next } = Route.useSearch();
  const navigate = useNavigate();
  const router = useRouter();
  const [code, setCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const canVerify = useBackupCode ? code.trim().length >= 8 : isTotpCode(code);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working || !canVerify) {
      return;
    }
    setError("");
    setWorking(true);
    try {
      const result = useBackupCode
        ? await authClient.twoFactor.verifyBackupCode({ code: code.trim() })
        : await authClient.twoFactor.verifyTotp({ code });
      if (result.error) {
        throw new Error(twoFactorErrorMessage(result.error));
      }
      await router.invalidate();
      await navigate({ replace: true, to: next ?? "/" });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "验证码验证失败。");
    } finally {
      setWorking(false);
    }
  }

  return (
    <main className="mx-auto max-w-md px-5 pt-16 pb-24 sm:px-8">
      <h1 className="font-heading font-medium text-4xl tracking-[-0.05em]">
        验证管理员身份
      </h1>
      <p className="mt-3 text-muted-foreground text-sm leading-6">
        {useBackupCode
          ? "输入你启用验证器时保存的一次性备用码。"
          : "打开你的验证器应用，输入当前显示的 6 位验证码。"}
      </p>
      <form className="mt-8 space-y-4" onSubmit={submit}>
        <Input
          autoComplete="one-time-code"
          autoFocus
          inputMode={useBackupCode ? "text" : "numeric"}
          maxLength={useBackupCode ? 32 : undefined}
          onChange={(event) =>
            setCode(
              useBackupCode
                ? event.target.value
                : normalizeTotpInput(event.target.value)
            )
          }
          placeholder={useBackupCode ? "一次性备用码" : "6 位验证码"}
          required
          value={code}
        />
        {error ? <p className="text-destructive text-sm">{error}</p> : null}
        <Button
          className="min-h-11 w-full rounded-full"
          disabled={working || !canVerify}
          type="submit"
        >
          验证并继续
        </Button>
        <button
          className="w-full text-muted-foreground text-sm underline-offset-4 hover:underline"
          onClick={() => {
            setUseBackupCode(!useBackupCode);
            setCode("");
            setError("");
          }}
          type="button"
        >
          {useBackupCode ? "使用验证器验证码" : "改用备用码"}
        </button>
      </form>
    </main>
  );
}
