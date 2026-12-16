import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { consumePublicRead } from "@/lib/rate-limit";
import { listPacks, safePurchaseUrl, shopSettings } from "@/lib/shop";

// No client-controlled includeDisabled flag. Admin reads retain their own guard.
export const getPublicShop = createServerFn({ method: "GET" }).handler(
  async () => {
    await consumePublicRead("shop", getRequestHeaders());
    const [packs, settings] = await Promise.all([listPacks(), shopSettings()]);
    return {
      packs: packs.map(
        ({
          id,
          name,
          credits,
          mcp_pass_hours,
          display_price,
          purchaseUrl,
        }) => ({
          credits,
          displayPrice: display_price,
          id,
          mcpPassHours: mcp_pass_hours,
          name,
          purchaseUrl,
        })
      ),
      shopUrl: safePurchaseUrl(settings.shop_url),
    };
  }
);
