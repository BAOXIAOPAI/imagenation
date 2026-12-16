import {
  type BrowserByokConfig,
  BrowserByokError,
  runBrowserByok,
  runBrowserLocal,
} from "./browser-byok.ts";
import { parseEngineRequest, RequestError } from "./request.ts";
import type { EngineRequest, EngineResult } from "./types.ts";

export type ProviderMode = "byok" | "platform" | "mock";
export type ResultSource = ProviderMode | "local";

export const PROVIDER_SOURCES = [
  { available: true, id: "byok", label: "使用自己的 API" },
  { available: false, id: "platform", label: "使用平台内置模型" },
  { available: true, id: "mock", label: "本地 Mock" },
] as const;

export async function runStudioRequest(
  mode: Exclude<ProviderMode, "platform">,
  raw: EngineRequest,
  config: BrowserByokConfig | null,
  signal?: AbortSignal
): Promise<{ result: EngineResult; elapsedMs: number; source: ResultSource }> {
  const started = performance.now();
  try {
    const request = parseEngineRequest(raw);
    const source = request.mode === "organize" ? "local" : mode;
    let result: EngineResult;
    if (source === "byok") {
      if (!config) {
        throw new BrowserByokError("config", "请先保存当前会话的 API 配置。");
      }
      result = await runBrowserByok(request, config, signal);
    } else {
      result = await runBrowserLocal(request);
    }
    return {
      elapsedMs: Math.round(performance.now() - started),
      result,
      source,
    };
  } catch (error) {
    if (error instanceof BrowserByokError || error instanceof RequestError) {
      throw error;
    }
    // biome-ignore lint/style/useErrorCause: Do not expose untrusted provider error text to the UI.
    throw new Error("提示词处理未完成，请检查输入和设置后重试。");
  }
}
