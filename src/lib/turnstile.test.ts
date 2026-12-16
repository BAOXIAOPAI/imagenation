import { captcha } from "better-auth/plugins";
import { afterEach, describe, expect, it, vi } from "vitest";

const context = {
  logger: { error: vi.fn() },
  options: { basePath: "/api/auth" },
} as unknown as Parameters<ReturnType<typeof captcha>["onRequest"]>[1];

function signupRequest(token?: string) {
  return new Request(
    "https://imagenation.example.test/api/auth/sign-up/email",
    {
      headers: token ? { "x-captcha-response": token } : undefined,
      method: "POST",
    }
  );
}

function plugin() {
  return captcha({
    allowedHostnames: ["imagenation.example.test"],
    endpoints: ["/sign-up/email"],
    expectedAction: "signup",
    provider: "cloudflare-turnstile",
    secretKey: "test-secret",
  });
}

describe("signup Turnstile verification", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("requires a server-verified captcha response", async () => {
    const result = await plugin().onRequest(signupRequest(), context);
    expect(result?.response.status).toBe(400);
  });

  it("rejects tokens verified for another action or hostname", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          action: "login",
          hostname: "imagenation.example.test",
          success: true,
        })
      )
    );

    const result = await plugin().onRequest(
      signupRequest("one-time-token"),
      context
    );
    expect(result?.response.status).toBe(403);
  });

  it("allows a valid signup token after Cloudflare confirms action and host", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          action: "signup",
          hostname: "imagenation.example.test",
          success: true,
        })
      )
    );

    const result = await plugin().onRequest(
      signupRequest("one-time-token"),
      context
    );
    expect(result).toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
  });
});
