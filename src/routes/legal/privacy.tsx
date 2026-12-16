import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/legal-page";

export const Route = createFileRoute("/legal/privacy")({
  component: () => (
    <LegalPage
      intro="以下说明 Imagenation 为提供生图与积分服务所处理的数据。"
      sections={[
        {
          body: "我们保存你的昵称、邮箱、登录所需的账号数据及积分流水。",
          heading: "账号与积分",
        },
        {
          body: "提示词与所选模型、尺寸会发送给生图服务。生成图片不公开。为处理用户支持、内容审核与站点管理，经过身份验证的指定管理员可以查看提示词、任务记录及图片；管理员查看与下载图片会留下操作日志。",
          heading: "生图任务",
        },
        {
          body: "生图历史和图片自任务结束起最多保留 3 天。你也可以在生图历史里删除已结束的记录，图片文件随后自动清理。积分流水用于余额核对。",
          heading: "图片留存",
        },
      ]}
      title="隐私说明"
    />
  ),
});
