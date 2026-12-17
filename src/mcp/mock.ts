/** In-memory mock only. The reserved .invalid hosts cannot address a real upstream. */
import type { Model, TaskStatus } from "./mcp.ts";

const MOCK_HOST_PATTERN = /^mock-(key-[1-5])\.invalid$/;

export const MOCK_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAYAAAAEgCAMAAACKBVRjAAAAJFBMVEXo3dHv4tH15s7336mWn51zi49IbG8rTU5pjI6BnZi+poQ+ZW0DZ3a1AAAFfElEQVR42u2bC3bbNhQFrx2ScpP977c+7mkby5HMz/sCMwuggBmTBIFEAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAPfy4ByWZ9mmQb58GBfSTIF0/CfL9UyBZPwny/VMg2z8Fsv1TINs/BbL9UyDbPwWy/VMg2z8FCDC5fwpk+6fAWAFeJuTHVQzHQgAC9PNvWYAABCAA/hMLEIAABMB/YgECEIAABCAAAQhAAAIQgAAEIAABCEAAAhCAAAQgAAEIQAAKcCJGAAIQoFqBl3YBlq8QICrA8hgCKNF+WoR5/nX0sg8CpOpPaFDHv1+A5SgESNUfnKCMf58Ay1laFHipHmC5AgFS9QcmKOLfOsBiQekC1sPQqyWLDa8hnPJvPgrV0x+WoIJ/wwCLLSULvNYNsJhTsIDDCBZV9R+TINn/+yRVVn9Mgmz/FgEWR+rcBD76DQKYO19/o85N4OX/cgAn859JT+Cm/2qAAPkxEcIXPyYB4uxHRIiz/0mcsvWvx4ht4PMzi0WAFPsxbwRn7hSom/7mCb5IUD/9nRssBgEq6G+a4E8i1FR/xwTL5QBLJf3dGjyQoc76GyV4qEOh8s31d0mwXAoQst8TniBw7/WZEUXuda5u2D5I4/S/B3jwqw57+6sr5vdxiP7fA3izeuNxF/uflmgU/R/nNz63sOt2pQby/88RWpWz0Z0X1kj6fRss9vZjAqzRuM7Getmu8fx7J3ha4fClNKD+iARfQpy9hMb0H5bgMhpUf5sGGth/iwQaWX+HBhrdf/UGGl9/7Qaaw3/dBppFf9UImsr/lQhOV9Zs+o+58i+sKfU/0xV8n2l2/9n3mdCfG0ED6N8+0yuCevvfHtAngvrq357T5HGkpvq3PXR4J6ij/m0/5Ruonf7tIMVXRxpcf+UEHxG0Dm6/eIJVp7en2tivnUDnNvLWXvoLF9CJ/aN+9gsn0MGti7Wp/bIJtP+zueDX7gAFVHiBsDlAgEz7FRNoJvcVC2gm9RUTaGzV9RNoAtulC2g69cUSaEr5hRJoUvllCmha+0USaGb9FRJoavsFEmib2356Apn9/tYZy9kfD7DNrv90g+sX3WTxF7ANgueMH11C12/CbSTCZ6urz8FtQCInqkuPQbtx3P5jmwtdeBOZu5+xgs6+iPzkTxThfZY6tRjwtz9Dgo856vhiIMj+4A3+naBSlgK3Awyt/1mAuwwePz5pgk+Tk71MU/njJbibmtz+km3Uj5bgy8QU9Ry5zoj6zwa45TCe/lMBbomMpv9EgFs2Q+k/HOBWgnH0HwxwK8SeYZa3fyzArSDld/W+nYE66895au2+/K6BaQr9Zg3sR6VZ9F9v4DMkTaT/SgK3AWkq/ScbeI5Gs+k/nsB3LJrO/rEE7iPRX5AKAd75+QwCZJmP6SC0H4UAvAOAAAQAAowR4G1mDqx9vIYgtB+FAGnqPTLM/QgqAAEIQAAgAAFYCiWtQ+f6EjZchrIVkdmAvSA244AABAACEIBlKAGaL0M5Dss9FGMviL0gAgABCAAEaHIaYLweYhnKMrR6CedHELsx7AURAAhAACBA9Y1pAuSU4A7ILcAjaPB3wNvbr1PwAW30JfzrOlhMDkCKMgHoUCNAsw55u6HvkjwDtOkQ7/9/OwEB6mbIOI659xIWgLfDn40EB5g0wxMXKQE+mOND91sNeQFGz7BTQHaAISscmXuJANkZ7HZDj8+6UID4DKbHMSfnWy6AewX7/59xaao1A3R5NRhMsnKAyhnMplc/QLUMxhPrEqDCN7TLjJoFyOngOZWeAWw6fLvaiZhD6wCnUvws4X20ADtbFJE+doBmEIAABAACEAAIQAAgAAGAAAQAAszD30ixhKCUhD0CAAAAAElFTkSuQmCC";
export const MOCK_MODELS: Model[] = [
  {
    id: "mock-general",
    label: "通用生图",
    sizes: ["1024x1024", "1216x832", "832x1216"],
  },
  { id: "mock-realistic", label: "写实", sizes: ["1024x1024", "1216x832"] },
  {
    id: "mock-semi-real",
    label: "半写实动漫",
    sizes: ["1024x1024", "832x1216"],
  },
  { id: "mock-anime", label: "动漫", sizes: ["1024x1024", "832x1216"] },
  {
    id: "mock-illustration",
    label: "动漫插画",
    sizes: ["1024x1024", "1216x832"],
  },
  {
    id: "qwen21",
    label: "Qwen",
    max_refs: 4,
    modes: ["t2i", "edit"],
    sizes: ["832x832", "1024x1024"],
    variants: ["turbo"],
  },
  { id: "h3img", label: "H3", max_refs: 16, modes: ["edit"], sizes: [] },
  { free: false, id: "mock-paid", label: "Paid", sizes: ["1024x1024"] },
  { id: "mock-video", kind: "video", label: "Video", sizes: ["1024x1024"] },
];
type Failure =
  | "auth"
  | "rate"
  | "timeout"
  | "unavailable"
  | "session"
  | "wrong-id";
