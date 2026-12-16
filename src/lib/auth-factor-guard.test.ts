import { beforeEach, describe, expect, it, vi } from "vitest";

const { getFreshSession, recordSecurityEvent } = vi.hoisted(() => ({
  getFreshSession: vi.fn(),
  recordSecurityEvent: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getFreshSession }));
vi.mock("@/lib/security-events", () => ({ recordSecurityEvent }));

import { guardAdminFactorManagement } from "@/lib/auth-factor-guard";

const MANAGEMENT_ENDPOINTS = [
  "enable",
  "get-totp-uri",
  "generate-backup-codes",
] as const;
const GUARDED_ENDPOINTS = [...MANAGEMENT_ENDPOINTS, "disable"] as const;
const UNPROVEN_CASES = MANAGEMENT_ENDPOINTS.flatMap((endpoint) => [
  { endpoint, mfaVerified: false },
  { endpoint, mfaVerified: undefined },
]);

function request(endpoint: string, method = "POST") {
  return new Request(
    `https://imagenation-factor.example.test/api/auth/two-factor/${endpoint}`,
    {
      headers: { cookie: "synthetic-session-cookie" },
      method,
    }
  );
}

function session(
  role = "admin",
  twoFactorEnabled = true,
  mfaVerified?: boolean
) {
  return {
    session: { id: "synthetic-session", mfaVerified },
    user: { id: "synthetic-user", role, twoFactorEnabled },
  };
}

describe("administrator factor management guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFreshSession.mockResolvedValue(null);
  });

  it.each(UNPROVEN_CASES)(
    "requires current MFA proof for $endpoint ($mfaVerified)",
    async ({ endpoint, mfaVerified }) => {
      getFreshSession.mockResolvedValue(session("admin", true, mfaVerified));
      const incoming = request(endpoint);
      const response = await guardAdminFactorManagement(incoming);

      expect(response?.status).toBe(403);
      if (!response) {
        throw new Error("Expected an administrator MFA rejection");
      }
      expect(await response.json()).toMatchObject({ code: "MFA_REQUIRED" });
      expect(getFreshSession).toHaveBeenCalledExactlyOnceWith(incoming.headers);
      expect(recordSecurityEvent).toHaveBeenCalledExactlyOnceWith({
        actorUserId: "synthetic-user",
        event: "admin.access_denied",
        status: 403,
      });
    }
  );

  it.each(MANAGEMENT_ENDPOINTS)(
    "allows first or unfinished administrator enrollment through %s",
    async (endpoint) => {
      getFreshSession.mockResolvedValue(session("admin", false, false));

      await expect(
        guardAdminFactorManagement(request(endpoint))
      ).resolves.toBeNull();
      expect(recordSecurityEvent).not.toHaveBeenCalled();
    }
  );

  it.each(MANAGEMENT_ENDPOINTS)(
    "leaves %s password validation to Better Auth for a proven session",
    async (endpoint) => {
      getFreshSession.mockResolvedValue(session("admin", true, true));

      await expect(
        guardAdminFactorManagement(request(endpoint))
      ).resolves.toBeNull();
      expect(recordSecurityEvent).not.toHaveBeenCalled();
    }
  );

  it.each([false, true])(
    "still prevents administrator disable with enabled=%s",
    async (enabled) => {
      getFreshSession.mockResolvedValue(session("admin", enabled, true));

      const response = await guardAdminFactorManagement(request("disable"));

      expect(response?.status).toBe(403);
      expect(recordSecurityEvent).toHaveBeenCalledExactlyOnceWith({
        actorUserId: "synthetic-user",
        event: "admin.access_denied",
        status: 403,
      });
    }
  );

  it.each(GUARDED_ENDPOINTS)(
    "leaves customer %s to the existing handler",
    async (endpoint) => {
      getFreshSession.mockResolvedValue(session("customer", true, false));

      await expect(
        guardAdminFactorManagement(request(endpoint))
      ).resolves.toBeNull();
      expect(recordSecurityEvent).not.toHaveBeenCalled();
    }
  );

  it.each(GUARDED_ENDPOINTS)(
    "rejects %s without a fresh session before cookie cache fallback",
    async (endpoint) => {
      const response = await guardAdminFactorManagement(request(endpoint));

      expect(response?.status).toBe(401);
      if (!response) {
        throw new Error("Expected a fresh-session authentication rejection");
      }
      expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
      expect(recordSecurityEvent).not.toHaveBeenCalled();
    }
  );

  it.each(["verify-totp", "verify-backup-code"])(
    "does not block an unproven administrator's %s challenge",
    async (endpoint) => {
      getFreshSession.mockResolvedValue(session("admin", true, false));

      await expect(
        guardAdminFactorManagement(request(endpoint))
      ).resolves.toBeNull();
      expect(getFreshSession).not.toHaveBeenCalled();
      expect(recordSecurityEvent).not.toHaveBeenCalled();
    }
  );

  it.each(GUARDED_ENDPOINTS)(
    "does not add a restriction or session read to GET %s",
    async (endpoint) => {
      getFreshSession.mockResolvedValue(session("admin", true, false));

      await expect(
        guardAdminFactorManagement(request(endpoint, "GET"))
      ).resolves.toBeNull();
      expect(getFreshSession).not.toHaveBeenCalled();
      expect(recordSecurityEvent).not.toHaveBeenCalled();
    }
  );
});
