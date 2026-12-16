import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/legal-page";

export const Route = createFileRoute("/legal/refund")({
  component: () => (
    <LegalPage
      intro="生图失败后，系统会将预留积分退回原账号。"
      sections={[
        {
          body: "请在积分明细中查看退还记录，或在生图历史中确认任务结果。",
          heading: "生图失败退还积分",
        },
      ]}
      title="退款说明"
    />
  ),
});
