import { LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import type { BrowserByokConfig } from "@/lib/prompt-engine/browser-byok";
import type { ProviderMode } from "@/lib/prompt-engine/provider-registry";

type ProviderChoice = Exclude<ProviderMode, "platform">;
type Props = {
  config: BrowserByokConfig | null;
  configDraft: BrowserByokConfig;
  message: string;
  onClear: () => void;
  onProviderChange: (value: ProviderChoice) => void;
  onSave: () => void;
  onTest: () => void;
  pending: boolean;
  provider: ProviderChoice;
  testing: boolean;
  updateConfig: <K extends keyof BrowserByokConfig>(
    key: K,
    value: BrowserByokConfig[K]
  ) => void;
};

export function PromptStudioSettings({
  config,
  configDraft,
  message,
  onClear,
  onProviderChange,
  onSave,
  onTest,
  pending,
  provider,
  testing,
  updateConfig,
}: Props) {
  let sourceLabel = "未配置";
  if (provider === "mock") {
    sourceLabel = "本地 Mock";
  } else if (config) {
    sourceLabel = "自带 API 已保存";
  }

  return (
    <section className="rounded-2xl border border-border/70 bg-muted/20 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">AI 模型设置</h3>
        <span className="text-xs text-muted-foreground">{sourceLabel}</span>
      </div>
      <fieldset className="mt-3 grid gap-2" disabled={pending || testing}>
        <ProviderOption
          checked={provider === "byok"}
          label="使用自己的 API"
          note="当前可用 · 浏览器直连"
          onChange={() => onProviderChange("byok")}
        />
        <label
          aria-disabled="true"
          className="flex items-start gap-2 rounded-xl border border-border/70 p-3 text-sm opacity-55"
        >
          <input disabled name="prompt-provider" type="radio" />
          <span>
            <strong>使用平台内置模型</strong>
            <span className="block text-xs text-muted-foreground">
              未来功能 · 当前未开放
            </span>
          </span>
        </label>
        {import.meta.env.IMAGENATION_ALLOW_MOCK_UI ? (
          <ProviderOption
            checked={provider === "mock"}
            label="本地 Mock"
            note="模拟结果会明确标记"
            onChange={() => onProviderChange("mock")}
          />
        ) : null}
      </fieldset>

      {provider === "byok" ? (
        <div className="mt-4 grid gap-3">
          <TextField
            autoComplete="url"
            id="prompt-api-url"
            label="API 地址"
            onChange={(value) => updateConfig("baseUrl", value)}
            placeholder="https://api.example.com/v1"
            type="url"
            value={configDraft.baseUrl}
          />
          <TextField
            autoComplete="new-password"
            id="prompt-api-key"
            label="API Key"
            onChange={(value) => updateConfig("apiKey", value)}
            placeholder="只保存在页面内存"
            type="password"
            value={configDraft.apiKey}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              autoComplete="off"
              id="prompt-api-model"
              label="模型名称"
              onChange={(value) => updateConfig("model", value)}
              placeholder="服务商提供的模型 ID"
              value={configDraft.model}
            />
            <Field>
              <FieldLabel htmlFor="prompt-api-protocol">API 协议</FieldLabel>
              <NativeSelect
                id="prompt-api-protocol"
                onChange={(event) =>
                  updateConfig(
                    "protocol",
                    event.target.value as BrowserByokConfig["protocol"]
                  )
                }
                value={configDraft.protocol}
              >
                <NativeSelectOption value="chat-completions">
                  Chat Completions
                </NativeSelectOption>
                <NativeSelectOption value="responses">
                  Responses
                </NativeSelectOption>
              </NativeSelect>
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <NumberField
              id="prompt-temperature"
              label="温度"
              max={2}
              min={0}
              onChange={(value) => updateConfig("temperature", value)}
              step={0.1}
              value={configDraft.temperature ?? 0.7}
            />
            <NumberField
              id="prompt-max-tokens"
              label="最大输出 Token"
              max={16_384}
              min={64}
              onChange={(value) => updateConfig("maxOutputTokens", value)}
              value={configDraft.maxOutputTokens}
            />
            <NumberField
              id="prompt-timeout"
              label="超时（毫秒）"
              max={60_000}
              min={1000}
              onChange={(value) => updateConfig("timeoutMs", value)}
              step={1000}
              value={configDraft.timeoutMs}
            />
          </div>
          <FieldDescription>
            API Key
            只保存在当前页面内存，并会发往你填写的服务地址；刷新页面或关闭当前标签后需重新输入。费用由服务商收取，建议使用独立额度的
            Key，不要填入共用高权限密钥。服务需支持浏览器
            CORS；不支持时请换用支持 CORS 的服务商接口。
          </FieldDescription>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={testing || pending || !ready(configDraft)}
              onClick={onTest}
              type="button"
              variant="outline"
            >
              {testing ? (
                <LoaderCircle
                  className="animate-spin"
                  data-icon="inline-start"
                />
              ) : null}
              测试连接
            </Button>
            <Button
              disabled={testing || pending || !ready(configDraft)}
              onClick={onSave}
              type="button"
            >
              保存当前会话
            </Button>
            <Button
              disabled={testing || pending}
              onClick={onClear}
              type="button"
              variant="ghost"
            >
              清除配置
            </Button>
          </div>
          {message ? (
            <p
              aria-live="polite"
              className="text-xs text-muted-foreground"
              role="status"
            >
              {message}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            连接测试会发送一次最多 512 输出 Token
            的生成请求，可能产生服务商费用。
          </p>
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">
          Mock 仅用于演示与测试，不代表真实模型输出；提示词优化不扣 Imagenation
          积分。
        </p>
      )}
    </section>
  );
}

function ProviderOption({
  checked,
  label,
  note,
  onChange,
}: {
  checked: boolean;
  label: string;
  note: string;
  onChange: () => void;
}) {
  return (
    <label className="flex items-start gap-2 rounded-xl border border-border/70 p-3 text-sm">
      <input
        checked={checked}
        name="prompt-provider"
        onChange={onChange}
        type="radio"
      />
      <span>
        <strong>{label}</strong>
        <span className="block text-xs text-muted-foreground">{note}</span>
      </span>
    </label>
  );
}

function TextField({
  autoComplete,
  id,
  label,
  onChange,
  placeholder,
  type = "text",
  value,
}: {
  autoComplete?: string;
  id: string;
  label: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  value: string;
}) {
  return (
    <label className="grid gap-1 text-sm" htmlFor={id}>
      {label}
      <input
        autoComplete={autoComplete}
        className="h-10 min-w-0 rounded-xl border border-border bg-background px-3"
        id={id}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        type={type}
        value={value}
      />
    </label>
  );
}

function NumberField({
  id,
  label,
  max,
  min,
  onChange,
  step,
  value,
}: {
  id: string;
  label: string;
  max: number;
  min: number;
  onChange: (value: number) => void;
  step?: number;
  value: number;
}) {
  return (
    <label className="grid gap-1 text-sm" htmlFor={id}>
      {label}
      <input
        className="h-10 rounded-xl border border-border bg-background px-3"
        id={id}
        max={max}
        min={min}
        onChange={(event) => onChange(Number(event.target.value))}
        step={step}
        type="number"
        value={value}
      />
    </label>
  );
}

function ready(config: BrowserByokConfig) {
  return Boolean(
    config.apiKey.trim() && config.baseUrl.trim() && config.model.trim()
  );
}
