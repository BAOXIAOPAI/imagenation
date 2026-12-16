import {
  createFileRoute,
  getRouteApi,
  Link,
  useRouter,
} from "@tanstack/react-router";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { MemberInvitationCard } from "@/components/member-invitation-card";
import { RedeemCard } from "@/components/redeem-card";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { getSession } from "@/lib/auth.functions";
import {
  claimDailyCheckIn,
  getDailyCheckInStatus,
  listCreditHistory,
} from "@/lib/credits.functions";
import { formatMoment } from "@/lib/format";
import { loadMemberInvitation } from "@/lib/invitation.functions";
import { INVITATION_REWARD } from "@/lib/invitation-policy";
import { cn } from "@/lib/utils";

const root = getRouteApi("__root__");
const reasons = {
  adjustment: "后台调整",
  "daily-check-in": "每日签到",
  grant: "注册赠送",
  "invitation-invitee": "受邀注册奖励",
  "invitation-inviter": "邀请新用户奖励",
  purchase: "充值",
  refund: "失败退还",
  spend: "生图预留",
} as const;

export const Route = createFileRoute("/credits")({
  component: CreditsPage,
  head: () => ({ meta: [{ title: "获取积分 · Imagenation" }] }),
  loader: async () => {
    const [invitation, entries, dailyCheckIn, session] = await Promise.all([
      loadMemberInvitation(),
      listCreditHistory(),
      getDailyCheckInStatus(),
      getSession(),
    ]);
    return {
      dailyCheckIn,
      entries,
      invitation,
      userPool: session?.user.userPool ?? null,
    };
  },
});

function CreditsPage() {
  const { dailyCheckIn, entries, invitation, userPool } = Route.useLoaderData();
  const { balance, signedIn } = root.useLoaderData();
  const router = useRouter();
  const [checkingIn, setCheckingIn] = useState(false);
  const [checkInError, setCheckInError] = useState("");
  const [checkInNotice, setCheckInNotice] = useState("");

  async function checkIn() {
    setCheckingIn(true);
    setCheckInError("");
    setCheckInNotice("");
    try {
      const result = await claimDailyCheckIn();
      if (result.error) {
        setCheckInError(result.error);
        return;
      }
      setCheckInNotice(
        result.applied
          ? `签到成功，已到账 ${dailyCheckIn.reward} 积分。`
          : "今天已经领过签到积分。"
      );
      await router.invalidate();
    } catch {
      setCheckInError("签到暂时不可用，请稍后重试。");
    } finally {
      setCheckingIn(false);
    }
  }

  return (
    <main className="mx-auto max-w-5xl px-5 pt-14 pb-24 sm:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading font-medium text-4xl tracking-[-0.05em]">
            获取积分
          </h1>
          <p className="mt-3 text-sm text-muted-foreground">
            {userPool === "zenshi"
              ? "每天签到或使用卡密获得积分。"
              : "通过每日签到、卡密兑换或邀请好友注册获得积分。"}
          </p>
        </div>
        {signedIn ? (
          <p className="flex items-center gap-2 rounded-full border px-4 py-2 text-sm">
            <Sparkles aria-hidden="true" className="size-4" /> {balance} 积分
          </p>
        ) : null}
      </div>
      <section
        className="mt-8 rounded-3xl border p-5 sm:p-6"
        id="daily-check-in"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-heading font-medium text-2xl">
              每日签到领 {dailyCheckIn.reward} 积分
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              每个账号每天可领一次，按北京时间计算。
            </p>
          </div>
          {signedIn ? (
            <Button
              className="rounded-full"
              disabled={checkingIn || dailyCheckIn.claimed}
              onClick={checkIn}
              type="button"
            >
              {checkingIn ? <Spinner data-icon="inline-start" /> : null}
              {dailyCheckIn.claimed ? "今日已签到" : "立即签到"}
            </Button>
          ) : (
            <Link className={cn(buttonVariants(), "rounded-full")} to="/auth">
              登录后签到
            </Link>
          )}
        </div>
        <FieldError>{checkInError}</FieldError>
        <p aria-live="polite" className="text-sm">
          {checkInNotice}
        </p>
      </section>
      <section className="mt-4 rounded-3xl border p-5 sm:p-6">
        <h2 className="font-heading font-medium text-2xl">积分商城</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          查看已上架套餐与店铺购买入口，购买卡密后回到这里兑换。
        </p>
        <Link
          className={cn(
            buttonVariants({ variant: "outline" }),
            "mt-4 rounded-full"
          )}
          to="/shop"
        >
          浏览积分商城
        </Link>
      </section>
      <div id="redeem">
        <RedeemCard signedIn={signedIn} />
      </div>
      {invitation ? <MemberInvitationCard invitation={invitation} /> : null}
      {signedIn ? null : (
        <section className="mt-4 rounded-3xl border p-5 sm:p-6">
          <h2 className="font-heading font-medium text-2xl">邀请好友</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            使用用户邀请码成功注册后，邀请人与新用户各得 {INVITATION_REWARD}{" "}
            积分。
          </p>
          <Link
            className={cn(
              buttonVariants({ variant: "outline" }),
              "mt-4 rounded-full"
            )}
            to="/auth"
          >
            登录后查看邀请资格
          </Link>
        </section>
      )}

      {signedIn ? (
        <section className="mt-10">
          <h2 className="font-heading font-medium text-2xl">积分明细</h2>
          {entries.length ? (
            <ul className="mt-4 divide-y rounded-3xl border">
              {entries.map((entry) => (
                <li
                  className="flex items-center justify-between gap-4 px-5 py-3 text-sm"
                  key={entry.id}
                >
                  <div>
                    <p>
                      {entry.reason === "spend" &&
                      entry.generationStatus === "succeeded"
                        ? "生图扣费"
                        : reasons[entry.reason]}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatMoment(entry.createdAt)}
                      {entry.note ? ` · ${entry.note}` : ""}
                    </p>
                  </div>
                  <span className="font-medium tabular-nums">
                    {entry.delta > 0 ? "+" : ""}
                    {entry.delta}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">暂无积分记录。</p>
          )}
        </section>
      ) : null}
    </main>
  );
}
