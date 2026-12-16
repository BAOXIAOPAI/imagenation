import type { FormEvent } from "react";
import { useState } from "react";
import { PromptStudioControls } from "@/components/prompt-studio-controls";
import { PromptStudioResults } from "@/components/prompt-studio-results";
import { PromptStudioSettings } from "@/components/prompt-studio-settings";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { generationStyleId } from "@/lib/generation-styles";
import {
  type BrowserByokConfig,
  BrowserByokError,
} from "@/lib/prompt-engine/browser-byok";
import { MAX_PROMPT_LENGTH, PROFILES } from "@/lib/prompt-engine/index";
import { moderateText } from "@/lib/prompt-engine/moderation";
import {
  type ProviderMode,
  type ResultSource,
  runStudioRequest,
} from "@/lib/prompt-engine/provider-registry";
import type {
  EngineRequest,
  EngineResult,
  Mode,
  Slot,
} from "@/lib/prompt-engine/types";

const EMPTY_CONFIG: BrowserByokConfig = {
  apiKey: "",
  baseUrl: "",
  maxOutputTokens: 2048,
  model: "",
  protocol: "chat-completions",
  temperature: 0.7,
  timeoutMs: 30_000,
};
const SOURCE_LABELS: Record<ResultSource, string> = {
  byok: "自带 API",
  local: "本地规则整理",
  mock: "Mock 演示结果",
  platform: "平台内置模型",
};
type Props = {
  availableModelIds: string[];
  initialModelId: string;
  initialPrompt: string;
  onApply: (prompt: string) => void;
  onSessionConfigChange: (config: BrowserByokConfig | null) => void;
  sessionConfig: BrowserByokConfig | null;
};

type ResultBatch = {
  mode: Mode;
  result: EngineResult;
  source: ResultSource;
  sourceText: string;
};

function sameConfig(left: BrowserByokConfig | null, right: BrowserByokConfig) {
  return Boolean(
    left &&
      left.apiKey === right.apiKey &&
      left.baseUrl === right.baseUrl &&
      left.maxOutputTokens === right.maxOutputTokens &&
      left.model === right.model &&
      left.protocol === right.protocol &&
      left.responseFormat === right.responseFormat &&
      left.temperature === right.temperature &&
      left.timeoutMs === right.timeoutMs
  );
}

