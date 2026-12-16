import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import type { GenerationView } from "@/lib/generation.functions";

export function AdminTaskContent({
  task,
}: {
  task: Pick<GenerationView, "prompt" | "imageUrl" | "id">;
}) {
  const [preview, setPreview] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="space-y-3">
      <details className="text-sm">
        <summary className="w-fit cursor-pointer py-1 text-muted-foreground">
          查看提示词
        </summary>
        <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-muted/50 p-3">
          {task.prompt}
        </p>
      </details>
      {task.imageUrl ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => setPreview(!preview)}
              size="sm"
              type="button"
              variant="outline"
            >
              {preview ? "收起图片" : "查看图片"}
            </Button>
            <a
              className={buttonVariants({ size: "sm", variant: "outline" })}
              href={`${task.imageUrl}?download=1`}
            >
              下载原图
            </a>
          </div>
          {preview ? (
            <div className="rounded-2xl border bg-muted/30 p-3">
              {failed ? (
                <p className="text-sm text-muted-foreground" role="status">
                  图片已过期或暂时无法加载，请刷新页面重试。
                </p>
              ) : (
                // biome-ignore lint/a11y/noNoninteractiveElementInteractions: onError reports a failed image request, not a user interaction.
                <img
                  alt={`任务 ${task.id} 的生成图片`}
                  className="max-h-96 max-w-full rounded-xl object-contain"
                  onError={() => setFailed(true)}
                  src={task.imageUrl}
                />
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
