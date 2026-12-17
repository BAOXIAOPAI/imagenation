import { afterEach, expect, it, vi } from "vitest";
import { McpClient } from "./mcp";

const endpoint = "https://upstream.invalid/mcp";
const client = () =>
  new McpClient({ allowedImageHosts: [], endpoint, token: "test-only" });
afterEach(() => vi.unstubAllGlobals());

it("binds the runtime fetch function with its global receiver", async () => {
  vi.stubGlobal(
    "fetch",
    async function (
      this: typeof globalThis,
      _input: RequestInfo | URL,
      init?: RequestInit
    ) {
      const { method, id } = JSON.parse(String(init?.body)) as {
        method: string;
        id: number;
      };
      if (this !== globalThis) {
        await Promise.reject(new TypeError("Illegal invocation"));
      }
      if (method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      const result =
        method === "initialize"
          ? { protocolVersion: "2025-03-26" }
          : {
              structuredContent: {
                models: [
                  { id: "test-model", label: "Test model", sizes: ["832x832"] },
                ],
              },
            };
      return Response.json({ id, jsonrpc: "2.0", result });
    }
  );
  expect(await client().listModels()).toEqual([
    {
      free: true,
      id: "test-model",
      label: "test-model",
      max_refs: 0,
      modes: ["t2i"],
      sizes: ["832x832"],
      variants: [],
    },
  ]);
});

it("classifies a rate limit as a definite rejection and preserves Retry-After", async () => {
  const instance = new McpClient(
    { allowedImageHosts: [], endpoint },
    {
      fetch: () =>
        Promise.resolve(
          new Response(null, { headers: { "Retry-After": "4" }, status: 429 })
        ),
    }
  );
  await expect(instance.listModels()).rejects.toMatchObject({
    code: "rate",
    definiteRejection: true,
    retryAfterMs: 4000,
  });
});

it("never treats a lost generate response as proof it was not sent", async () => {
  const fetchTransport: typeof fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body)) as {
      method: string;
      id: number;
    };
    if (request.method === "initialize") {
      return Response.json({
        id: request.id,
        jsonrpc: "2.0",
        result: { protocolVersion: "2025-03-26" },
      });
    }
    if (request.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    await Promise.resolve();
    throw new DOMException("Synthetic timeout", "TimeoutError");
  };
  const instance = new McpClient(
    { allowedImageHosts: [], endpoint },
    { fetch: fetchTransport }
  );
  await expect(
    instance.submit({
      model: "test-model",
      prompt: "mountain",
      size: "832x832",
    })
  ).rejects.toMatchObject({
    code: "timeout",
    definiteRejection: false,
    submissionMayHaveBeenSent: true,
  });
});

function resultTransport(imageText: string, imageResponse?: Response) {
  const requests: string[] = [];
  const fetchTransport: typeof fetch = (input, init) => {
    const url = String(input);
    requests.push(url);
    if (url.startsWith("https://images.example.net/")) {
      return Promise.resolve(
        imageResponse ?? new Response(null, { status: 404 })
      );
    }
    const rpc = JSON.parse(String(init?.body)) as {
      id: number;
      method: string;
    };
    if (rpc.method === "notifications/initialized") {
      return Promise.resolve(new Response(null, { status: 202 }));
    }
    const result =
      rpc.method === "initialize"
        ? { protocolVersion: "2025-03-26" }
        : { content: [{ text: imageText, type: "text" }] };
    return Promise.resolve(
      Response.json({ id: rpc.id, jsonrpc: "2.0", result })
    );
  };
  return { fetchTransport, requests };
}

it("rejects unallowlisted and private-network image URLs without fetching them", async () => {
  const { fetchTransport, requests } = resultTransport(
    "Image: https://127.0.0.1/admin"
  );
  const instance = new McpClient(
    { allowedImageHosts: ["images.example.net"], endpoint },
    { fetch: fetchTransport }
  );
  await expect(instance.result("task-1")).rejects.toMatchObject({
    code: "image",
  });
  expect(requests).toEqual([endpoint, endpoint, endpoint]);
});

it("does not follow redirects when downloading allowlisted images", async () => {
  const { fetchTransport, requests } = resultTransport(
    "Image: https://images.example.net/image.png",
    Response.redirect("https://127.0.0.1/private")
  );
  const instance = new McpClient(
    { allowedImageHosts: ["images.example.net"], endpoint },
    { fetch: fetchTransport }
  );
  await expect(instance.result("task-1")).rejects.toMatchObject({
    code: "image",
  });
  expect(requests).toEqual([
    endpoint,
    endpoint,
    endpoint,
    "https://images.example.net/image.png",
  ]);
});

it("rejects oversized upstream images before reading their payload", async () => {
  const { fetchTransport, requests } = resultTransport(
    "Image: https://images.example.net/image.png",
    new Response(new Uint8Array(), {
      headers: {
        "Content-Length": String(20 * 1024 * 1024 + 1),
        "Content-Type": "image/png",
      },
    })
  );
  const instance = new McpClient(
    { allowedImageHosts: ["images.example.net"], endpoint },
    { fetch: fetchTransport }
  );
  await expect(instance.result("task-1")).rejects.toMatchObject({
    code: "image",
    detail: "oversized",
  });
  expect(requests).toHaveLength(4);
});

it("rejects IP literals and reserved hosts in image allowlists", () => {
  expect(
    () =>
      new McpClient({ allowedImageHosts: ["127.0.0.1"], endpoint }, { fetch })
  ).toThrowError("MCP config");
  expect(
    () =>
      new McpClient(
        { allowedImageHosts: ["service.localhost"], endpoint },
        { fetch }
      )
  ).toThrowError("MCP config");
});
