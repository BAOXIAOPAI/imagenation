export type ModelOption = {
  id: string;
  label: string;
  sizes: string[];
  modes?: ("t2i" | "edit")[];
  variants?: string[];
  max_refs?: number;
  cost: number;
};
export const IMAGE_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;

export type ShopSettings = {
  shop_url: string;
  signup_credits: number;
  generation_enabled: number;
  require_invitation: number;
};

export const modelLabels: Record<string, string> = {
  "mock-anime": "动漫",
  "mock-general": "通用生图",
  "mock-illustration": "动漫插画",
  "mock-realistic": "写实",
  "mock-semi-real": "半写实动漫",
};
