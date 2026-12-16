import { env } from "cloudflare:workers";
import type { ShopSettings } from "@/lib/catalog";

export async function shopSettings(): Promise<ShopSettings> {
  const settings = await env.DB.prepare(
    "SELECT shop_url, signup_credits, generation_enabled, require_invitation FROM shop_settings WHERE id=1"
  ).first<ShopSettings>();
  if (!settings) {
    throw new Error("积分商店尚未初始化");
  }
  return settings;
}

export type CreditPack = {
  id: string;
  name: string;
  display_price: string;
  credits: number;
  mcp_pass_hours: number;
  enabled: number;
};

const HTTPS_URL = /^https:\/\/[^/?#@]+(?:[/?#]|$)/i;
const UNSAFE_URL_CHARACTERS = /[\p{White_Space}\p{Cc}\\]/u;

export function safePurchaseUrl(value: string): string {
  if (!HTTPS_URL.test(value) || UNSAFE_URL_CHARACTERS.test(value)) {
    return "";
  }
  const url = URL.parse(value);
  return url && !url.username && !url.password ? url.href : "";
}

export async function listPacks(includeDisabled = false) {
  const result = await env.DB.prepare(
    "SELECT id, name, display_price, credits, mcp_pass_hours, enabled, purchase_url FROM credit_package WHERE (? OR enabled=1) ORDER BY created_at, id"
  )
    .bind(Number(includeDisabled))
    .all<CreditPack & { purchase_url: string }>();
  return result.results.map(({ purchase_url, ...pack }) => ({
    ...pack,
    purchaseUrl: safePurchaseUrl(purchase_url),
  }));
}
