import { expect, it } from "vitest";
import { sanitizeJpeg } from "./image";
import { McpError } from "./mcp";

function segment(marker: number, payload: Uint8Array) {
  const result = new Uint8Array(payload.length + 4);
  const length = payload.length + 2;
  result.set([0xff, marker, Math.floor(length / 256), length % 256]);
  result.set(payload, 4);
  return result;
}

function join(...parts: Uint8Array[]) {
  const result = new Uint8Array(
    parts.reduce((size, part) => size + part.length, 0)
  );
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

const frame = segment(0xc0, Uint8Array.of(8, 0, 1, 0, 1, 1, 1, 0x11, 0));
const scan = segment(0xda, Uint8Array.of(1, 1, 0, 0, 63, 0));

it("strips JPEG EXIF, XMP, IPTC, and comments without changing pixel scans", () => {
  const scanData = Uint8Array.of(0x12, 0xff, 0, 0x34, 0xff, 0xd0, 0x56);
  const source = join(
    Uint8Array.of(0xff, 0xd8),
    segment(0xe0, new TextEncoder().encode("JFIF\0synthetic")),
    segment(0xe1, new TextEncoder().encode("Exif\0private location")),
    frame,
    scan,
    scanData,
    segment(0xec, new TextEncoder().encode("APP12 private camera data")),
    segment(0xed, new TextEncoder().encode("Photoshop IPTC private author")),
    segment(0xfe, new TextEncoder().encode("private comment")),
    segment(
      0xe1,
      new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0private XMP")
    ),
    Uint8Array.of(0xff, 0xd9)
  );

  const cleaned = sanitizeJpeg(source);
  const text = new TextDecoder().decode(cleaned);

  expect(text).toContain("JFIF");
  expect(text).not.toContain("private location");
  expect(text).not.toContain("Exif");
  expect(text).not.toContain("http://ns.adobe.com/xap/1.0/");
  expect(text).not.toContain("Photoshop IPTC");
  expect(text).not.toContain("private comment");
  expect(Buffer.from(cleaned).includes(Buffer.from(scanData))).toBe(true);
  expect(cleaned.at(-2)).toBe(0xff);
  expect(cleaned.at(-1)).toBe(0xd9);
});

it.each([
  Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
  Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff),
  Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0x00, 0x30),
])("rejects malformed JPEG metadata containers", (bytes) => {
  expect(() => sanitizeJpeg(bytes)).toThrowError(McpError);
});