export interface MockTask {
  id: string;
  keyId: string;
  polls: number;
  prompt: string;
  status: TaskStatus["status"];
}
export interface MockRequest {
  at: number;
  keyId: string;
  method: string;
  tool?: string;
}
interface MockKey {
  enabled: boolean;
  failures: Failure[];
  models: Model[];
  sessions: Set<string>;
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export interface MockSnapshot {
  keys: [
    string,
    {
      enabled: boolean;
      models: Model[];
      sessions: string[];
      failures: Failure[];
    },
  ][];
  requests: MockRequest[];
  serial: number;
  tasks: [string, MockTask][];
}
export function createMockTransport(
  options: { sse?: boolean; keyCount?: number; state?: MockSnapshot } = {}
) {
  const keys = new Map<string, MockKey>();
  for (let i = 1; i <= (options.keyCount ?? 2); i += 1) {
    keys.set(`key-${i}`, {
      enabled: true,
      failures: [],
      models: structuredClone(
        MOCK_MODELS.filter(
          (model) =>
            !(
              (i === 1 && model.id === "mock-anime") ||
              (i !== 1 && model.id === "mock-realistic")
            )
        )
      ),
      sessions: new Set(),
    });
  }
  const snapshot = options.state;
  const requests: MockRequest[] = snapshot ? snapshot.requests : [];
  const tasks = new Map<string, MockTask>();
  let serial = snapshot ? snapshot.serial : 0;
  if (snapshot) {
    keys.clear();
    for (const [id, key] of snapshot.keys) {
      keys.set(id, { ...key, sessions: new Set(key.sessions) });
    }
    for (const [id, task] of snapshot.tasks) {
      tasks.set(id, task);
    }
  }
  const output = (
    id: unknown,
    result: unknown,
    session?: string,
    wrongId = false
  ): Response => {
    const data = { id: wrongId ? "unrelated" : id, jsonrpc: "2.0", result };
    const headers = new Headers({
      "Content-Type": options.sse ? "text/event-stream" : "application/json",
    });
    if (session) {
      headers.set("Mcp-Session-Id", session);
    }
    if (!options.sse) {
      return new Response(JSON.stringify(data), { headers });
    }
    // Include an unrelated response and a notification to prove strict response matching.
    const body = `: keepalive\r\n\r\ndata: ${JSON.stringify({ id: -999, jsonrpc: "2.0", result: {} })}\r\n\r\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} })}\r\n\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
    const bytes = new TextEncoder().encode(body);
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 11) {
            controller.enqueue(bytes.slice(i, i + 11));
          }
          controller.close();
        },
      }),
      { headers }
    );
  };
  const textResult = (data: unknown) => ({
    content: [{ text: JSON.stringify(data), type: "text" }],
  });
  const errorResult = (status: number) => ({
    isError: true,
    ...textResult({ error: "synthetic failure", http_status: status }),
  });
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: The mock dispatches every JSON-RPC message in one protocol fixture.
  const mockFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const match = MOCK_HOST_PATTERN.exec(url.hostname);
    if (!match) {
      return new Response("mock host not registered", { status: 404 });
    }
    const [, keyId] = match;
    const key = keys.get(keyId);
    if (!key) {
      return new Response(null, { status: 404 });
    }
    if (url.pathname.startsWith("/image/")) {
      if (url.pathname.includes("expired")) {
        return new Response(null, { status: 403 });
      }
      return new Response(
        Uint8Array.from(atob(MOCK_PNG_BASE64), (c) => c.charCodeAt(0)),
        { headers: { "Content-Type": "image/png" } }
      );
    }
    if (
      request.headers.get("Authorization") !==
        `Bearer mock-token-${keyId.slice(4)}` ||
      !key.enabled
    ) {
      return new Response(null, { status: 401 });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return new Response(null, { status: 400 });
    }
    if (!object(body) || typeof body.method !== "string") {
      return new Response(null, { status: 400 });
    }
    const params = object(body.params) ? body.params : {};
    const tool = typeof params.name === "string" ? params.name : undefined;
    requests.push({
      at: Date.now(),
      keyId,
      method: body.method,
      ...(tool ? { tool } : {}),
    });
    const failure = key.failures.shift();
    if (failure === "auth") {
      return new Response(null, { status: 401 });
    }
    if (failure === "rate") {
      return new Response(null, {
        headers: { "Retry-After": "1" },
        status: 429,
      });
    }
    if (failure === "unavailable") {
      return new Response(null, { status: 503 });
    }
    if (failure === "session") {
      return new Response(null, { status: 404 });
    }
    if (failure === "timeout") {
      throw new DOMException("synthetic timeout", "TimeoutError");
    }
    if (body.method === "initialize") {
      serial += 1;
      const session = `mock-session-${keyId}-${serial}`;
      key.sessions.add(session);
      return output(
        body.id,
        {
          capabilities: { tools: {} },
          protocolVersion: "2025-03-26",
          serverInfo: { name: "mock", version: "1" },
        },
        session,
        failure === "wrong-id"
      );
    }
    if (
      !key.sessions.has(request.headers.get("Mcp-Session-Id") ?? "") ||
      request.headers.get("MCP-Protocol-Version") !== "2025-03-26"
    ) {
      return new Response(null, { status: 404 });
    }
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (body.method !== "tools/call") {
      return output(body.id, errorResult(400));
    }
    const args = object(params.arguments) ? params.arguments : {};
    let result: unknown;
    if (tool === "list_models") {
      result = textResult({
        models: key.models.map((model) => ({
          free: true,
          modes: ["t2i"],
          ...model,
        })),
      });
    } else if (tool === "upload_image") {
      result =
        typeof args.data_url === "string" &&
        args.data_url.startsWith("data:image/")
          ? textResult({
              image_id: `up_${keyId}_${crypto.randomUUID()}`,
              url: "private-link",
            })
          : errorResult(400);
    } else if (tool === "generate_image") {
      const model = key.models.find((candidate) => candidate.id === args.model);
      if (
        typeof args.prompt !== "string" ||
        !args.prompt.trim() ||
        !model ||
        (args.variant !== undefined &&
          !model.variants?.includes(String(args.variant))) ||
        (args.seed !== undefined && !Number.isSafeInteger(args.seed)) ||
        (args.mode === "edit"
          ? !(
              model.modes?.includes("edit") &&
              Array.isArray(args.images) &&
              args.images.length
            ) ||
            args.images.length > (model.max_refs ?? 0) ||
            args.images.some((x) => !String(x).startsWith(`up_${keyId}_`))
          : !model.sizes.includes(String(args.size)))
      ) {
        result = errorResult(400);
      } else if (args.prompt.includes("[auth]")) {
        result = errorResult(401);
      } else if (args.prompt.includes("[rate]")) {
        result = errorResult(429);
      } else {
        serial += 1;
        const id = `mock-task-${serial}`;
        tasks.set(id, {
          id,
          keyId,
          polls: 0,
          prompt: args.prompt,
          status: "queued",
        });
        // Deliberately accepted before losing the response: never safe to resubmit automatically.
        if (args.prompt.includes("[timeout]")) {
          throw new DOMException("synthetic accepted timeout", "TimeoutError");
        }
        result = textResult({ status: "queued", task_id: id });
      }
    } else if (
      tool === "get_task" ||
      tool === "get_result" ||
      tool === "cancel_task"
    ) {
      const task = tasks.get(String(args.task_id));
      if (!task || task.keyId !== keyId) {
        result = errorResult(404);
      } else if (tool === "cancel_task") {
        task.status = "cancelled";
        result = textResult({ status: task.status, task_id: task.id });
      } else if (tool === "get_task") {
        if (task.status !== "cancelled") {
          task.polls += 1;
          const failed =
            task.prompt.includes("[fail]") ||
            task.prompt.includes("[moderation]");
          const finished = failed ? "error" : "done";
          task.status = task.polls < 2 ? "running" : finished;
        }
        result = textResult({
          status: task.status,
          task_id: task.id,
          ...(task.status === "error" && task.prompt.includes("[moderation]")
            ? {
                error_code: "content_filter",
                error_message: "synthetic failure",
              }
            : {}),
        });
      } else if (task.status !== "done") {
        result = errorResult(409);
      } else if (
        task.prompt.includes("[url]") ||
        task.prompt.includes("[expired]")
      ) {
        result = {
          content: [
            {
              text: `Image: https://${url.hostname}/image/${task.prompt.includes("[expired]") ? "expired" : task.id}.png`,
              type: "text",
            },
          ],
        };
      } else {
        result = {
          content: [
            { data: MOCK_PNG_BASE64, mimeType: "image/png", type: "image" },
          ],
        };
      }
    } else {
      result = errorResult(400);
    }
    return output(body.id, result, undefined, failure === "wrong-id");
  };
  return {
    failNext(keyId: string, kind: Failure) {
      const key = keys.get(keyId);
      if (!key) {
        throw new Error("Unknown mock key");
      }
      key.failures.push(kind);
    },
    fetch: mockFetch,
    requests,
    setKeyEnabled(keyId: string, enabled: boolean) {
      const key = keys.get(keyId);
      if (!key) {
        throw new Error("Unknown mock key");
      }
      key.enabled = enabled;
    },
    setModels(keyId: string, models: Model[]) {
      const key = keys.get(keyId);
      if (!key) {
        throw new Error("Unknown mock key");
      }
      key.models = structuredClone(models);
    },
    snapshot(): MockSnapshot {
      return {
        keys: [...keys].map(([id, key]) => [
          id,
          { ...key, sessions: [...key.sessions] },
        ]),
        requests: requests.slice(-300),
        serial,
        tasks: [...tasks].slice(-300),
      };
    },
    tasks,
  };
}
