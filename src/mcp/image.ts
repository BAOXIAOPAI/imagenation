import { McpError } from "./mcp.ts";

const SENSITIVE_METADATA_PATTERN =
  /https?:\/\/|(?:bearer\s|api[_ -]?key|secret|token|authorization|endpoint)\s*[:=]?|gk_[A-Za-z0-9_-]+|(?:workflow|comfyui|"prompt"\s*:)/i;
const CREDENTIAL_METADATA_PATTERN =
  /c2pa|contentcredentials|content credentials|xml:com\.adobe\.xmp/i;
const AI_MARKER_PATTERN =
  /^(aigc|ai[-_ ]generated|ai[-_ ]generation[-_ ]metadata)$/i;
const CHUNK_TYPE_PATTERN = /^[A-Za-z]{4}$/;

/**
 * PNG-only delivery sanitization. Pixel data and explicit AIGC labels are preserved.
 * Added Description is a product disclosure, NOT a substitute for statutory AI labeling.
 * C2PA / protected provenance is rejected: rewriting its container could invalidate signatures.
 * Unknown text is removed. Opaque labels that may embed upstream data fail closed.
 */
const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;
const MAX_DIMENSION = 16_384;
const MAX_CHUNKS = 4096;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
// biome-ignore-start lint/suspicious/noBitwiseOperators: PNG CRC-32 requires bitwise arithmetic.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}
function reject(detail = "sanitize_rejected"): never {
  throw new McpError("image", false, detail);
}
function crc(bytes: Uint8Array): number {
  let c = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    c = CRC_TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  }
  return (c ^ 0xff_ff_ff_ff) >>> 0;
}
// biome-ignore-end lint/suspicious/noBitwiseOperators: PNG CRC-32 ends here.
function get32(bytes: Uint8Array, offset: number) {
  return new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength
  ).getUint32(offset);
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const value = new Uint8Array(data.length + 12);
  const view = new DataView(value.buffer);
  view.setUint32(0, data.length);
  value.set(encoder.encode(type), 4);
  value.set(data, 8);
  view.setUint32(data.length + 8, crc(value.subarray(4, data.length + 8)));
  return value;
}
function decode(bytes: Uint8Array) {
  try {
    return decoder.decode(bytes);
  } catch {
    return reject();
  }
}
function hasSensitiveLabelData(text: string) {
  return SENSITIVE_METADATA_PATTERN.test(text);
}
function preserveText(type: string, data: Uint8Array): boolean {
  const zero = data.indexOf(0);
  if (zero < 1 || zero > 79) {
    return reject();
  }
  const keyword = decode(data.subarray(0, zero));
  // Signed XMP or an AI label using compression cannot be safely inspected here.
  const provenance = CREDENTIAL_METADATA_PATTERN.test(keyword);
  if (provenance) {
    return reject();
  }
  const aigc = AI_MARKER_PATTERN.test(keyword);
  if (!aigc) {
    return false;
  }
  let text: string;
  if (type === "tEXt") {
    text = decode(data.subarray(zero + 1));
  } else if (type === "iTXt") {
    if (
      data.length < zero + 5 ||
      data[zero + 1] !== 0 ||
      data[zero + 2] !== 0
    ) {
      return reject();
    }
    const languageEnd = data.indexOf(0, zero + 3);
    const translatedEnd = data.indexOf(0, languageEnd + 1);
    if (languageEnd < 0 || translatedEnd < 0) {
      return reject();
    }
    text = decode(data.subarray(translatedEnd + 1));
  } else {
    return reject(); // Compressed AIGC label: preserve semantics by refusing delivery.
  }
  if (
    !text.trim() ||
    text.length > 64 * 1024 ||
    hasSensitiveLabelData(decode(data))
  ) {
    return reject();
  }
  return true;
}
const SAFE_ANCILLARY = new Set([
  "tRNS",
  "cHRM",
  "gAMA",
  "sRGB",
  "sBIT",
  "pHYs",
]);
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: A single pass validates the ordered PNG chunks and bounds decoded data.
export function sanitizePng(bytes: Uint8Array): Uint8Array {
  if (bytes.length > MAX_BYTES) {
    return reject("oversized");
  }
  if (bytes.length < 45 || !SIGNATURE.every((value, i) => bytes[i] === value)) {
    return reject();
  }
  const output: Uint8Array[] = [SIGNATURE];
  let offset = 8,
    count = 0,
    seenIdat = false,
    endedIdat = false,
    seenIend = false,
    idatBytes = 0;
  let colorType = -1,
    bitDepth = 0,
    paletteEntries = 0;
  const seen = new Set<string>();
  while (offset < bytes.length) {
    count += 1;
    if (count > MAX_CHUNKS || bytes.length - offset < 12) {
      return reject();
    }
    const length = get32(bytes, offset);
    if (length > bytes.length - offset - 12) {
      return reject();
    }
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (!CHUNK_TYPE_PATTERN.test(type) || type[2] !== type[2].toUpperCase()) {
      return reject();
    }
    const end = offset + 12 + length;
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const original = bytes.subarray(offset, end);
    if (
      get32(bytes, offset + 8 + length) !==
      crc(bytes.subarray(offset + 4, offset + 8 + length))
    ) {
      return reject();
    }
    if ((count === 1 && type !== "IHDR") || seenIend) {
      return reject();
    }
    if (
      type === "caBX" ||
      type === "eXIf" ||
      type === "iCCP" ||
      type === "acTL" ||
      type === "fcTL" ||
      type === "fdAT"
    ) {
      return reject();
    }
    if (seenIdat && type !== "IDAT") {
      endedIdat = true;
    }
    let keep = false;
    if (type === "IHDR") {
      if (seen.has(type) || length !== 13) {
        return reject();
      }
      const width = get32(data, 0),
        height = get32(data, 4);
      ({ 8: bitDepth, 9: colorType } = data);
      const validDepths: Record<number, number[]> = {
        0: [1, 2, 4, 8, 16],
        2: [8, 16],
        3: [1, 2, 4, 8],
        4: [8, 16],
        6: [8, 16],
      };
      if (
        !(width && height) ||
        width > MAX_DIMENSION ||
        height > MAX_DIMENSION ||
        width * height > MAX_PIXELS ||
        !validDepths[colorType]?.includes(bitDepth) ||
        data[10] !== 0 ||
        data[11] !== 0 ||
        data[12] > 1
      ) {
        return reject();
      }
      keep = true;
    } else if (type === "PLTE") {
      if (
        seen.has(type) ||
        seenIdat ||
        !length ||
        length % 3 ||
        length > 768 ||
        colorType === 0 ||
        colorType === 4
      ) {
        return reject();
      }
      paletteEntries = length / 3;
      if (colorType === 3 && paletteEntries > 2 ** bitDepth) {
        return reject();
      }
      keep = true;
    } else if (type === "IDAT") {
      if (endedIdat || (colorType === 3 && !paletteEntries)) {
        return reject();
      }
      seenIdat = true;
      idatBytes += length;
      keep = true;
    } else if (type === "IEND") {
      if (!(seenIdat && idatBytes) || length !== 0 || end !== bytes.length) {
        return reject();
      }
      seenIend = true;
      output.push(
        chunk("tEXt", encoder.encode("Description\0AI-generated image"))
      );
      keep = true;
    } else if (type === "tEXt" || type === "iTXt" || type === "zTXt") {
      keep = preserveText(type, data);
    } else if (SAFE_ANCILLARY.has(type)) {
      if (seen.has(type) || seenIdat) {
        return reject();
      }
      const lengths: Record<string, number> = {
        cHRM: 32,
        gAMA: 4,
        pHYs: 9,
        sRGB: 1,
      };
      if (type in lengths && length !== lengths[type]) {
        return reject();
      }
      if (
        type === "tRNS" &&
        !(
          (colorType === 0 && length === 2) ||
          (colorType === 2 && length === 6) ||
          (colorType === 3 &&
            paletteEntries > 0 &&
            length > 0 &&
            length <= paletteEntries)
        )
      ) {
        return reject();
      }
      if (
        type === "sBIT" &&
        length !==
          ({ 0: 1, 2: 3, 3: 3, 4: 2, 6: 4 } as Record<number, number>)[
            colorType
          ]
      ) {
        return reject();
      }
      keep = true;
    } else {
      return reject();
    }
    // Opaque binary metadata is unsupported rather than silently deleting potential provenance.
    if (keep) {
      output.push(original);
    }
    seen.add(type);
    offset = end;
  }
  if (!seenIend) {
    return reject();
  }
  const total = output.reduce((size, part) => size + part.length, 0);
  if (total > MAX_BYTES) {
    return reject("oversized");
  }
  const result = new Uint8Array(total);
  let position = 0;
  for (const part of output) {
    result.set(part, position);
    position += part.length;
  }
  return result;
}

