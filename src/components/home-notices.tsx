import { Link, useRouter } from "@tanstack/react-router";
import { CalendarCheck2, Megaphone, Radio } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { claimDailyCheckIn } from "@/lib/credits.functions";
import { formatMoment } from "@/lib/format";
import { checkGenerationAvailability } from "@/lib/generation-availability.functions";
import {
  type AnnouncementHistoryItem,
  getSiteAnnouncementHistory,
  type PublishedAnnouncement,
} from "@/lib/site-announcement.functions";
import { cn } from "@/lib/utils";

const statusLabels = {
  busy: "通道繁忙或冷却中",
  mock: "本地模拟环境",
  paused: "本站已暂停生图",
  ready: "当前有空闲通道",
  unavailable: "暂未检测到可用通道",
};

const statusDots = {
  busy: "bg-amber-500",
  mock: "bg-sky-500",
  paused: "bg-destructive",
  ready: "bg-emerald-500",
  unavailable: "bg-destructive",
};

const seenKey = "imagenation:announcement-seen";

type DailyCheckInSummary = {
  claimed: boolean;
  reward: number;
};

type AvailabilityResult = Awaited<
  ReturnType<typeof checkGenerationAvailability>
>;

function CheckInRow({
  checkInError,
  checkInNotice,
  checkingIn,
  claimed,
  onCheckIn,
  reward,
  signedIn,
}: {
  checkInError: string;
  checkInNotice: string;
  checkingIn: boolean;
  claimed: boolean;
  onCheckIn: () => void;
  reward: number;
  signedIn: boolean;
}) {
  let subtitle: React.ReactNode = (
    <p className="mt-0.5 text-muted-foreground text-xs">
      每日领 {reward} 积分 ·{" "}
      <Link
        className="underline underline-offset-4 hover:text-foreground"
        hash="daily-check-in"
        to="/credits"
      >
        积分页
      </Link>
    </p>
  );

  if (checkInError) {
    subtitle = (
      <p aria-live="polite" className="mt-0.5 text-destructive text-xs">
        {checkInError}
      </p>
    );
  } else if (checkInNotice) {
    subtitle = (
      <p aria-live="polite" className="mt-0.5 text-foreground text-xs">
        {checkInNotice}
      </p>
    );
  }

  return (
    <div className="flex items-center justify-between gap-3 px-3.5 py-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 font-medium text-sm">
          <CalendarCheck2
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span>每日签到</span>
        </div>
        {subtitle}
      </div>
      {signedIn ? (
        <Button
          className="h-8 shrink-0 rounded-full px-3 text-xs"
          disabled={checkingIn || claimed}
          onClick={onCheckIn}
          size="sm"
          type="button"
          variant={claimed ? "ghost" : "outline"}
        >
          {checkingIn ? <Spinner data-icon="inline-start" /> : null}
          {claimed ? "今日已签" : `签到 +${reward}`}
        </Button>
      ) : (
        <Link
          className={cn(
            buttonVariants({ size: "sm", variant: "outline" }),
            "h-8 shrink-0 rounded-full px-3 text-xs"
          )}
          hash="daily-check-in"
          to="/credits"
        >
          领 {reward} 积分
        </Link>
      )}
    </div>
  );
}

