import { z } from "zod";
import { generateSchema } from "@/lib/validation";

// Model labels and free-form strings from discovery are not public metadata.
const modelId = z
  .string()
  .max(160)
  .regex(/^[\w-]+(?:\.\d+[\w-]*)*$/);
const imageSizePattern = /^\d{2,5}x\d{2,5}$/;
const image = generateSchema.extend({ model: modelId }).strict();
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
      "Submit one paid image. Use size for t2i. For mode=edit pass image or images (reference IDs, base64 or data URLs), up to max_refs. Optional variant (e.g. turbo), seed. Reuse idempotency_key on retry. wait_seconds waits for status, never consumes the image.",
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
      "List enabled models, modes, max_refs, variants, sizes and credit prices.",
    schema: empty,
  },
  upload_image: {
    description:
      "Upload one PNG/JPEG/WebP up to 8 MiB using base64 or data_url. Reuse the returned account-bound image ID for 24 hours.",
    schema: z
      .strictObject({
        base64: z.string().optional(),
        data_url: z.string().optional(),
        model: modelId.optional(),
      })
      .refine((v) => !!v.base64 !== !!v.data_url),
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
  models: {
    id: string;
    sizes: string[];
    cost: number;
    modes?: string[];
    variants?: string[];
    max_refs?: number;
  }[]
) {
  return models
    .filter((model) => modelId.safeParse(model.id).success)
    .map(({ id, sizes, cost, modes, max_refs, variants }) => ({
      cost,
      id,
      max_refs: max_refs ?? 0,
      modes: modes ?? ["t2i"],
      sizes: sizes.filter((size) => imageSizePattern.test(size)),
      variants: variants ?? [],
    }));
}
