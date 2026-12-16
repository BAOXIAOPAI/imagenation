import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  getAdminSiteAnnouncement,
  saveSiteAnnouncement,
  unpublishSiteAnnouncement,
} from "@/lib/site-announcement.functions";

export const Route = createFileRoute("/admin/announcements")({
  component: AnnouncementsPage,
  loader: () => getAdminSiteAnnouncement(),
});

function AnnouncementsPage() {
  const initial = Route.useLoaderData();
  const router = useRouter();
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function apply(action: "save" | "publish" | "unpublish") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "unpublish") {
        await unpublishSiteAnnouncement();
        setNotice("公告已下线。");
      } else {
        await saveSiteAnnouncement({
          data: { body, publish: action === "publish", title },
        });
        setNotice(action === "publish" ? "公告已发布到首页。" : "草稿已保存。");
      }
      await router.invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "暂时无法更新公告。");
    } finally {
      setBusy(false);
    }
  }

  const canSave = Boolean(title.trim() && body.trim()) && !busy;
  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <h2 className="font-heading text-3xl font-medium tracking-[-0.05em] sm:text-4xl">
          站点公告
        </h2>
        <p className="text-sm text-muted-foreground">
          {initial.publishedTitle
            ? `首页正在显示「${initial.publishedTitle}」。`
            : "目前没有已发布公告。"}
        </p>
      </header>
      <form
        className="grid max-w-2xl gap-5 rounded-3xl border p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) {
            apply("save");
          }
        }}
      >
        <Field>
          <FieldLabel htmlFor="notice-title">公告标题</FieldLabel>
          <Input
            id="notice-title"
            maxLength={80}
            onChange={(event) => setTitle(event.target.value)}
            required
            value={title}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="notice-body">公告正文</FieldLabel>
          <Textarea
            className="min-h-48"
            id="notice-body"
            maxLength={2000}
            onChange={(event) => setBody(event.target.value)}
            required
            value={body}
          />
        </Field>
        <FieldError>{error}</FieldError>
        <div aria-live="polite" className="text-sm">
          {notice}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!canSave} type="submit" variant="outline">
            保存草稿
          </Button>
          <Button
            disabled={!canSave}
            onClick={() => apply("publish")}
            type="button"
          >
            发布到首页
          </Button>
          {initial.revision ? (
            <Button
              disabled={busy}
              onClick={() => apply("unpublish")}
              type="button"
              variant="ghost"
            >
              下线公告
            </Button>
          ) : null}
        </div>
      </form>
    </section>
  );
}
