import { describe, expect, it } from "vitest";

import { readBoundedJson } from "@/lib/bounded-json";

describe("bounded JSON reader", () => {
  it("rejects declared oversized bodies before reading them", async () => {
    const request = new Request("https://example.test/api", {
      body: "{}",
      headers: { "content-length": "1025" },
      method: "POST",
    });

    await expect(readBoundedJson(request, 1024)).resolves.toEqual({
      ok: false,
      reason: "too_large",
    });
  });

  it("caps actual streamed bytes when the declared length is absent", async () => {
    const request = new Request("https://example.test/api", {
      body: JSON.stringify({ content: "x".repeat(30) }),
      method: "POST",
    });

    await expect(readBoundedJson(request, 16)).resolves.toEqual({
      ok: false,
      reason: "too_large",
    });
  });

  it("parses bounded JSON and rejects malformed JSON", async () => {
    const validRequest = new Request("https://example.test/api", {
      body: JSON.stringify({ code: "IMG-123" }),
      method: "POST",
    });
    const invalidRequest = new Request("https://example.test/api", {
      body: "{",
      method: "POST",
    });

    await expect(readBoundedJson(validRequest, 1024)).resolves.toEqual({
      ok: true,
      value: { code: "IMG-123" },
    });
    await expect(readBoundedJson(invalidRequest, 1024)).resolves.toEqual({
      ok: false,
      reason: "invalid_json",
    });
  });
});
