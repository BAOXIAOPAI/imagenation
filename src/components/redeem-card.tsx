import { Link, useRouter } from "@tanstack/react-router";
import { Ticket } from "lucide-react";
import { type FormEvent, useState } from "react";
import { z } from "zod";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { formatMoment } from "@/lib/format";
import { cn } from "@/lib/utils";

const receipt = z
  .object({
    balance: z.number().int().nonnegative(),
    credits: z.number().int().nonnegative(),
    mcpAccessExpiresAt: z.number().int().nonnegative().nullable(),
    mcpPassHours: z.number().int().min(0).max(8760),
  })
  .refine((value) => value.credits > 0 || value.mcpPassHours > 0)
  .refine(
    (value) => value.mcpPassHours === 0 || value.mcpAccessExpiresAt !== null
  );
const refusal = z.object({ error: z.string() });

export function RedeemCard({ signedIn }: { signedIn: boolean }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function redeem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !code.trim()) {
      return;
    }
    setPending(true);
    setNotice("");
    setError("");
    try {
      const response = await fetch("/api/redeem", {
        body: JSON.stringify({ code: code.trim() }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        setError(
          refusal.safeParse(result).data?.error ??
            "兑换未完成，请查看积分明细及 MCP 权益后再试。"
        );
        return;
      }
      const { credits, balance, mcpPassHours, mcpAccessExpiresAt } =
        receipt.parse(result);
      const benefits: string[] = [];
      if (credits > 0) {
        benefits.push(`已到账 ${credits} 积分`);
      }
      if (mcpPassHours > 0 && mcpAccessExpiresAt !== null) {
        benefits.push(
          `MCP 日卡已激活或顺延 ${mcpPassHours} 小时，到期时间：${formatMoment(mcpAccessExpiresAt)}（北京时间）`
        );
      }
      setCode("");
      setNotice(`兑换成功，${benefits.join("；")}。当前余额 ${balance} 积分。`);
      await router
        .invalidate()
        .catch(() =>
          setError("兑换已完成，请刷新页面查看最新积分和 MCP 权益。")
        );
    } catch {
      setError("暂时无法确认兑换结果，请刷新积分明细及 MCP 权益后再试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="mt-4 rounded-3xl border p-5 sm:p-6" id="redeem-card">
      <h2 className="font-heading font-medium text-2xl">卡密兑换</h2>
      <p>
        可兑换积分、MCP 日卡或组合权益。日卡有效期内免除 MCP
        每日次数上限，生成仍正常扣除积分。
      </p>
      {signedIn ? (
        <form className="mt-4" onSubmit={redeem}>
          <label className="text-sm" htmlFor="redeem-code">
            兑换码
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Input
              autoComplete="off"
              className="w-full sm:max-w-sm"
              disabled={pending}
              id="redeem-code"
              maxLength={128}
              onChange={(event) => setCode(event.target.value)}
              placeholder="输入或粘贴卡密"
              required
              spellCheck={false}
              value={code}
            />
            <Button
              className="rounded-full"
              disabled={pending || !code.trim()}
              type="submit"
            >
              {pending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <Ticket aria-hidden="true" data-icon="inline-start" />
              )}
              {pending ? "兑换中…" : "兑换权益"}
            </Button>
          </div>
          <FieldError>{error}</FieldError>
          <p aria-live="polite" className="text-sm">
            {notice}
          </p>
        </form>
      ) : (
        <Link
          className={cn(
            buttonVariants({ variant: "outline" }),
            "mt-4 rounded-full"
          )}
          to="/auth"
        >
          登录后兑换
        </Link>
      )}
    </section>
  );
}
