import { z } from "zod";
import { generateSchema } from "@/lib/validation";

// Model labels and free-form strings from discovery are not public metadata.
const modelId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const imageSizePattern = /^\d{2,5}x\d{2,5}$/;
const image = generateSchema
  .extend({ mode: z.literal("t2i").optional(), model: modelId })
  .strict();
const idempotency = z
  .string()
  .regex(/^[\w-]{8,100}$/)
  .optional();
const task = z.strictObject({ task_id: z.uuid() });
const empty = z.strictObject({});

export const tools = {
  batch_generate_images: {
    description:
      "Reserve full model-priced credits for the entire batch or submit nothing, including with an active pass. Count all images; enforce the daily limit only without an active pass. Images execute sequentially in input order.",
    schema: z.strictObject({
      idempotency_key: idempotency,
      images: z.array(image).min(1).max(5),
    }),
  },
  generate_image: {
    description:
      "Submit one paid image. Reuse idempotency_key on retry. wait_seconds waits for status, never consumes the image.",
    schema: image.extend({
      idempotency_key: idempotency,
      wait_seconds: z.number().int().min(0).max(20).optional(),
    }),
  },
  get_quota: {
    description:
      "Read spendable credits, Beijing-day usage, daily_limit baseline, daily_limit_exempt and pass expiry. An active pass removes only the daily limit: limit and remaining are null; images still cost credits.",
    schema: empty,
  },
  get_result: {
    description:
      "Collect an image once as inline MCP image content. The result expires 15 minutes after completion.",
    schema: task,
  },
  get_task: {
    description: "Read the status of one of this account's MCP tasks.",
    schema: task,
  },
  list_models: {
    description:
      "List available text-to-image models, sizes and prices in site credits.",
    schema: empty,
  },
};

export const publicToolList = Object.entries(tools).map(
  ([name, { description, schema }]) => ({
    description,
    inputSchema: z.toJSONSchema(schema, { target: "draft-7" }),
    name,
  })
);

export function publicModels(
  models: { id: string; sizes: string[]; cost: number }[]
) {
  return models
    .filter((model) => modelId.safeParse(model.id).success)
    .map(({ id, sizes, cost }) => ({
      cost,
      id,
      modes: ["t2i"],
      sizes: sizes.filter((size) => imageSizePattern.test(size)),
    }));
}
