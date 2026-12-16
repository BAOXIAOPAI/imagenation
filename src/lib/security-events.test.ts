import { afterEach, describe, expect, it, vi } from "vitest";
import { recordSecurityEvent } from "@/lib/security-events";

describe("security events", () => {
  afterEach(() => vi.restoreAllMocks());

  it("emits only the allowlisted structured fields", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const input = {
      actorUserId: "test-admin",
      cookie: "must-not-be-recorded",
      event: "admin.access_denied" as const,
      password: "must-not-be-recorded",
      status: 403,
    };
    recordSecurityEvent(input);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        actorUserId: "test-admin",
        event: "admin.access_denied",
        status: 403,
        type: "security",
      })
    );
  });

  it("can record failed login without identifying an account", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    recordSecurityEvent({ event: "auth.login_failed", status: 401 });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "auth.login_failed",
        status: 401,
        type: "security",
      })
    );
  });
});
