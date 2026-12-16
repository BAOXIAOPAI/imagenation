import { describe, expect, it } from "vitest";
import {
  type BrowserByokConfig,
  BrowserByokError,
  runBrowserByok,
  testBrowserByok,
  validateBrowserByokConfig,
} from "./browser-byok";
import { runStudioRequest } from "./provider-registry";

const apiKey = "synthetic-browser-only-key";
const config: BrowserByokConfig = {
  apiKey,
  baseUrl: "https://provider.example/v1",
  maxOutputTokens: 512,
  model: "synthetic-model",
  timeoutMs: 500,
};
const request = {
  count: 1,
  input: "A red fox in a snowy forest",
  mode: "generate" as const,
  modelId: "qwen21",
};

function providerResponse(init?: RequestInit) {
  const body = JSON.parse(String(init?.body)) as {
    messages: { content: string }[];
  };
  const task = JSON.parse(body.messages[1].content) as {
    axes: string[];
    editable: string[];
    source: string;
  };
  const candidates = task.axes.map((axis, index) => ({
    axis,
    slots: Object.fromEntries(
      task.editable.map((slot) => [
        slot,
        slot === "subject" ? `${task.source} variation ${index + 1}` : null,
      ])
    ),
  }));
  return Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: { content: JSON.stringify({ candidates }) },
      },
    ],
    usage: { completion_tokens: 12, prompt_tokens: 40 },
  });
}

function responsesProviderResponse(init?: RequestInit) {
  const body = JSON.parse(String(init?.body)) as {
    input: { content: string }[];
  };
  const task = JSON.parse(body.input[0].content) as {
    axes: string[];
    editable: string[];
    source: string;
  };
  const candidates = task.axes.map((axis, index) => ({
    axis,
    slots: Object.fromEntries(
      task.editable.map((slot) => [
        slot,
        slot === "subject"
          ? `${task.source} Responses variation ${index + 1}`
          : null,
      ])
    ),
  }));
  return Response.json({
    output: [
      {
        content: [
          { text: JSON.stringify({ candidates }), type: "output_text" },
        ],
        type: "message",
      },
    ],
    status: "completed",
    usage: { input_tokens: 42, output_tokens: 14 },
  });
}

