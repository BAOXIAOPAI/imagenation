import { describe, expect, it } from "vitest";
import {
  isTotpCode,
  normalizeTotpInput,
  twoFactorErrorMessage,
} from "@/lib/totp-input";

describe("authenticator input", () => {
  it.each(["123 456", "123\u00a0456", "123\u202f456", " 123456\n"])(
    "accepts a grouped or pasted six-digit value",
    (value) => {
      const code = normalizeTotpInput(value);
      expect(code).toBe("123456");
      expect(isTotpCode(code)).toBe(true);
    }
  );

  it("preserves leading zeroes and does not silently truncate input", () => {
    expect(normalizeTotpInput("012 345")).toBe("012345");
    expect(normalizeTotpInput("123 4567")).toBe("1234567");
    expect(isTotpCode(normalizeTotpInput("123 4567"))).toBe(false);
  });

  it.each(["", "12345", "1234567", "12x456", "１２３４５６"])(
    "rejects an invalid authenticator value",
    (value) => expect(isTotpCode(normalizeTotpInput(value))).toBe(false)
  );

  it("distinguishes mismatch, rate limit, expired sessions and backend failures", () => {
    expect(
      twoFactorErrorMessage({ code: "MFA_REQUIRED", status: 403 })
    ).toContain("完成二次验证");
    expect(
      twoFactorErrorMessage({ code: "INVALID_PASSWORD", status: 400 })
    ).toContain("当前登录密码不正确");
    expect(
      twoFactorErrorMessage({ code: "INVALID_CODE", status: 401 })
    ).toContain("验证码不匹配");
    expect(twoFactorErrorMessage({ status: 429 })).toContain("一分钟");
    expect(
      twoFactorErrorMessage({ code: "ACCOUNT_TEMPORARILY_LOCKED", status: 429 })
    ).toContain("15 分钟");
    expect(
      twoFactorErrorMessage({ code: "INVALID_TWO_FACTOR_COOKIE", status: 401 })
    ).toContain("重新登录");
    expect(twoFactorErrorMessage({ status: 500 })).toBe(
      "暂时无法验证，请稍后重试。"
    );
  });
});
