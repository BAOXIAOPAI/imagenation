import { z } from "zod";

export const MAX_PROMPT_LENGTH = 2000;
export const generateSchema = z.object({
  image: z.string().min(1).max(11_184_850).optional(),
  images: z.array(z.string().min(1).max(11_184_850)).min(1).max(16).optional(),
  mode: z.enum(["t2i", "edit"]).optional(),
  model: z.string().trim().min(1).max(160),
  prompt: z.string().trim().min(1).max(MAX_PROMPT_LENGTH),
  seed: z.number().int().nonnegative().optional(),
  size: z
    .string()
    .regex(/^\d{2,5}x\d{2,5}$/)
    .optional(),
  variant: z
    .string()
    .regex(/^[\w-]{1,64}$/)
    .optional(),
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
