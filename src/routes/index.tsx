import { createFileRoute, getRouteApi, redirect } from "@tanstack/react-router";

import { ImageGenerator } from "@/components/image-generator";
import { getGenerationCatalog } from "@/lib/catalog.functions";
import { getDailyCheckInStatus } from "@/lib/credits.functions";
import { listGenerations } from "@/lib/generation.functions";
import { canUsePromptStudioBeta } from "@/lib/prompt-beta.functions";
import { getSetupStatus } from "@/lib/setup.functions";
import { getSiteAnnouncement } from "@/lib/site-announcement.functions";

const rootApi = getRouteApi("__root__");

export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    const { complete } = await getSetupStatus();

    if (!complete) {
      throw redirect({ to: "/setup" });
    }
  },
  component: CreatePage,
  head: () => ({
    meta: [
      { title: "Imagenation · AI 生图工作台" },
      {
        content: "选择生图风格，输入提示词，生成并下载你的图片。",
        name: "description",
      },
    ],
  }),
  // A signed-out visitor still gets the whole app, just with nothing of their
  // own in it. There is no landing page to send them to.
  loader: async () => {
    const [recent, catalog, promptStudioBeta, announcement, dailyCheckIn] =
      await Promise.all([
        listGenerations(),
        getGenerationCatalog(),
        canUsePromptStudioBeta(),
        getSiteAnnouncement(),
        getDailyCheckInStatus(),
      ]);
    return {
      announcement,
      dailyCheckIn,
      promptStudioBeta,
      recent: recent ?? [],
      ...catalog,
    };
  },
});

function CreatePage() {
  const {
    announcement,
    dailyCheckIn,
    recent,
    models,
    enabled,
    mock,
    promptStudioBeta,
  } = Route.useLoaderData();
  const { balance, creditExempt, signedIn } = rootApi.useLoaderData();

  return (
    <main>
      <ImageGenerator
        announcement={announcement}
        balance={balance}
        creditExempt={creditExempt}
        dailyCheckIn={dailyCheckIn}
        enabled={enabled}
        mock={mock}
        models={models}
        promptStudioBeta={promptStudioBeta}
        recent={recent}
        signedIn={signedIn}
      />
    </main>
  );
}
