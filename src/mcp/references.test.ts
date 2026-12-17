import { Buffer } from "node:buffer";
import { expect, it } from "vitest";
import { parseModel } from "./mcp";
import {
  decodeReference,
  maxReferenceBytes,
  referenceMime,
} from "./references";

it("drops video and unsupported modes and preserves pure edit and paid metadata", () => {
  const base = { id: "qwen21", sizes: ["832x832"] };
  expect(parseModel({ ...base, kind: "video" })).toEqual([]);
  expect(parseModel({ ...base, modes: ["i2v"] })).toEqual([]);
  expect(
    parseModel({
      ...base,
      max_refs: 4,
      modes: ["t2i", "edit"],
      variants: { turbo: "fast" },
    })[0]
  ).toMatchObject({ free: true, max_refs: 4, variants: ["turbo"] });
  expect(
    parseModel({ id: "h3img", max_refs: 16, modes: ["edit"] })[0]
  ).toMatchObject({ max_refs: 16, modes: ["edit"], sizes: [] });
  expect(
    parseModel({ ...base, free: false, id: "seedream-5.5-uncensored" })[0].free
  ).toBe(false);
});
it("checks reference signatures, MIME and decoded size", () => {
  expect(
    referenceMime(decodeReference("data:image/png;base64,iVBORw0KGgo="))
  ).toBe("image/png");
  expect(referenceMime(decodeReference("/9j/"))).toBe("image/jpeg");
  expect(referenceMime(Buffer.from("RIFF1234WEBP"))).toBe("image/webp");
  expect(() => decodeReference("data:image/webp;base64,/9j/")).toThrow();
  expect(() => decodeReference("up_untrusted")).toThrow();
  const large = Buffer.alloc(maxReferenceBytes + 1);
  large.fill(255);
  large[1] = 216;
  expect(() => referenceMime(large)).toThrow();
  expect(referenceMime(large.subarray(0, maxReferenceBytes))).toBe(
    "image/jpeg"
  );
});