export function PromptStudio({
  availableModelIds,
  initialModelId,
  initialPrompt,
  onApply,
  onSessionConfigChange,
  sessionConfig,
}: Props) {
  const availableStyles = new Set(availableModelIds.map(generationStyleId));
  const activeProfiles = PROFILES.filter((item) =>
    availableStyles.has(item.id)
  );
  const initialStyleId = generationStyleId(initialModelId);
  const initialProfileId = activeProfiles.some(
    (item) => item.id === initialStyleId
  )
    ? initialStyleId
    : (activeProfiles[0]?.id ?? PROFILES[0].id);
  const [mode, setMode] = useState<Mode>(
    initialPrompt.trim() ? "refine" : "generate"
  );
  const [modelId, setModelId] = useState(initialProfileId);
  const [text, setText] = useState(initialPrompt);
  const [count, setCount] = useState(3);
  const [editSlots, setEditSlots] = useState<Slot[]>(["setting"]);
  const [provider, setProvider] =
    useState<Exclude<ProviderMode, "platform">>("byok");
  const [config, setConfig] = useState<BrowserByokConfig | null>(sessionConfig);
  const [configDraft, setConfigDraft] = useState<BrowserByokConfig>(
    sessionConfig ?? EMPTY_CONFIG
  );
  const [configMessage, setConfigMessage] = useState("");
  const [testing, setTesting] = useState(false);
  const [resultBatch, setResultBatch] = useState<ResultBatch | null>(null);
  const [selected, setSelected] = useState(0);
  const [editedText, setEditedText] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const profile =
    activeProfiles.find((item) => item.id === modelId) ??
    activeProfiles[0] ??
    PROFILES[0];
  const result = resultBatch?.result ?? null;
  const candidate = result?.candidates[selected];
  const output = candidate ? (editedText ?? candidate.positive) : "";
  const dirty = Boolean(candidate && output !== candidate.positive);
  const canRun = Boolean(
    text.trim() &&
      !pending &&
      !testing &&
      (mode === "organize" ||
        provider === "mock" ||
        sameConfig(config, configDraft)) &&
      (mode !== "edit" || (candidate && editSlots.length > 0))
  );

  function chooseMode(next: Mode) {
    if (pending) {
      return;
    }
    if (next === "edit" && resultBatch) {
      setModelId(resultBatch.result.profile.id);
      setText("");
    }
    setMode(next);
    setError("");
  }

  function chooseCandidate(index: number) {
    setSelected(index);
    setEditedText(null);
    setError("");
  }

  function updateConfig<K extends keyof BrowserByokConfig>(
    key: K,
    value: BrowserByokConfig[K]
  ) {
    setConfigDraft((current) => ({ ...current, [key]: value }));
    setConfigMessage(config ? "配置已修改；保存后才能使用新设置生成。" : "");
  }

  async function testConnection() {
    setTesting(true);
    setConfigMessage("正在直接连接填写的服务地址…");
    try {
      await runStudioRequest(
        "byok",
        {
          count: 1,
          input: "A red fox in a snowy forest",
          mode: "generate",
          modelId: profile.id,
        },
        configDraft
      );
      setConfigMessage(
        "连接成功。测试发送了一次生成请求；请留意服务商可能计费。当前配置尚未保存。"
      );
    } catch (cause) {
      setConfigMessage(
        cause instanceof BrowserByokError
          ? cause.message
          : "连接失败，请检查地址、模型和 API Key。若地址可访问，请确认 API 支持 CORS。"
      );
    } finally {
      setTesting(false);
    }
  }

  function saveConfig() {
    const next = { ...configDraft };
    setConfig(next);
    onSessionConfigChange(next);
    setProvider("byok");
    setConfigMessage(
      "已保存到当前页面内存；关闭助手或刷新页面后需要重新输入。"
    );
  }

  function clearConfig() {
    setConfig(null);
    setConfigDraft({ ...EMPTY_CONFIG });
    onSessionConfigChange(null);
    setProvider("byok");
    setConfigMessage("当前会话的 API 配置已清除。");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canRun) {
      return;
    }
    const current = candidate;
    const isEdit = mode === "edit";
    const isOrganize = mode === "organize";
    const request: EngineRequest = {
      count: isEdit || isOrganize ? 1 : count,
      input: text,
      mode,
      modelId,
      ...(isEdit && current ? { base: current.draft, editSlots } : {}),
    };
    setPending(true);
    setError("");
    setStatus("正在进行本地内容安全检查…");
    try {
      const { result: next, source } = await runStudioRequest(
        provider,
        request,
        config
      );
      setResultBatch({
        mode,
        result: next,
        source,
        sourceText: isEdit && current ? current.positive : text,
      });
      setSelected(0);
      setEditedText(null);
      setStatus(
        "已生成 " +
          next.candidates.length +
          " 个结果 · " +
          SOURCE_LABELS[source]
      );
    } catch (cause) {
      setError(
        cause instanceof BrowserByokError
          ? cause.message
          : "提示词处理未完成，请检查输入和设置后重试。"
      );
    } finally {
      setPending(false);
    }
  }

  function apply() {
    if (!output.trim() || output.length > MAX_PROMPT_LENGTH || pending) {
      return;
    }
    if (moderateText(output).decision !== "allow") {
      setError("当前文本未通过内容安全检查，无法回填。");
      return;
    }
    onApply(output);
  }

  return (
    <div className="flex max-h-[min(88dvh,900px)] flex-col overflow-hidden">
      <DialogHeader className="shrink-0 border-b border-border/70 px-5 py-4 pr-14 sm:px-7">
        <DialogTitle className="text-xl tracking-tight">
          提示词工作台
        </DialogTitle>
        <DialogDescription>
          生成候选、局部修改并检查内容。回填只更新主站提示词，不会提交生图。
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.2fr)]">
        <div className="flex flex-col gap-5 border-border/70 p-5 lg:border-r sm:p-7">
          <PromptStudioSettings
            config={config}
            configDraft={configDraft}
            message={configMessage}
            onClear={clearConfig}
            onProviderChange={setProvider}
            onSave={saveConfig}
            onTest={testConnection}
            pending={pending}
            provider={provider}
            testing={testing}
            updateConfig={updateConfig}
          />
          <PromptStudioControls
            activeProfiles={activeProfiles}
            candidateAvailable={Boolean(candidate)}
            canRun={canRun}
            count={count}
            error={error}
            mode={mode}
            onCountChange={setCount}
            onModeChange={chooseMode}
            onModelChange={setModelId}
            onSubmit={submit}
            onTextChange={setText}
            pending={pending}
            profile={profile}
            result={result}
            selectedSlots={editSlots}
            setSelectedSlots={setEditSlots}
            status={status}
            text={text}
          />
        </div>
        <PromptStudioResults
          candidate={candidate}
          dirty={dirty}
          editedText={editedText}
          mode={resultBatch?.mode ?? null}
          onApply={apply}
          onChooseCandidate={chooseCandidate}
          onEditedTextChange={setEditedText}
          onStartEdit={() => chooseMode("edit")}
          pending={pending}
          profile={result?.profile}
          result={result}
          selected={selected}
          sourceLabel={resultBatch ? SOURCE_LABELS[resultBatch.source] : ""}
          sourceText={resultBatch?.sourceText ?? ""}
        />
      </div>
    </div>
  );
}
