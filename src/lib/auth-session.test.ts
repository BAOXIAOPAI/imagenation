import { describe, expect, it } from "vitest";
import { sessionTokenFromSetCookie } from "@/lib/auth-session";

describe("Better Auth session cookie parsing", () => {
  it("extracts the session token from secure and local cookie names", () => {
    expect(
      sessionTokenFromSetCookie(
        new Response(null, {
          headers: {
            "set-cookie":
              "__Secure-better-auth.session_token=abc123.signature; Path=/; HttpOnly",
          },
        })
      )
    ).toBe("abc123");
    expect(
      sessionTokenFromSetCookie(
        new Response(null, {
          headers: {
            "set-cookie":
              "better-auth.session_token=local%2Ftoken.signature; Path=/",
          },
        })
      )
    ).toBe("local/token");
  });

  it("ignores non-session cookies and malformed values", () => {
    expect(
      sessionTokenFromSetCookie(
        new Response(null, {
          headers: {
            "set-cookie": "better-auth.two_factor=challenge.signature; Path=/",
          },
        })
      )
    ).toBeNull();
  });
});
