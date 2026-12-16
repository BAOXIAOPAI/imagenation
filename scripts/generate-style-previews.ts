import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  PREVIEW_STYLES,
  STYLE_PREVIEW_PROMPT,
} from "../src/lib/generation-styles.ts";
import { McpClient, McpError } from "../src/mcp/mcp.ts";

const SIZE = "832x832";
const RECIPE_C_SQUARE_SIZE = "1024x1024";
const TASK_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_WEBP_BYTES = 80_000;
const CALL_INTERVAL_MS = 1000;
const SUBMIT_INTERVAL_MS = 61_000;
const TASK_TIMEOUT_MS = 15 * 60_000;
const outputDir = join(import.meta.dirname, "../src/assets/style-previews");

function readConfig() {
  const {
    MCP_ENDPOINT_1: endpoint,
    MCP_TOKEN_1: token,
    MCP_HOSTS_1: hosts = "[]",
  } = process.env;
  if (!(endpoint && token)) {
    throw new Error(
      "未配置真实 MCP 通道。请在本地 .dev.vars 或终端环境中设置 MCP_ENDPOINT_1 和 MCP_TOKEN_1。"
    );
  }
  const allowedImageHosts: unknown = JSON.parse(hosts);
  if (
    !(
      Array.isArray(allowedImageHosts) &&
      allowedImageHosts.every((host: unknown) => typeof host === "string")
    )
  ) {
    throw new Error("MCP_HOSTS_1 必须是结果图片 HTTPS 域名的 JSON 数组。");
  }
  return { allowedImageHosts, endpoint, token };
}

async function readWithRetry<T>(
  label: string,
  read: () => Promise<T>,
  attempt = 1
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (
      attempt === 3 ||
      !(error instanceof McpError) ||
      !["rate", "timeout", "upstream"].includes(error.code)
    ) {
      throw new Error(
        `${label}失败（${error instanceof Error ? error.message : "未知错误"}）`,
        { cause: error }
      );
    }
    console.warn(`${label}暂时失败（${error.code}），将重试读取。`);
    await sleep(error.retryAfterMs ?? 2000 * attempt);
    return readWithRetry(label, read, attempt + 1);
  }
}

async function awaitResult(client: McpClient, taskId: string) {
  const deadline = Date.now() + TASK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: Space successive polls of the same task.
    await sleep(3000);
    const task = await readWithRetry("读取任务状态", () =>
      client.status(taskId)
    );
    if (task.status === "done") {
      return readWithRetry("取回图片", () => client.result(taskId));
    }
    if (task.status === "error" || task.status === "cancelled") {
      throw new Error(`推理任务结束，状态为 ${task.status}。`);
    }
  }
  throw new Error("15 分钟内未取得生成结果。");
}

async function saveWebp(id: string, bytes: Uint8Array) {
  await mkdir(outputDir, { recursive: true });
  const tempDir = await mkdtemp(join(outputDir, ".render-"));
  try {
    const input = join(tempDir, "image");
    const output = join(tempDir, "preview.webp");
    await writeFile(input, bytes);
    const webpArgs = ["-quiet", "-resize", "512", "512", "-m", "6"];
    const encode = (args: string[]) =>
      execFileSync("cwebp", [...webpArgs, ...args, input, "-o", "-"], {
        stdio: ["ignore", "pipe", "inherit"],
      });
    const preferred = encode(["-q", "82"]);
    const compressed =
      preferred.length > MAX_WEBP_BYTES
        ? encode(["-size", String(MAX_WEBP_BYTES - 1000), "-pass", "6"])
        : preferred;
    const webp = compressed.length < preferred.length ? compressed : preferred;
    if (webp.length === 0) {
      throw new Error("WebP 编码结果为空。");
    }
    await writeFile(output, webp);
    await rename(output, join(outputDir, `${id}.webp`));
    return webp.length;
  } finally {
    await rm(tempDir, { force: true, recursive: true });
  }
}

