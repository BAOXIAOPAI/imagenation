import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { z } from "zod";
import { recordAdminAudit } from "@/lib/admin-audit";
import { ensureAdminMutation } from "@/lib/admin-security";
import { ensureAdmin } from "@/lib/auth.functions";
import { consumePublicRead } from "@/lib/rate-limit";

export type PublishedAnnouncement = {
  title: string;
  body: string;
  revision: string;
};

export type AnnouncementHistoryItem = {
  id: string;
  title: string;
  body: string;
  revision: string;
  publishedAt: number;
};

const draft = {
  body: [
    "1. 个人生图工作站\n本站为个人搭建与维护的 AI 生图工作站，仅供日常体验与创作使用，并非商业托管服务。",
    "2. 渠道可能不稳定\n受上游算力与接口波动影响，生图通道可能偶尔繁忙、较慢或暂时不可用。提交前可先点击左侧「检测通道」查看状态；如生成失败，预留积分会自动原路退还。",
    "3. 建议生成后直接保存\n受存储容量限制，生图历史与图片仅保留 3 天，到期会自动清理。生成满意的图片后，建议直接下载保存到本地。",
  ].join("\n\n"),
  title: "站点使用说明",
};

export const getSiteAnnouncement = createServerFn({ method: "GET" }).handler(
  async () => {
    await consumePublicRead("site-announcement", getRequestHeaders());
    return env.DB.prepare(
      "SELECT published_title AS title, published_body AS body, revision FROM site_announcement WHERE id=1 AND revision IS NOT NULL"
    ).first<PublishedAnnouncement>();
  }
);

export const getSiteAnnouncementHistory = createServerFn({
  method: "GET",
}).handler(async () => {
  await consumePublicRead("site-announcement-history", getRequestHeaders());
  const { results } = await env.DB.prepare(
    "SELECT id, title, body, revision, published_at AS publishedAt FROM site_announcement_history ORDER BY published_at DESC, rowid DESC LIMIT 20"
  ).all<AnnouncementHistoryItem>();
  return results;
});

export const getAdminSiteAnnouncement = createServerFn({
  method: "GET",
}).handler(async () => {
  await ensureAdmin();
  const [row, history] = await Promise.all([
    env.DB.prepare(
      "SELECT draft_title AS title, draft_body AS body, revision, published_title AS publishedTitle FROM site_announcement WHERE id=1"
    ).first<
      typeof draft & { revision: string | null; publishedTitle: string | null }
    >(),
    env.DB.prepare(
      "SELECT id, title, body, revision, published_at AS publishedAt FROM site_announcement_history ORDER BY published_at DESC, rowid DESC LIMIT 50"
    ).all<AnnouncementHistoryItem>(),
  ]);
  return {
    ...(row ?? { ...draft, publishedTitle: null, revision: null }),
    history: history.results,
  };
});

export const saveSiteAnnouncement = createServerFn({ method: "POST" })
  .validator(
    z.object({
      body: z.string().trim().min(1).max(2000),
      publish: z.boolean(),
      title: z.string().trim().min(1).max(80),
    })
  )
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    const revision = data.publish ? crypto.randomUUID() : null;
    const statements = [
      env.DB.prepare(
        `INSERT INTO site_announcement(id,draft_title,draft_body,published_title,published_body,revision)
       VALUES(1,?1,?2,CASE WHEN ?3 IS NOT NULL THEN ?1 END,CASE WHEN ?3 IS NOT NULL THEN ?2 END,?3)
       ON CONFLICT(id) DO UPDATE SET draft_title=excluded.draft_title,draft_body=excluded.draft_body,
         published_title=COALESCE(excluded.published_title,site_announcement.published_title),
         published_body=COALESCE(excluded.published_body,site_announcement.published_body),
         revision=COALESCE(excluded.revision,site_announcement.revision)`
      ).bind(data.title, data.body, revision),
    ];
    if (revision) {
      statements.push(
        env.DB.prepare(
          "INSERT INTO site_announcement_history(id,title,body,revision,published_at) VALUES(?,?,?,?,?)"
        ).bind(crypto.randomUUID(), data.title, data.body, revision, Date.now())
      );
    }
    await env.DB.batch(statements);
    await recordAdminAudit(actor.user.id, {
      action: data.publish
        ? "announcement.published"
        : "announcement.draft_saved",
      targetId: "1",
      targetType: "site_announcement",
    });
  });

export const deleteSiteAnnouncementHistoryItem = createServerFn({
  method: "POST",
})
  .validator(z.object({ id: z.string().trim().min(1).max(80) }))
  .handler(async ({ data }) => {
    const actor = await ensureAdminMutation();
    await env.DB.prepare("DELETE FROM site_announcement_history WHERE id=?")
      .bind(data.id)
      .run();
    await recordAdminAudit(actor.user.id, {
      action: "announcement.history_deleted",
      targetId: data.id,
      targetType: "site_announcement_history",
    });
  });

export const unpublishSiteAnnouncement = createServerFn({
  method: "POST",
}).handler(async () => {
  const actor = await ensureAdminMutation();
  await env.DB.prepare(
    "UPDATE site_announcement SET published_title=NULL,published_body=NULL,revision=NULL WHERE id=1"
  ).run();
  await recordAdminAudit(actor.user.id, {
    action: "announcement.unpublished",
    targetId: "1",
    targetType: "site_announcement",
  });
});
