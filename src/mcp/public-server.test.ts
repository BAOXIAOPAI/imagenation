import { beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimitError } from "@/lib/errors";
import { handlePublicMcp } from "@/mcp/public-server";
import { publicModels } from "@/mcp/public-tools";

const { limit, models } = vi.hoisted(() => ({
  limit: vi.fn(),
  models: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ verifyZenshiAccount: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  consumeRateLimit: limit,
  publicReadKey: () => "mcp-ip:local",
}));
vi.mock("@/lib/scheduler", () => ({
  availableModels: models,
  scheduler: vi.fn(),
}));
vi.mock("@/lib/mcp-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mcp-access")>()),
  authenticateMcpKey: async () => ({
    keyId: "k",
    userId: "u",
    userPool: "local",
  }),
}));

const url = "https://example.test/mcp/u";
const env = { BETTER_AUTH_URL: "https://example.test" } as Cloudflare.Env;
function run(value: unknown, headers: Record<string, string> = {}) {
  return handlePublicMcp(
    new Request(url, {
      body: JSON.stringify(value),
      headers: { "Content-Type": "application/json", ...headers },
      method: "POST",
    }),
    env,
    {} as ExecutionContext,
    "u"
  );
}
const list = {
  id: "req-1",
  jsonrpc: "2.0",
  method: "tools/call",
  params: { name: "list_models" },
};
describe("public MCP boundary", () => {
  beforeEach(() => {
    limit.mockReset();
    models.mockReset();
  });
  it("never relays raw transport exceptions or channel fields", async () => {
    const secret = "https://private-channel.example.test?private-token";
    models.mockRejectedValue(new Error(secret));
    const res = await run(list);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: { code: -32_603, message: "service_unavailable" },
      id: "req-1",
      jsonrpc: "2.0",
    });
    expect(
      publicModels([
        { cost: 2, id: "example.test", sizes: ["1024x1024"] },
        { cost: 2, id: "model-1", sizes: [secret, "1024x1024"] },
      ])
    ).toEqual([
      {
        cost: 2,
        id: "model-1",
        max_refs: 0,
        modes: ["t2i"],
        sizes: ["1024x1024"],
        variants: [],
      },
    ]);
  });
  it("charges separate IP and account request gates and fails closed", async () => {
    limit
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new RateLimitError("private"));
    const res = await run(list);
    expect(limit.mock.calls).toEqual([
      ["MCP_LIMITER", "mcp-ip:local"],
      ["MCP_LIMITER", "mcp-user:u"],
    ]);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(models).not.toHaveBeenCalled();
  });
  it("marks results, errors and empty acknowledgments as private and uncached", async () => {
    const responses = await Promise.all([
      run({ id: 1, jsonrpc: "2.0", method: "ping" }),
      run({ jsonrpc: "2.0", method: "notifications/initialized" }),
      run(null),
    ]);
    expect(responses.map((response) => response.status)).toEqual([
      200, 202, 400,
    ]);
    for (const response of responses) {
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });
  it("rejects a JSON batch or unsupported response format without dispatch", async () => {
    expect((await run([list])).status).toBe(400);
    expect((await run(list, { Accept: "text/event-stream" })).status).toBe(406);
    expect(models).not.toHaveBeenCalled();
  });
});
