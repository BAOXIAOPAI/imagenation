import { describe, expect, it } from "vitest";
import { configuredTurnstileHostname } from "@/lib/auth-config";

describe("Turnstile origin configuration", () => {
  it("accepts a canonical HTTPS site origin and local development origin", () => {
    expect(configuredTurnstileHostname("https://imagenation.example/")).toBe(
      "imagenation.example"
    );
    expect(configuredTurnstileHostname("http://127.0.0.1:3000/")).toBe(
      "127.0.0.1"
    );
  });

  it.each([
    undefined,
    "https://",
    "http://example.com",
    "https://user:pass@example.com",
    "https://example.com/path",
    "https://example.com/?unexpected=1",
  ])("rejects an invalid or non-origin URL: %s", (value) => {
    expect(configuredTurnstileHostname(value)).toBeNull();
  });
});
