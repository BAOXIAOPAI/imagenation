import { Buffer } from "node:buffer";
import { InvalidRequestError } from "@/lib/errors";

export const maxReferenceBytes = 8 * 1024 * 1024;
const prefix = /^data:(image\/(?:png|jpeg|webp));base64,/i;
const invalidBase64 = /[^A-Za-z0-9+/=]/;
export const referenceId = /^ref_[a-f0-9-]{36}$/;
export function invalidReference() {
  return new InvalidRequestError(
    "参考图无效、已过期或与模型不匹配，请重新上传。"
  );
}
export function referenceMime(bytes: Uint8Array) {
  if (bytes.length > maxReferenceBytes) {
    throw invalidReference();
  }
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
    return "image/png";
  }
  if (view[0] === 255 && view[1] === 216 && view[2] === 255) {
    return "image/jpeg";
  }
  if (
    view.toString("latin1", 0, 4) === "RIFF" &&
    view.toString("latin1", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  throw invalidReference();
}
export function decodeReference(value: string) {
  const match = prefix.exec(value);
  const encoded = value.slice(match?.[0].length ?? 0);
  if (
    encoded.length > Math.ceil(maxReferenceBytes / 3) * 4 ||
    invalidBase64.test(encoded) ||
    encoded.slice(0, -2).includes("=") ||
    encoded.length % 4 === 1
  ) {
    throw invalidReference();
  }
  const bytes = Buffer.from(encoded, "base64");
  const mime = referenceMime(bytes);
  if (match && mime !== match[1].toLowerCase()) {
    throw invalidReference();
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
export async function resolveReferences(
  db: D1Database,
  userId: string,
  ids: string[],
  channel?: string
) {
  const rows = await db
    .prepare(
      "SELECT r.channel_id,r.upstream_ref FROM json_each(?) j JOIN mcp_reference_upload r ON r.id=j.value WHERE r.user_id=? AND r.expires_at>? ORDER BY j.key"
    )
    .bind(JSON.stringify(ids), userId, Date.now())
    .all<{ channel_id: string; upstream_ref: string }>();
  const target = channel ?? rows.results[0]?.channel_id;
  if (
    !ids.length ||
    rows.results.length !== ids.length ||
    rows.results.some((r) => r.channel_id !== target)
  ) {
    throw invalidReference();
  }
  return { channel: target, images: rows.results.map((r) => r.upstream_ref) };
}
