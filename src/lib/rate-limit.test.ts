import { expect, it } from "vitest";
import { publicReadKey } from "@/lib/rate-limit";

it("scopes public read quotas by Cloudflare client IP and route", () => {
  const headers = new Headers({ "CF-Connecting-IP": "203.0.113.8" });

  expect(publicReadKey("image", headers)).toBe("image:203.0.113.8");
  expect(publicReadKey("generation-history", headers)).toBe(
    "generation-history:203.0.113.8"
  );
});

it("uses an explicit local key when the Cloudflare IP header is absent", () => {
  expect(publicReadKey("setup-status", new Headers())).toBe(
    "setup-status:local"
  );
});
