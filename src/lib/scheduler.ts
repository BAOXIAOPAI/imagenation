import { env } from "cloudflare:workers";
import { type ModelOption, modelLabels } from "@/lib/catalog";
import type { Model } from "@/mcp/mcp";

const IMAGE_SIZE_PATTERN = /^\d{2,5}x\d{2,5}$/;

export type KeyStatus = {
  id: string;
  name: string;
  enabled: boolean;
  health: string;
  calls: number;
  failures: number;
  active: number;
  cooldownUntil: number;
  lastError: string | null;
  lastFailureAt: number | null;
  modelCheckedAt: number | null;
  nextSubmitAt: number;
  concurrency: number;
  groupId: string;
  groupConcurrency: number;
  callIntervalMs: number;
  submitIntervalMs: number;
  groupSubmitIntervalMs: number;
  groupCallIntervalMs: number;
  models: Model[];
};

export function scheduler(path: string, init?: RequestInit): Promise<Response> {
  return env.SCHEDULER.getByName("imagenation-mcp-v1").fetch(
    `https://scheduler.internal${path}`,
    init
  );
}

export async function discoverModels(refreshInBackground = false) {
  const response = await scheduler(
    refreshInBackground ? "/models?refresh=background" : "/models"
  );
  if (!response.ok) {
    throw new Error("模型目录暂时不可用。");
  }
  return mergeModels(await response.json<Model[]>());
}

export function mergeModels(models: Model[]) {
  const merged = new Map<string, Model>();
  for (const model of models) {
    const sizes = [
      ...new Set([...(merged.get(model.id)?.sizes ?? []), ...model.sizes]),
    ].filter((size) => IMAGE_SIZE_PATTERN.test(size));
    if (
      model.kind === "video" ||
      (model.modes && !model.modes.some((m) => m === "edit" || m === "t2i"))
    ) {
      continue;
    }
    const previous = merged.get(model.id);
    if (sizes.length || model.modes?.includes("edit")) {
      merged.set(model.id, {
        ...model,
        free: previous?.free !== false && model.free !== false,
        max_refs: Math.max(previous?.max_refs ?? 0, model.max_refs ?? 0),
        modes: [
          ...new Set([
            ...(previous?.modes ?? []),
            ...(model.modes ?? ["t2i" as const]),
          ]),
        ],
        sizes,
        variants: [
          ...new Set([
            ...(previous?.variants ?? []),
            ...(model.variants ?? []),
          ]),
        ],
      });
    }
  }
  return [...merged.values()];
}

export type ModelSettings = {
  id: string;
  label: string;
  cost: number;
  enabled: number;
};

export async function modelSettings() {
  const { results } = await env.DB.prepare(
    "SELECT id, label, cost, enabled FROM model_settings"
  ).all<ModelSettings>();
  return new Map(results.map((row) => [row.id, row]));
}

export async function availableModels(options?: {
  refreshInBackground: boolean;
}): Promise<ModelOption[]> {
  const [models, settings] = await Promise.all([
    discoverModels(options?.refreshInBackground),
    modelSettings(),
  ]);
  return models
    .filter(
      (model) =>
        settings.get(model.id)?.enabled === 1 ||
        (model.free !== false && !settings.has(model.id))
    )
    .map((model) => {
      const config = settings.get(model.id);
      return {
        cost: config?.cost ?? 2,
        id: model.id,
        label: config?.label ?? modelLabels[model.id] ?? model.label,
        max_refs: model.max_refs,
        modes: model.modes,
        sizes: model.sizes,
        variants: model.variants,
      };
    });
}

export async function readKeyPool(probe = false) {
  const result = await scheduler(probe ? "/keys?probe=1" : "/keys");
  if (!result.ok) {
    throw new Error("暂时无法读取调度器状态。");
  }
  return result.json<KeyStatus[]>();
}