function ChannelStatusRow({
  checking,
  error,
  onCheck,
  onSample,
  result,
}: {
  checking: boolean;
  error: string;
  onCheck: () => void;
  onSample: () => void;
  result: AvailabilityResult | null;
}) {
  return (
    <div className="px-3.5 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-medium text-sm">
            <Radio
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span>生图通道</span>
          </div>
          <p className="mt-0.5 text-muted-foreground text-xs">
            免费查看状态 ·{" "}
            <button
              className="underline underline-offset-4 hover:text-foreground"
              onClick={onSample}
              type="button"
            >
              填入测试词
            </button>
          </p>
        </div>
        <Button
          className="h-8 shrink-0 rounded-full px-3 text-xs"
          disabled={checking}
          onClick={onCheck}
          size="sm"
          type="button"
          variant="outline"
        >
          {checking ? "检测中…" : "检测通道"}
        </Button>
      </div>
      {error || result ? (
        <div
          aria-live="polite"
          className="mt-2.5 rounded-xl bg-background/80 px-3 py-2 text-xs"
        >
          {error ? <p className="text-destructive">{error}</p> : null}
          {result && !error ? (
            <div className="space-y-0.5">
              <p className="flex items-center gap-1.5 font-medium text-foreground">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    statusDots[result.status]
                  )}
                />
                {statusLabels[result.status]}
              </p>
              <p className="text-muted-foreground">
                检测于 {formatMoment(result.checkedAt)}
                {result.lastSuccessAt
                  ? ` · 最近成功出图 ${formatMoment(result.lastSuccessAt)}`
                  : ""}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function AnnouncementHistoryList({
  currentRevision,
  error,
  items,
  loading,
}: {
  currentRevision: string;
  error: string;
  items: AnnouncementHistoryItem[];
  loading: boolean;
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-muted-foreground text-sm">
        <Spinner />
        正在加载历史公告…
      </div>
    );
  }
  if (error) {
    return <p className="py-4 text-destructive text-sm">{error}</p>;
  }
  if (!items.length) {
    return (
      <p className="py-6 text-center text-muted-foreground text-sm">
        暂无历史公告记录。
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {items.map((item) => (
        <article
          className="rounded-2xl border border-border/80 bg-muted/20 p-4"
          key={item.id}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-medium text-sm">
              <span>{item.title}</span>
              {item.revision === currentRevision ? (
                <span className="rounded-full bg-foreground px-2 py-0.5 font-normal text-[10px] text-background">
                  当前
                </span>
              ) : null}
            </h3>
            <time className="text-muted-foreground text-xs">
              {formatMoment(item.publishedAt)}
            </time>
          </div>
          <p className="mt-2 whitespace-pre-line break-words text-muted-foreground text-xs leading-6">
            {item.body}
          </p>
        </article>
      ))}
    </div>
  );
}

function AnnouncementRow({
  announcement,
  onOpen,
  open,
  setOpen,
}: {
  announcement: PublishedAnnouncement;
  onOpen: () => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const [tab, setTab] = useState<"current" | "history">("current");
  const [history, setHistory] = useState<AnnouncementHistoryItem[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");

  async function openHistoryTab() {
    setTab("history");
    if (historyLoaded || historyLoading) {
      return;
    }
    setHistoryLoading(true);
    setHistoryError("");
    try {
      setHistory(await getSiteAnnouncementHistory());
      setHistoryLoaded(true);
    } catch {
      setHistoryError("暂时无法加载历史公告，请稍后重试。");
    } finally {
      setHistoryLoading(false);
    }
  }

  return (
    <>
      <button
        className="flex w-full items-center justify-between gap-3 rounded-b-2xl px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
        onClick={onOpen}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-2 font-medium text-sm">
          <Megaphone
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="truncate">{announcement.title}</span>
        </span>
        <span className="shrink-0 text-muted-foreground text-xs">查看公告</span>
      </button>
      <Dialog
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setTab("current");
          }
          setOpen(nextOpen);
        }}
        open={open}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader className="space-y-3 pr-7">
            <DialogTitle className="text-xl">
              {tab === "current" ? announcement.title : "历史公告"}
            </DialogTitle>
            <DialogDescription className="sr-only">站点公告</DialogDescription>
            <div className="inline-flex w-fit rounded-full border border-border/80 bg-muted/35 p-0.5">
              <button
                aria-pressed={tab === "current"}
                className={cn(
                  "rounded-full px-3 py-1 text-xs transition-colors",
                  tab === "current"
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground"
                )}
                onClick={() => setTab("current")}
                type="button"
              >
                当前公告
              </button>
              <button
                aria-pressed={tab === "history"}
                className={cn(
                  "rounded-full px-3 py-1 text-xs transition-colors",
                  tab === "history"
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground"
                )}
                onClick={openHistoryTab}
                type="button"
              >
                历史公告
              </button>
            </div>
          </DialogHeader>
          {tab === "current" ? (
            <div className="whitespace-pre-line break-words text-sm leading-7">
              {announcement.body}
            </div>
          ) : (
            <AnnouncementHistoryList
              currentRevision={announcement.revision}
              error={historyError}
              items={history}
              loading={historyLoading}
            />
          )}
          <DialogFooter>
            <DialogClose render={<Button type="button" />}>知道了</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function HomeNotices({
  announcement,
  announcementOpen,
  dailyCheckIn,
  onAnnouncementOpenChange: setOpen,
  onSample,
  signedIn,
}: {
  announcement: PublishedAnnouncement | null;
  announcementOpen: boolean;
  dailyCheckIn: DailyCheckInSummary;
  onAnnouncementOpenChange: (open: boolean) => void;
  onSample: () => void;
  signedIn: boolean;
}) {
  const router = useRouter();
  const open = announcementOpen;
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<AvailabilityResult | null>(null);
  const [checkingIn, setCheckingIn] = useState(false);
  const [locallyClaimed, setLocallyClaimed] = useState(false);
  const [checkInError, setCheckInError] = useState("");
  const [checkInNotice, setCheckInNotice] = useState("");
  const revision = announcement?.revision;
  const claimed = dailyCheckIn.claimed || locallyClaimed;

  useEffect(() => {
    if (!revision) {
      return;
    }
    try {
      if (localStorage.getItem(seenKey) === revision) {
        return;
      }
      localStorage.setItem(seenKey, revision);
    } catch {
      // The popup remains available when browsing storage is disabled.
    }
    setOpen(true);
  }, [revision, setOpen]);

  async function check() {
    setChecking(true);
    setError("");
    try {
      setResult(await checkGenerationAvailability());
    } catch {
      setError("暂时无法查询，请稍后重试。");
    } finally {
      setChecking(false);
    }
  }

  async function handleCheckIn() {
    setCheckingIn(true);
    setCheckInError("");
    setCheckInNotice("");
    try {
      const outcome = await claimDailyCheckIn();
      if (outcome.error) {
        setCheckInError(outcome.error);
        return;
      }
      setLocallyClaimed(true);
      setCheckInNotice(
        outcome.applied
          ? `签到成功，+${dailyCheckIn.reward} 积分`
          : "今日已签到"
      );
      await router.invalidate();
    } catch {
      setCheckInError("签到暂时不可用，请稍后重试。");
    } finally {
      setCheckingIn(false);
    }
  }

  return (
    <section aria-label="工作台状态与快捷入口" className="pt-2">
      <div className="divide-y divide-border/70 rounded-2xl border border-border/80 bg-muted/25">
        <CheckInRow
          checkInError={checkInError}
          checkInNotice={checkInNotice}
          checkingIn={checkingIn}
          claimed={claimed}
          onCheckIn={handleCheckIn}
          reward={dailyCheckIn.reward}
          signedIn={signedIn}
        />
        <ChannelStatusRow
          checking={checking}
          error={error}
          onCheck={check}
          onSample={onSample}
          result={result}
        />
        {announcement ? (
          <AnnouncementRow
            announcement={announcement}
            onOpen={() => setOpen(true)}
            open={open}
            setOpen={setOpen}
          />
        ) : null}
      </div>
    </section>
  );
}
