import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/legal-page";

export const Route = createFileRoute("/legal/terms")({
  component: () => (
    <LegalPage
      intro="使用 Imagenation 生成图片前，请阅读以下服务说明。"
      sections={[
        {
          body: "提交生图任务时系统预留页面所示积分。生成成功后完成扣费，失败时自动退还。",
          heading: "积分使用",
        },
        {
          body: "每日签到或成功邀请新用户注册可获得积分。",
          heading: "获取积分",
        },
        {
          body: "生图历史和图片自任务结束起保留 3 天。你可以提前删除已结束的记录，请先下载需要留存的作品。",
          heading: "图片下载",
        },
      ]}
      title="使用条款"
    />
  ),
});
