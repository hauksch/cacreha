import type { ExtractResult } from "../common.ts";

/** Image dimensions, PNG and baseline JPEG. Returns null when undetectable. */
export function imageDimensions(data: Buffer): { width: number; height: number } | null {
  // PNG: IHDR width/height at fixed offset
  if (data.length >= 24 && data[0] === 0x89 && data[1] === 0x50) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  // JPEG: walk segment markers for SOF0..SOF15 (excluding DHT/JPG/DAC)
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = data[offset + 1];
      if (marker === undefined) break;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = data.readUInt16BE(offset + 2);
      const isSof =
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        return { width: data.readUInt16BE(offset + 7), height: data.readUInt16BE(offset + 5) };
      }
      offset += 2 + length;
    }
  }
  return null;
}

/**
 * Images at ingest: technical metadata only. OCR is an agent-invoked tool
 * (cost control) — the doc carries a `needs_ocr` warning so the agent knows.
 */
export function extractImage(data: Buffer, _filename: string): ExtractResult {
  const dims = imageDimensions(data);
  const format = data[0] === 0x89 ? "png" : data[0] === 0xff ? "jpeg" : "unknown";
  const sections = [
    {
      name: "meta",
      content: [
        `format: ${format}`,
        dims ? `dimensions: ${dims.width}x${dims.height}` : "dimensions: unknown",
      ].join("\n"),
    },
  ];
  return {
    sections,
    notes: [],
    children: [],
    issues: [{ code: "needs_ocr", message: "no OCR at ingest; use the ocr_page tool" }],
  };
}
