import { Buffer } from "node:buffer";

const RETRY_SECONDS_PATTERN = /^\d+$/;
const SSE_LINE_PATTERN = /\r?\n/;
const SSE_LEADING_SPACE_PATTERN = /^ /;
const SSE_BOUNDARY_PATTERN = /\r?\n\r?\n/;
/** Server-only Streamable HTTP MCP client. Never serialize configuration or upstream errors. */
export interface Model {
  free?: boolean;
  id: string;
  kind?: string;
  label: string;
  max_refs?: number;
  modes?: ("t2i" | "edit")[];
  sizes: string[];
  variants?: string[];
}
const modelPattern = /^[\w-]+(?:\.\d+[\w-]*)*$/;
const variantPattern = /^[\w-]{1,64}$/;
const referencePattern = /^up_[\w-]{1,120}$/;
const sizePattern = /^\d{2,5}x\d{2,5}$/;
export function parseModel(model: Record<string, unknown>): Model[] {
  if (
    model.kind === "video" ||
    typeof model.id !== "string" ||
    model.id.length > 160 ||
    !modelPattern.test(model.id)
  ) {
    return [];
  }
  const sizes = Array.isArray(model.sizes)
    ? model.sizes.filter(
        (size): size is string =>
          typeof size === "string" && sizePattern.test(size)
      )
    : [];
  const advertised = model.modes === undefined ? ["t2i"] : model.modes;
  const modes = (Array.isArray(advertised) ? advertised : []).filter(
    (m): m is "edit" | "t2i" =>
      m === "edit" || (m === "t2i" && sizes.length > 0)
  );
  if (!modes.length) {
    return [];
  }
  const variants = Array.isArray(model.variants)
    ? model.variants
    : Object.keys(object(model.variants) ? model.variants : {});
  const refs =
    typeof model.max_refs === "number" && Number.isInteger(model.max_refs)
      ? model.max_refs
      : 1;
  return [
    {
      free: model.free !== false,
      id: model.id,
      label: model.id,
      max_refs: modes.includes("edit") ? Math.max(0, Math.min(16, refs)) : 0,
      modes,
      sizes,
      variants: variants.filter(
        (v): v is string => typeof v === "string" && variantPattern.test(v)
      ),
    },
  ];
}
export interface GenerationInput {
  images?: string[];
  mode?: "edit" | "t2i";
  model: string;
  prompt: string;
  seed?: number;
  size?: string;
  variant?: string;
}
export interface TaskStatus {
  id: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
}
export interface ImageResult {
  bytes: Uint8Array;
  mimeType: "image/png" | "image/jpeg";
}
export class McpError extends Error {
  readonly code: string;
  readonly definiteRejection: boolean;
  readonly detail?: string;
  submissionMayHaveBeenSent = false;
  retryAfterMs?: number;
  constructor(code: string, definiteRejection = false, detail?: string) {
    super(`MCP ${code}`);
    this.code = code;
    this.definiteRejection = definiteRejection;
    this.detail = detail;
    this.name = "McpError";
  }
}
interface Config {
  allowedImageHosts: string[];
  endpoint: string;
  mock?: boolean;
  token?: string;
}
interface Options {
  beforeRequest?: (request: { method: string; tool?: string }) => Promise<void>;
  fetch?: typeof fetch;
}
type RecordValue = Record<string, unknown>;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 28 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const USER_AGENT = "Imagenation-SaaS/1.0";
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TRAILING_DOT_PATTERN = /\.$/;
const ALPHA_START_PATTERN = /^[a-z]/;
const RESERVED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".test",
  ".example",
  ".onion",
  ".home.arpa",
];
function normalizeImageHost(value: string, mock: boolean): string | undefined {
  const host = value.trim().toLowerCase().replace(TRAILING_DOT_PATTERN, "");
  const labels = host.split(".");
  if (
    host.length > 253 ||
    labels.length < 2 ||
    !labels.every(
      (label) => label.length <= 63 && DNS_LABEL_PATTERN.test(label)
    ) ||
    !ALPHA_START_PATTERN.test(labels.at(-1) ?? "")
  ) {
    return;
  }
  if (host.endsWith(".invalid")) {
    return mock ? host : undefined;
  }
  if (RESERVED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return;
  }
  return host;
}
function object(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
// Never infer a billing decision from a message, an HTTP status or echoed prompt.
const MODERATION_CODES = new Set([
  "moderation",
  "content_policy_violation",
  "content_filter",
  "safety_filter",
]);
function moderationCode(data: RecordValue) {
  const code =
    data.error_code ?? (object(data.error) ? data.error.code : data.code);
  return typeof code === "string" && MODERATION_CODES.has(code);
}
function failStatus(status: number, retryAfter?: string | null): never {
  // A gateway timeout is not proof that a mutating request was never accepted.
  if (status === 408 || status === 499) {
    throw new McpError("timeout");
  }
  if (status === 401 || status === 403) {
    throw new McpError("auth", true);
  }
  if (status === 429) {
    const error = new McpError("rate", true);
    if (retryAfter) {
      const delay = RETRY_SECONDS_PATTERN.test(retryAfter)
        ? Number(retryAfter) * 1000
        : Date.parse(retryAfter) - Date.now();
      if (Number.isFinite(delay) && delay > 0) {
        error.retryAfterMs = delay;
      }
    }
    throw error;
  }
  if (status >= 400 && status < 500) {
    throw new McpError("rejected", true);
  }
  throw new McpError("upstream");
}
function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    // biome-ignore lint/style/useErrorCause: Parser exceptions may contain untrusted upstream response text.
    throw new McpError("protocol");
  }
}
function content(result: unknown): RecordValue[] {
  if (!(object(result) && Array.isArray(result.content))) {
    throw new McpError("protocol");
  }
  return result.content.filter(object);
}
function extractPayload(result: unknown): {
  data: RecordValue;
  structured: boolean;
} {
  if (object(result) && object(result.structuredContent)) {
    return { data: result.structuredContent, structured: true };
  }
  for (const block of content(result)) {
    if (block.type !== "text" || typeof block.text !== "string") {
      continue;
    }
    const start = block.text.indexOf("{");
    const end = block.text.lastIndexOf("}");
    if (start < 0 || end <= start) {
      continue;
    }
    const parsed = parseJson(block.text.slice(start, end + 1));
    if (object(parsed)) {
      // Some upstreams wrap JSON in prose. It remains readable for legacy
      // metadata, but only an actual structured response may decide billing.
      return {
        data: parsed,
        structured: block.text.trim() === block.text.slice(start, end + 1),
      };
    }
  }
  throw new McpError("protocol");
}
function payload(result: unknown): RecordValue {
  return extractPayload(result).data;
}
function imageResult(bytes: Uint8Array, declared?: string): ImageResult {
  if (bytes.length < 4) {
    throw new McpError("image", false, "empty");
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new McpError("image", false, "oversized");
  }
  const png =
    bytes.length >= 33 &&
    PNG_SIGNATURE.every((value, index) => bytes[index] === value) &&
    String.fromCharCode(...bytes.slice(12, 16)) === "IHDR";
  const jpeg =
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes.at(-2) === 0xff &&
    bytes.at(-1) === 0xd9;
  let mimeType: ImageResult["mimeType"] | undefined;
  if (png) {
    mimeType = "image/png";
  }
  if (jpeg) {
    mimeType = "image/jpeg";
  }
  if (
    !mimeType ||
    (declared &&
      declared !== "application/octet-stream" &&
      declared !== mimeType)
  ) {
    throw new McpError("image", false, "invalid_format");
  }
  return { bytes, mimeType };
}
async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal
) {
  if (signal.aborted) {
    throw new McpError("timeout");
  }
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new McpError("timeout"));
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
async function readBytes(
  response: Response,
  signal: AbortSignal,
  limit: number
): Promise<Uint8Array> {
  const length = response.headers.get("content-length");
  if (length && Number(length) > limit) {
    await response.body?.cancel();
    throw new McpError("image", false, "oversized");
  }
  if (!response.body) {
    throw new McpError("protocol");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: A stream reader must consume chunks in order.
      const { value, done } = await readChunk(reader, signal);
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > limit) {
        throw new McpError("image", false, "oversized");
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
function rpcValue(value: unknown, id: number): RecordValue | undefined {
  if (!object(value) || value.jsonrpc !== "2.0" || value.id !== id) {
    return;
  }
  return value;
}
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Keep JSON-RPC matching and ordered SSE framing together.
async function rpcResponse(
  response: Response,
  id: number,
  signal: AbortSignal
): Promise<RecordValue> {
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const value = rpcValue(
      parseJson(
        new TextDecoder().decode(
          await readBytes(response, signal, MAX_RESPONSE_BYTES)
        )
      ),
      id
    );
    if (!value) {
      throw new McpError("protocol");
    }
    return value;
  }
  if (!(type.includes("text/event-stream") && response.body)) {
    throw new McpError("protocol");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "",
    bytes = 0;
  const eventValue = (event: string): RecordValue | undefined => {
    const data = event
      .split(SSE_LINE_PATTERN)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(SSE_LEADING_SPACE_PATTERN, ""))
      .join("\n");
    if (!data || data === "[DONE]") {
      return;
    }
    return rpcValue(parseJson(data), id);
  };
  try {
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: SSE frames can span sequential read boundaries.
      const chunk = await readChunk(reader, signal);
      if (chunk.done) {
        buffer += decoder.decode();
        const value = buffer.trim() ? eventValue(buffer) : undefined;
        if (value) {
          return value;
        }
        throw new McpError("protocol");
      }
      bytes += chunk.value.length;
      if (bytes > MAX_RESPONSE_BYTES) {
        throw new McpError("protocol");
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary = SSE_BOUNDARY_PATTERN.exec(buffer);
      while (boundary) {
        const event = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        boundary = SSE_BOUNDARY_PATTERN.exec(buffer);
        const value = eventValue(event);
        if (value) {
          return value;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
export class McpClient {
  private readonly transport: typeof fetch;
  private session?: string;
  private protocol = "2025-03-26";
  private nextId = 0;
  private initialized = false;
  private initializing?: Promise<void>;
  private readonly config: Config;
  private readonly options: Options;
  constructor(config: Config, options: Options = {}) {
    this.options = options;
    let url: URL;
    try {
      url = new URL(config.endpoint);
    } catch {
      // biome-ignore lint/style/useErrorCause: URL errors can contain private endpoint data.
      throw new McpError("config", true);
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (config.mock && !options.fetch)
    ) {
      throw new McpError("config", true);
    }
    if (!Array.isArray(config.allowedImageHosts)) {
      throw new McpError("config", true);
    }
    const allowedImageHosts = config.allowedImageHosts.map((host) =>
      typeof host === "string"
        ? normalizeImageHost(host, config.mock === true)
        : undefined
    );
    if (allowedImageHosts.some((host) => !host)) {
      throw new McpError("config", true);
    }
    this.config = {
      ...config,
      allowedImageHosts: allowedImageHosts as string[],
    };
    // Workerd fetch is a global function and requires the global receiver.
    this.transport = options.fetch ?? globalThis.fetch.bind(globalThis);
  }
  private async request(
    method: string,
    params?: RecordValue,
    notification = false,
    onDispatch?: () => void
  ): Promise<unknown> {
    await this.options.beforeRequest?.({
      method,
      tool: typeof params?.name === "string" ? params.name : undefined,
    });
    this.nextId += 1;
    const id = this.nextId;
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const headers = new Headers({
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
    });
    if (this.config.token) {
      headers.set("Authorization", `Bearer ${this.config.token}`);
    }
    if (this.session) {
      headers.set("Mcp-Session-Id", this.session);
    }
    if (method !== "initialize") {
      headers.set("MCP-Protocol-Version", this.protocol);
    }
    try {
      onDispatch?.();
      const response = await this.transport(this.config.endpoint, {
        body: JSON.stringify({
          jsonrpc: "2.0",
          ...(notification ? {} : { id }),
          method,
          ...(params ? { params } : {}),
        }),
        headers,
        method: "POST",
        redirect: "manual",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        failStatus(response.status, response.headers.get("Retry-After"));
      }
      const session = response.headers.get("Mcp-Session-Id");
      if (session) {
        this.session = session;
      }
      if (notification) {
        await response.body?.cancel();
        return;
      }
      const value = await rpcResponse(response, id, signal);
      if ("error" in value) {
        throw new McpError("protocol");
      }
      if (!("result" in value)) {
        throw new McpError("protocol");
      }
      return value.result;
    } catch (error: unknown) {
      if (error instanceof McpError) {
        throw error;
      }
      if (
        signal.aborted ||
        (error instanceof DOMException &&
          ["TimeoutError", "AbortError"].includes(error.name))
      ) {
        // biome-ignore lint/style/useErrorCause: Network exceptions can contain private connection details.
        throw new McpError("timeout");
      }
      // biome-ignore lint/style/useErrorCause: Expose only the normalized MCP transport error.
      throw new McpError("upstream");
    }
  }
  private initialize(): Promise<void> {
    // biome-ignore lint/suspicious/noUnnecessaryConditions: The async initializer flips this after the MCP handshake.
    if (this.initialized) {
      return Promise.resolve();
    }
    if (!this.initializing) {
      this.initializing = this.initializeSession().finally(() => {
        this.initializing = undefined;
      });
    }
    return this.initializing;
  }
  private async initializeSession(): Promise<void> {
    const result = await this.request("initialize", {
      capabilities: {},
      clientInfo: { name: "image-service", version: "0.1.0" },
      protocolVersion: this.protocol,
    });
    if (
      !object(result) ||
      typeof result.protocolVersion !== "string" ||
      !["2024-11-05", "2025-03-26", "2025-06-18"].includes(
        result.protocolVersion
      )
    ) {
      throw new McpError("protocol");
    }
    this.protocol = result.protocolVersion;
    await this.request("notifications/initialized", undefined, true);
    this.initialized = true;
  }
  private async call(
    name: string,
    args: RecordValue = {},
    onDispatch?: () => void
  ): Promise<unknown> {
    await this.initialize();
    const result = await this.request(
      "tools/call",
      { arguments: args, name },
      false,
      onDispatch
    );
    if (!object(result)) {
      throw new McpError("protocol");
    }
    if (result.isError) {
      const { data: error, structured } = extractPayload(result);
      if (structured && name !== "list_models" && moderationCode(error)) {
        throw new McpError("moderation", true);
      }
      if (typeof error.http_status === "number") {
        failStatus(error.http_status);
      }
      throw new McpError("upstream");
    }
    return result;
  }
  async listModels(): Promise<Model[]> {
    const data = payload(await this.call("list_models"));
    if (!Array.isArray(data.models)) {
      throw new McpError("protocol");
    }
    return data.models.filter(object).flatMap(parseModel);
  }
  async uploadImage(bytes: Uint8Array, mimeType: string) {
    const data = payload(
      await this.call("upload_image", {
        data_url: `data:${mimeType};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("base64")}`,
      })
    );
    const ref = Object.values(data).find(
      (v): v is string => typeof v === "string" && referencePattern.test(v)
    );
    if (!ref) {
      throw new McpError("protocol");
    }
    return ref;
  }
  async submit(
    input: GenerationInput,
    authorizeDispatch?: () => void
  ): Promise<string> {
    let sent = false;
    try {
      const data = payload(
        await this.call(
          "generate_image",
          { ...input, mode: input.mode ?? "t2i", wait_seconds: 0 },
          () => {
            authorizeDispatch?.();
            sent = true;
          }
        )
      );
      if (typeof data.task_id !== "string" || !data.task_id) {
        throw new McpError("protocol");
      }
      return data.task_id;
    } catch (error) {
      const safe =
        error instanceof McpError
          ? error
          : new McpError(sent ? "upstream" : "not_submitted");
      safe.submissionMayHaveBeenSent = sent;
      throw safe;
    }
  }
  async status(id: string): Promise<TaskStatus> {
    const { data, structured } = extractPayload(
      await this.call("get_task", { task_id: id })
    );
    const state = data.status;
    if (
      typeof data.task_id !== "string" ||
      data.task_id !== id ||
      (state !== "queued" &&
        state !== "running" &&
        state !== "done" &&
        state !== "error" &&
        state !== "cancelled")
    ) {
      throw new McpError("protocol");
    }
    if (
      structured &&
      (state === "error" || state === "cancelled") &&
      moderationCode(data)
    ) {
      throw new McpError("moderation", true);
    }
    return { id, status: state };
  }
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Validate inline or allowlisted remote output before returning bytes.
  async result(id: string): Promise<ImageResult> {
    const blocks = content(await this.call("get_result", { task_id: id }));
    for (const block of blocks) {
      if (block.type !== "image") {
        continue;
      }
      if (
        typeof block.data !== "string" ||
        block.data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4
      ) {
        throw new McpError("image", false, "oversized");
      }
      let raw: string;
      try {
        raw = atob(block.data);
      } catch {
        // biome-ignore lint/style/useErrorCause: Images can include private upstream payloads.
        throw new McpError("image", false, "invalid_base64");
      }
      return imageResult(
        Uint8Array.from(raw, (char) => char.charCodeAt(0)),
        typeof block.mimeType === "string" ? block.mimeType : undefined
      );
    }
    const text = blocks
      .filter(
        (block) => block.type === "text" && typeof block.text === "string"
      )
      .map((block) => block.text)
      .join("\n");
    const candidates = text.match(/https:\/\/[^\s)'"，。；<>]+/g) ?? [];
    for (const candidate of candidates) {
      let url: URL;
      try {
        url = new URL(candidate);
      } catch {
        continue;
      }
      if (
        url.username ||
        url.password ||
        (url.port && url.port !== "443") ||
        !this.config.allowedImageHosts.includes(
          url.hostname.toLowerCase().replace(TRAILING_DOT_PATTERN, "")
        )
      ) {
        continue;
      }
      const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      try {
        // biome-ignore lint/performance/noAwaitInLoops: Fetch result URLs serially to avoid unnecessary image requests.
        const response = await this.transport(url, {
          headers: { "User-Agent": USER_AGENT },
          redirect: "manual",
          signal,
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new McpError("image", false, "bad_status");
        }
        const type = response.headers
          .get("content-type")
          ?.toLowerCase()
          .split(";")[0]
          .trim();
        return imageResult(
          await readBytes(response, signal, MAX_IMAGE_BYTES),
          type
        );
      } catch (error: unknown) {
        if (error instanceof McpError) {
          throw error;
        }
        // biome-ignore lint/style/useErrorCause: Signed image URL details must stay private.
        throw new McpError(
          signal.aborted ? "timeout" : "image",
          false,
          signal.aborted ? undefined : "download_failed"
        );
      }
    }
    throw new McpError("image", false, "no_allowed_image_url");
  }
}
