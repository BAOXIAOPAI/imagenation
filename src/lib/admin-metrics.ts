export const REPORT_RANGES = ["today", "7d", "30d"] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];

export const rangeLabels: Record<ReportRange, string> = {
  "7d": "近 7 天",
  "30d": "近 30 天",
  today: "今日",
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SHANGHAI_OFFSET = 8 * HOUR_MS;
export const BACKLOG_WARNING_MS = 5 * 60 * 1000;

export function reportWindow(range: ReportRange, now: number) {
  // Beijing time uses UTC+8 throughout every reporting window.
  const midnight =
    Math.floor((now + SHANGHAI_OFFSET) / DAY_MS) * DAY_MS - SHANGHAI_OFFSET;
  const days = range === "30d" ? 30 : 7;
  return range === "today"
    ? { from: midnight, now, step: HOUR_MS }
    : { from: midnight - (days - 1) * DAY_MS, now, step: DAY_MS };
}

type BucketValues = {
  signups: number;
  submitted: number;
  succeeded: number;
  failed: number;
  redeemed: number;
  spent: number;
};
type Bucket = BucketValues & { start: number };
type Snapshot = {
  users: number;
  available: number;
  queued: number;
  running: number;
  oldestQueuedAt: number | null;
};
type Row = BucketValues & { slot: number };

function fillBuckets(
  rows: Row[],
  window: ReturnType<typeof reportWindow>
): Bucket[] {
  const bySlot = new Map(rows.map((row) => [row.slot, row]));
  const slots = Math.floor((window.now - window.from) / window.step) + 1;
  return Array.from({ length: slots }, (_, slot) => {
    const row = bySlot.get(slot);
    return {
      failed: row?.failed ?? 0,
      redeemed: row?.redeemed ?? 0,
      signups: row?.signups ?? 0,
      spent: row?.spent ?? 0,
      start: window.from + slot * window.step,
      submitted: row?.submitted ?? 0,
      succeeded: row?.succeeded ?? 0,
    };
  });
}

export async function readAdminMetrics(
  db: D1Database,
  range: ReportRange,
  now = Date.now()
) {
  const window = reportWindow(range, now);
  const trend = db
    .prepare(`
    SELECT slot, SUM(signups) AS signups, SUM(submitted) AS submitted,
      SUM(succeeded) AS succeeded, SUM(failed) AS failed, SUM(redeemed) AS redeemed, SUM(spent) AS spent
    FROM (
      SELECT CAST((created_at-?1)/?2 AS INTEGER) AS slot, count(*) AS signups,
        0 AS submitted, 0 AS succeeded, 0 AS failed, 0 AS redeemed, 0 AS spent
      FROM user WHERE created_at BETWEEN ?1 AND ?3 GROUP BY slot
      UNION ALL
      SELECT CAST((created_at-?1)/?2 AS INTEGER), 0, count(*), 0, 0, 0, 0
      FROM generation WHERE created_at BETWEEN ?1 AND ?3 GROUP BY 1
      UNION ALL
      SELECT CAST((completed_at-?1)/?2 AS INTEGER), 0, 0,
        SUM(status='succeeded'), SUM(status='failed' AND error_code IS NOT 'admin_cancelled'), 0,
        SUM(CASE WHEN status='succeeded' THEN credit_cost ELSE 0 END)
      FROM generation WHERE completed_at BETWEEN ?1 AND ?3 AND status IN ('succeeded','failed')
      GROUP BY 1
      UNION ALL
      SELECT CAST((redeemed_at-?1)/?2 AS INTEGER), 0, 0, 0, 0, count(*), 0
      FROM redeem_code WHERE redeemed_at BETWEEN ?1 AND ?3 AND state='redeemed' GROUP BY 1
    ) GROUP BY slot ORDER BY slot`)
    .bind(window.from, window.step, now);

  const live = db.prepare(`SELECT (SELECT count(*) FROM user) AS users,
    (SELECT COALESCE(sum(balance),0) FROM credit_account) AS available,
    COALESCE(sum(mcp_phase='queued'),0) AS queued,
    COALESCE(sum(mcp_phase IS NOT 'queued'),0) AS running,
    min(CASE WHEN mcp_phase='queued' THEN created_at END) AS oldestQueuedAt
    FROM generation WHERE status='pending'`);
  const [history, current] = await db.batch<Row | Snapshot>([trend, live]);
  const buckets = fillBuckets(history.results as Row[], window);
  const snapshot = current.results[0] as Snapshot | undefined;
  if (!snapshot) {
    throw new Error("运营数据暂时无法读取。");
  }
  const totals = buckets.reduce(
    (all, row) => ({
      failed: all.failed + row.failed,
      redeemed: all.redeemed + row.redeemed,
      signups: all.signups + row.signups,
      spent: all.spent + row.spent,
      submitted: all.submitted + row.submitted,
      succeeded: all.succeeded + row.succeeded,
    }),
    { failed: 0, redeemed: 0, signups: 0, spent: 0, submitted: 0, succeeded: 0 }
  );
  return { buckets, now, snapshot, totals };
}

export async function cancelQueuedGeneration(
  db: D1Database,
  id: string,
  now = Date.now()
) {
  // The scheduler also claims with WHERE mcp_phase='queued'. Only one transition can win.
  const result = await db
    .prepare(`UPDATE generation SET status='failed', completed_at=?1,
    refunded_at=CASE WHEN credit_cost > 0 THEN ?1 ELSE NULL END,
    updated_at=?1, error_code='admin_cancelled',
    error_message=CASE WHEN credit_cost > 0 THEN '站长取消了排队任务，预留积分已退还。'
      ELSE '站长取消了排队任务。' END
    WHERE id=?2 AND status='pending' AND mcp_phase='queued' AND mcp_key IS NULL
    RETURNING id`)
    .bind(now, id)
    .first<string>("id");
  return Boolean(result);
}
