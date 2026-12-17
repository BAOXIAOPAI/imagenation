import { env } from "cloudflare:workers";
import type { ModelOption } from "@/lib/catalog";
import { InvalidRequestError } from "@/lib/errors";
import { availableModels, scheduler } from "@/lib/scheduler";
import type { GenerateInput } from "@/lib/validation";
import {
  decodeReference,
  invalidReference,
  referenceId,
  resolveReferences,
} from "@/mcp/references";

export function imagesOf(input: GenerateInput) {
  if (input.image && input.images) {
    throw invalidReference();
  }
  return input.images ?? (input.image ? [input.image] : []);
}
export function matchesModel(model: ModelOption, input: GenerateInput) {
  const mode = input.mode ?? "t2i";
  if (
    model.id !== input.model ||
    !(model.modes ?? ["t2i"]).includes(mode) ||
    (input.variant && !model.variants?.includes(input.variant))
  ) {
    return false;
  }
  const n = imagesOf(input).length;
  if (mode === "edit") {
    return (
      n > 0 &&
      n <= (model.max_refs ?? 0) &&
      (!(input.size && model.sizes.length) || model.sizes.includes(input.size))
    );
  }
  return !n && !!input.size && model.sizes.includes(input.size);
}
export async function uploadReference(
  user: string,
  value: string,
  model?: string
) {
  const models = await availableModels();
  if (
    !models.some((m) => (!model || m.id === model) && m.modes?.includes("edit"))
  ) {
    throw invalidReference();
  }
  const bytes = decodeReference(value);
  const result = await scheduler("/upload", {
    body: bytes,
    headers: { "X-Model": model ?? "", "X-Owner": user },
    method: "POST",
  });
  if (!result.ok) {
    throw new InvalidRequestError("参考图上传失败，请稍后重试。");
  }
  const { image, expires_at } = await result.json<{
    image: string;
    expires_at: number;
  }>();
  if (!referenceId.test(image)) {
    throw invalidReference();
  }
  return { expires_at, image };
}
export async function generationOptions(
  user: string,
  input: GenerateInput,
  inline = false
) {
  const ids: string[] = [];
  for (const image of imagesOf(input)) {
    if (referenceId.test(image)) {
      ids.push(image);
    } else if (inline) {
      // biome-ignore lint/performance/noAwaitInLoops: Keep only one decoded image in memory at a time.
      ids.push((await uploadReference(user, image, input.model)).image);
    } else {
      throw invalidReference();
    }
  }
  const refs = ids.length ? await resolveReferences(env.DB, user, ids) : null;
  return {
    mode: input.mode ?? "t2i",
    referenceChannel: refs?.channel ?? null,
    referenceIds: JSON.stringify(ids),
    seed: input.seed,
    variant: input.variant,
  };
}
