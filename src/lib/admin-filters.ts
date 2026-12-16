import { z } from "zod";

export const PAGE_SIZE = 30;

export const listSearchSchema = z.object({
  page: z.number().int().min(1).max(10_000).catch(1).optional(),
  pool: z.enum(["all", "local", "zenshi"]).catch("all").optional(),
  q: z.string().trim().max(120).catch("").optional(),
});

export const taskSearchSchema = listSearchSchema.extend({
  state: z
    .enum(["all", "queued", "running", "succeeded", "failed", "cancelled"])
    .catch("all")
    .optional(),
  userId: z.string().min(1).max(128).optional().catch(undefined),
});

export const ledgerReasons = [
  "grant",
  "purchase",
  "spend",
  "refund",
  "adjustment",
] as const;
export const ledgerSearchSchema = listSearchSchema.extend({
  reason: z.enum(ledgerReasons).optional().catch(undefined),
  userId: z.string().min(1).max(128).optional().catch(undefined),
});

export const ledgerLabels: Record<(typeof ledgerReasons)[number], string> = {
  adjustment: "人工调整",
  grant: "赠送",
  purchase: "购卡兑换",
  refund: "退还积分",
  spend: "生图预留 / 扣费",
};
