import { beforeEach, describe, expect, it, vi } from "vitest";

const { consumeRateLimit, getFreshSession } = vi.hoisted(() => ({
  consumeRateLimit: vi.fn(),
  getFreshSession: vi.fn(),
}));

vi.mock("@tanstack/react-start/server", () => ({
  getRequestHeaders: () => new Headers(),
}));
vi.mock("@/lib/auth", () => ({ getFreshSession }));
vi.mock("@/lib/rate-limit", () => ({ consumeRateLimit }));

import { canDisableTwoFactor, isAdminMfaReady } from "@/lib/admin-policy";
import { ensureAdminMutation } from "@/lib/admin-security";

const ADMIN_REQUIRED = /管理员/;

describe("admin mutation security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requires both the admin role and an enabled second factor", () => {
    expect(isAdminMfaReady({ role: "customer", twoFactorEnabled: true })).toBe(
      false
    );
    expect(isAdminMfaReady({ role: "admin", twoFactorEnabled: false })).toBe(
      false
    );
    expect(
      isAdminMfaReady({ role: "admin", twoFactorEnabled: true }, true)
    ).toBe(true);
    expect(
      isAdminMfaReady({ role: "admin", twoFactorEnabled: true }, false)
    ).toBe(false);
  });

  it("limits mutations by the authenticated admin account", async () => {
    const session = {
      session: { id: "admin-session", mfaVerified: true },
      user: { id: "admin-id", role: "admin", twoFactorEnabled: true },
    };
    vi.mocked(getFreshSession).mockResolvedValue(session);

    await expect(ensureAdminMutation()).resolves.toBe(session);
    expect(consumeRateLimit).toHaveBeenCalledWith("ADMIN_LIMITER", "admin-id");
  });

  it("prevents administrators from disabling their own required factor", () => {
    expect(canDisableTwoFactor("admin")).toBe(false);
    expect(canDisableTwoFactor("customer")).toBe(true);
  });

  it("does not consume a mutation quota for a non-admin", async () => {
    vi.mocked(getFreshSession).mockResolvedValue({
      session: { id: "user-session", mfaVerified: false },
      user: { id: "user-id", role: "customer", twoFactorEnabled: false },
    });

    await expect(ensureAdminMutation()).rejects.toThrow(ADMIN_REQUIRED);
    expect(consumeRateLimit).not.toHaveBeenCalled();
  });

  it("rejects a previously authenticated admin session without MFA proof", async () => {
    vi.mocked(getFreshSession).mockResolvedValue({
      session: { id: "old-admin-session", mfaVerified: false },
      user: { id: "admin-id", role: "admin", twoFactorEnabled: true },
    });

    await expect(ensureAdminMutation()).rejects.toThrow(ADMIN_REQUIRED);
    expect(consumeRateLimit).not.toHaveBeenCalled();
  });
});