describe("prompt studio browser provider", () => {
  it("caps connection test output at 512 tokens", async () => {
    let seenBody: { max_completion_tokens?: number } | undefined;
    await testBrowserByok(
      { ...config, maxOutputTokens: 16_384 },
      undefined,
      (_url, init) => {
        seenBody = JSON.parse(String(init?.body)) as {
          max_completion_tokens?: number;
        };
        return Promise.resolve(providerResponse(init));
      }
    );
    expect(seenBody?.max_completion_tokens).toBe(512);
  });

  it("validates the URL and sends the key only in a direct request header", async () => {
    expect(() =>
      validateBrowserByokConfig({
        ...config,
        baseUrl: "http://provider.example/v1",
      })
    ).toThrow(BrowserByokError);
    expect(() =>
      validateBrowserByokConfig({
        ...config,
        baseUrl: `https://provider.example/${encodeURIComponent(apiKey)}`,
      })
    ).toThrow(BrowserByokError);
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const result = await runBrowserByok(
      request,
      config,
      undefined,
      (url, init) =>
        Promise.resolve().then(() => {
          seenUrl = String(url);
          seenInit = init;
          return providerResponse(init);
        })
    );
    expect(seenUrl).toBe("https://provider.example/v1/chat/completions");
    expect(seenInit?.credentials).toBe("omit");
    expect(seenInit?.redirect).toBe("error");
    expect(seenInit?.referrerPolicy).toBe("no-referrer");
    expect(String(seenInit?.body)).not.toContain(apiKey);
    expect(result.candidates).toHaveLength(1);
  });

  it("identifies CORS failure and sanitizes common provider HTTP errors", async () => {
    await expect(
      runBrowserByok(request, config, undefined, () =>
        Promise.reject(new TypeError("Failed to fetch"))
      )
    ).rejects.toMatchObject({
      code: "cors",
      message: expect.stringContaining("CORS"),
    });
    const statusCodes = [
      [401, "credentials"],
      [403, "credentials"],
      [429, "rate_limit"],
      [500, "server"],
    ] as const;
    await Promise.all(
      statusCodes.map(async ([status, code]) => {
        await expect(
          runBrowserByok(request, config, undefined, () =>
            Promise.resolve(new Response(`private ${apiKey}`, { status }))
          )
        ).rejects.toMatchObject({
          code,
          message: expect.not.stringContaining(apiKey),
        });
      })
    );
  });

  it("supports the Responses protocol without exposing the key", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const result = await runBrowserByok(
      request,
      { ...config, protocol: "responses" },
      undefined,
      (url, init) =>
        Promise.resolve().then(() => {
          seenUrl = String(url);
          seenInit = init;
          return responsesProviderResponse(init);
        })
    );
    const body = JSON.parse(String(seenInit?.body)) as {
      input: unknown[];
      instructions: string;
      model: string;
      store: boolean;
      text: { format: { type: string } };
    };
    expect(seenUrl).toBe("https://provider.example/v1/responses");
    expect(body.model).toBe(config.model);
    expect(body.store).toBe(false);
    expect(body.text.format.type).toBe("json_schema");
    expect(body.input).toHaveLength(1);
    expect(body.instructions).toContain("Output JSON only");
    expect(String(seenInit?.body)).not.toContain(apiKey);
    expect(result.candidates).toHaveLength(1);
    expect(result.usage).toMatchObject({ inputTokens: 42, outputTokens: 14 });
  });

  it("aborts a slow provider request at the configured timeout", async () => {
    const timeoutConfig = { ...config, timeoutMs: 10 };
    await expect(
      runBrowserByok(request, timeoutConfig, undefined, async (_url, init) => {
        const signal = init?.signal;
        await new Promise<void>((resolve) => {
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new DOMException("The operation was aborted", "AbortError");
      })
    ).rejects.toMatchObject({
      code: "timeout",
      message: expect.not.stringContaining(apiKey),
    });
  });

  it("rejects malformed responses and blocks unsafe inputs before making a request", async () => {
    await expect(
      runBrowserByok(request, config, undefined, () =>
        Promise.resolve(new Response("not-json"))
      )
    ).rejects.toMatchObject({ code: "invalid_response" });
    await expect(
      runBrowserByok(request, config, undefined, () =>
        Promise.resolve(
          Response.json({
            choices: [
              {
                finish_reason: "stop",
                message: { content: JSON.stringify({ candidates: [] }) },
              },
            ],
          })
        )
      )
    ).rejects.toMatchObject({ code: "invalid_response" });
    let calls = 0;
    await expect(
      runBrowserByok(
        { ...request, input: "sexually explicit portrait" },
        config,
        undefined,
        () =>
          Promise.resolve().then(() => {
            calls += 1;
            return providerResponse();
          })
      )
    ).rejects.toMatchObject({ code: "rejected" });
    expect(calls).toBe(0);
  });

  it("keeps Mock output explicitly labeled and handles local tag organization", async () => {
    const mock = await runStudioRequest("mock", request, null);
    expect(mock.source).toBe("mock");
    expect(mock.result.candidates[0]?.positive).toBeTruthy();
    const organized = await runStudioRequest(
      "byok",
      { ...request, input: "fox, forest, fox", mode: "organize" },
      null
    );
    expect(organized.source).toBe("local");
    expect(organized.result.candidates[0]?.positive).toContain("fox");
  });

  it("requires a saved BYOK config after the user clears it", async () => {
    await expect(runStudioRequest("byok", request, null)).rejects.toMatchObject(
      {
        code: "config",
        message: expect.not.stringContaining(apiKey),
      }
    );
  });
});