async function downloadPreview(
  client: McpClient,
  styleId: string,
  taskId: string
) {
  const { bytes } = await awaitResult(client, taskId);
  const size = await saveWebp(styleId, bytes);
  console.log(`src/assets/style-previews/${styleId}.webp  ${size} 字节`);
}

async function main() {
  const args = process.argv.slice(2);
  const [command, resumeId, resumeTaskId, ...remaining] = args;
  const ids = PREVIEW_STYLES.map((style) => style.id).join("|");
  const usage = [
    `npm run generate:style-previews -- [${ids}]`,
    "npm run generate:style-previews -- --resume <风格 ID> <任务 ID> [其他待生成的风格 ID…]",
  ].join("\n");
  if (command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }

  const resuming = command === "--resume";
  const requested = resuming ? remaining : args;
  const resumeStyle =
    resuming && PREVIEW_STYLES.find(({ id }) => id === resumeId);
  if (
    (resuming &&
      !(resumeStyle && resumeTaskId && TASK_ID_PATTERN.test(resumeTaskId))) ||
    requested.some((id) => !PREVIEW_STYLES.some((style) => style.id === id)) ||
    (resumeStyle && requested.includes(resumeStyle.id))
  ) {
    throw new Error(usage);
  }

  const selected = PREVIEW_STYLES.filter(
    ({ id }) => !(resuming || requested.length) || requested.includes(id)
  );
  const config = readConfig();
  try {
    execFileSync("cwebp", ["-version"], { stdio: "ignore" });
  } catch (error) {
    throw new Error("未找到可用的 cwebp。macOS 可用 brew install webp 安装。", {
      cause: error,
    });
  }

  let nextCallAt = 0;
  let nextSubmitAt = 0;
  const client = new McpClient(config, {
    async beforeRequest({ tool }) {
      const minimum = tool === "generate_image" ? nextSubmitAt : 0;
      await sleep(Math.max(0, minimum - Date.now(), nextCallAt - Date.now()));
      nextCallAt = Date.now() + CALL_INTERVAL_MS;
    },
  });
  if (resumeStyle && resumeTaskId) {
    console.log(`继续取回 ${resumeStyle.label}（任务 ${resumeTaskId}）`);
    await downloadPreview(client, resumeStyle.id, resumeTaskId);
  }
  if (!selected.length) {
    return;
  }

  const models = await readWithRetry("读取 MCP 模型目录", () =>
    client.listModels()
  );
  const ready = selected.flatMap((style) => {
    const model = models.find((option) => option.id === style.id);
    const candidates =
      style.id === "recipe_c" ? [SIZE, RECIPE_C_SQUARE_SIZE] : [SIZE];
    const size = candidates.find((candidate) =>
      model?.sizes.includes(candidate)
    );
    if (size) {
      return [{ ...style, size }];
    }
    console.error(
      model
        ? `${style.id} 不支持预览尺寸 ${candidates.join("、")}（可用尺寸 ${model.sizes.join("、")}）`
        : `${style.id} 不在此通道的文生图目录中`
    );
    process.exitCode = 1;
    return [];
  });

  for (const style of ready) {
    console.log(`正在生成 ${style.label}（${style.id}，${style.size}）`);
    // Run one job at a time on the shared inference channel.
    // biome-ignore lint/performance/noAwaitInLoops: Preserve shared channel concurrency.
    const taskId = await client.submit(
      { model: style.id, prompt: STYLE_PREVIEW_PROMPT, size: style.size },
      () => {
        nextSubmitAt = Date.now() + SUBMIT_INTERVAL_MS;
      }
    );
    console.log(`任务 ID ${taskId}`);
    await downloadPreview(client, style.id, taskId);
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof McpError && error.submissionMayHaveBeenSent) {
    console.error("提交可能已到达推理端，重跑前请先检查上游任务列表。");
  }
  console.error(error instanceof Error ? error.message : "预览生成失败。");
  process.exitCode = 1;
}
