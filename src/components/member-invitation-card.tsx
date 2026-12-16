import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  issueMemberInvitation,
  type loadMemberInvitation,
} from "@/lib/invitation.functions";
import {
  INVITATION_REWARD,
  INVITATION_SPEND_THRESHOLD,
} from "@/lib/invitation-policy";

type MemberInvitation = NonNullable<
  Awaited<ReturnType<typeof loadMemberInvitation>>
>;

export function MemberInvitationCard({
  invitation,
}: {
  invitation: MemberInvitation;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function issue() {
    setBusy(true);
    setError("");
    try {
      await issueMemberInvitation();
      await router.invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "暂时无法生成邀请码。");
      await router.invalidate();
    } finally {
      setBusy(false);
    }
  }

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setMessage("邀请码已复制。");
    } catch {
      setMessage("请选择上方的文本手动复制。");
    }
  }

  return (
    <section
      aria-labelledby="member-invitation-heading"
      className="mt-4 space-y-3 rounded-3xl border p-6"
    >
      <h2 className="font-medium" id="member-invitation-heading">
        邀请好友
      </h2>
      <p className="text-sm text-muted-foreground">
        每天可生成 1 个一次性邀请码，当天有效。好友成功注册后，双方各得{" "}
        {INVITATION_REWARD} 积分。
      </p>
      {invitation.eligible && invitation.code ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="今日邀请码"
            className="max-w-52 font-mono"
            readOnly
            value={invitation.code}
          />
          <Button
            onClick={() => copy(invitation.code ?? "")}
            type="button"
            variant="outline"
          >
            复制邀请码
          </Button>
        </div>
      ) : null}
      {invitation.eligible && invitation.generated && !invitation.code ? (
        <p className="text-sm">
          {invitation.used ? "今日邀请码已使用。" : "今日邀请码已生成。"}{" "}
          {invitation.rewarded ? "奖励已到账。" : null}
        </p>
      ) : null}
      {invitation.eligible && !invitation.generated ? (
        <Button disabled={busy} onClick={issue} type="button">
          {busy ? "生成中…" : "生成今日邀请码"}
        </Button>
      ) : null}
      {invitation.eligible ? null : (
        <p className="text-sm">
          累计成功生图消耗满 {INVITATION_SPEND_THRESHOLD} 积分后即可邀请。
          已累计 {invitation.spent} / {INVITATION_SPEND_THRESHOLD} 积分。
        </p>
      )}
      <FieldError>{error}</FieldError>
      <p aria-live="polite" className="text-sm">
        {message}
      </p>
    </section>
  );
}