function readJpegMarker(bytes: Uint8Array, offset: number) {
  if (bytes[offset] !== 0xff) {
    return null;
  }
  const start = offset;
  let cursor = offset;
  while (bytes[cursor] === 0xff) {
    cursor += 1;
  }
  const marker = bytes[cursor];
  return marker === undefined || marker === 0
    ? null
    : { marker, offset: cursor + 1, start };
}

/** Returns the next structural marker, skipping stuffed bytes and restart markers. */
function endJpegScan(bytes: Uint8Array, offset: number) {
  let cursor = offset;
  while (cursor < bytes.length) {
    if (bytes[cursor] !== 0xff) {
      cursor += 1;
      continue;
    }
    let next = cursor + 1;
    while (bytes[next] === 0xff) {
      next += 1;
    }
    const marker = bytes[next];
    if (marker === undefined) {
      return null;
    }
    if (marker === 0 || (marker >= 0xd0 && marker <= 0xd7)) {
      cursor = next + 1;
      continue;
    }
    return cursor;
  }
  return null;
}

function isJpegFrame(marker: number) {
  return (
    marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
  );
}

function jpegSegmentEnd(bytes: Uint8Array, offset: number) {
  if (offset + 2 > bytes.length) {
    return null;
  }
  // JPEG segment lengths are unsigned two-byte big-endian values.
  const length = bytes[offset] * 256 + bytes[offset + 1];
  const end = offset + length;
  return length < 2 || end > bytes.length ? null : end;
}

