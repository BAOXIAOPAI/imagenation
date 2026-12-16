import { beforeEach, describe, expect, it, vi } from "vitest";

const { nativeLimit, quotaFetch, getByName } = vi.hoisted(() => ({
  getByName: vi.fn(),
  nativeLimit: vi.fn(),
  quotaFetch: vi.fn<typeof fetch>(),
}));

vi.mock("cloudflare:workers", () => ({
  env: {
    AUTH_LIMITER: { limit: nativeLimit },
    SCHEDULER: { getByName },
  },
}));

import { RateLimitError } from "@/lib/errors";
import { consumeRateLimit } from "@/lib/rate-limit";

const SHA256_PATTERN = /^[a-f0-9]{64}$/;

describe("durable application request quota", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nativeLimit.mockResolvedValue({ success: true });
    getByName.mockReturnValue({ fetch: quotaFetch });
    quotaFetch.mockResolvedValue(new Response(null, { status: 204 }));
  });

  it("uses a separate object and sends a digest rather than the client key", async () => {
    await consumeRateLimit("AUTH_LIMITER", "auth:203.0.113.8");
    expect(getByName).toHaveBeenCalledWith("imagenation-request-gate-v1");
    const body = quotaFetch.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") {
      throw new Error("Expected serialized quota request");
    }
    expect(body).not.toContain("203.0.113.8");
    const parsed = JSON.parse(body) as { keyHash: string; limiter: string };
    expect(parsed.keyHash).toMatch(SHA256_PATTERN);
    expect(parsed.limiter).toBe("AUTH_LIMITER");
  });

  it("honors an early rejection without calling the durable object", async () => {
    nativeLimit.mockResolvedValue({ success: false });
    await expect(consumeRateLimit("AUTH_LIMITER", "client")).rejects.toThrow(
      RateLimitError
    );
    expect(quotaFetch).not.toHaveBeenCalled();
  });

  it("rejects when the durable quota is exhausted", async () => {
    quotaFetch.mockResolvedValue(new Response(null, { status: 429 }));
    await expect(consumeRateLimit("AUTH_LIMITER", "client")).rejects.toThrow(
      RateLimitError
    );
  });

  it.each([200, 400, 500, 503])(
    "fails closed on unexpected quota HTTP %i",
    async (status) => {
      quotaFetch.mockResolvedValue(new Response(null, { status }));
      await expect(consumeRateLimit("AUTH_LIMITER", "client")).rejects.toThrow(
        "Request quota unavailable"
      );
    }
  );
});
