import { z } from "zod";

export const MAX_PROMPT_LENGTH = 2000;
export const generateSchema = z.object({
  model: z.string().trim().min(1).max(160),
  prompt: z.string().trim().min(1).max(MAX_PROMPT_LENGTH),
  size: z.string().regex(/^\d{2,5}x\d{2,5}$/),
});

export const creditAdjustmentSchema = z.object({
  credits: z
    .number()
    .int()
    .min(-10_000)
    .max(10_000)
    .refine((value) => value !== 0, {
      message: "请输入非零的积分调整量。",
    }),
  note: z.string().trim().min(2, "请填写至少 2 个字符的调整原因。").max(200),
  requestId: z.uuid(),
  userId: z.string().min(1),
});

export type GenerateInput = z.infer<typeof generateSchema>;