function joinJpegParts(parts: Uint8Array[]) {
  const total = parts.reduce((size, part) => size + part.length, 0);
  if (total > MAX_BYTES) {
    return reject("oversized");
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

/** Remove JPEG metadata segments which can carry EXIF, XMP, IPTC or comments. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Progressive JPEG scans need a bounded marker state machine to preserve compressed image data.
export function sanitizeJpeg(bytes: Uint8Array): Uint8Array {
  if (bytes.length > MAX_BYTES) {
    return reject("oversized");
  }
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return reject();
  }

  const output = [bytes.subarray(0, 2)];
  let offset = 2;
  let inScan = false;
  let sawFrame = false;
  let sawScan = false;
  let markerCount = 0;

  while (offset < bytes.length) {
    if (inScan) {
      const markerOffset = endJpegScan(bytes, offset);
      if (markerOffset === null) {
        return reject();
      }
      output.push(bytes.subarray(offset, markerOffset));
      offset = markerOffset;
      inScan = false;
    }

    markerCount += 1;
    const parsed = readJpegMarker(bytes, offset);
    if (markerCount > MAX_CHUNKS || !parsed) {
      return reject();
    }
    const { marker, offset: markerEnd, start } = parsed;
    offset = markerEnd;

    if (marker === 0xd9) {
      if (!(sawFrame && sawScan) || offset !== bytes.length) {
        return reject();
      }
      output.push(bytes.subarray(start, offset));
      return joinJpegParts(output);
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      return reject();
    }
    if (marker === 0xeb) {
      return reject(); // APP11/JUMBF can contain signed C2PA provenance.
    }
    if (marker === 0x01) {
      output.push(bytes.subarray(start, offset));
      continue;
    }

    const end = jpegSegmentEnd(bytes, offset);
    if (end === null) {
      return reject();
    }
    offset = end;
    sawFrame ||= isJpegFrame(marker);
    if (marker === 0xda) {
      if (!sawFrame) {
        return reject();
      }
      sawScan = true;
      inScan = true;
    }
    // EXIF/XMP, legacy picture-info, IPTC and comments can contain personal
    // metadata. Preserve APP0/APP2/APP14 because they affect decoding/color.
    if (![0xe1, 0xec, 0xed, 0xfe].includes(marker)) {
      output.push(bytes.subarray(start, offset));
    }
  }
  return reject();
}
