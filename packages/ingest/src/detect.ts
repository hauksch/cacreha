import { createHash } from "node:crypto";
import { isXlsxContainer } from "./extract/zip.ts";
import type { DocType } from "./types.ts";

export function sha256(data: Buffer | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function startsWith(data: Buffer, bytes: number[], offset = 0): boolean {
  if (data.length < offset + bytes.length) return false;
  return bytes.every((b, i) => data[offset + i] === b);
}

function looksLikeRfc5322(data: Buffer): boolean {
  const head = data.subarray(0, 2048).toString("latin1");
  if (/^\s*[A-Za-z][A-Za-z0-9-]*: /.test(head)) return true;
  return /^(MIME-Version|Subject|From|To|Date|Message-ID):/im.test(head) && head.includes(":");
}

function isLikelyText(data: Buffer): boolean {
  const sample = data.subarray(0, 4096);
  if (sample.includes(0)) return false;
  let suspicious = 0;
  for (const b of sample) {
    if (b < 9 || (b > 13 && b < 32)) suspicious++;
  }
  return suspicious / Math.max(1, sample.length) < 0.05;
}

function sniffCsv(data: Buffer): boolean {
  const head = data.subarray(0, 4096).toString("latin1");
  const lines = head
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(0, 5);
  if (lines.length < 2) return false;
  for (const delimiter of [";", ",", "\t"]) {
    const counts = lines.map((l) => l.split(delimiter).length);
    if (Math.min(...counts) >= 2 && new Set(counts).size <= 2) return true;
  }
  return false;
}

/**
 * Content-based type detection. The filename extension is a hint for the
 * text-format ambiguity (csv vs txt, eml vs txt) only — never the sole
 * criterion (zip containers are looked into).
 */
export function detectType(data: Buffer, filename = ""): { type: DocType; note?: string } {
  if (startsWith(data, [0x25, 0x50, 0x44, 0x46])) return { type: "pdf" }; // %PDF
  if (startsWith(data, [0xd0, 0xcf, 0x11, 0xe0])) {
    // OLE2/CFBF — .msg contains __substg property streams
    if (data.indexOf("__substg1.0", 0, "latin1") !== -1) return { type: "msg" };
    return { type: "unknown", note: "OLE2 container without msg property streams" };
  }
  if (startsWith(data, [0x50, 0x4b, 0x03, 0x04])) {
    // PK — OpenXML workbook sniffing via central directory, else generic zip
    return { type: isXlsxContainer(data) ? "xlsx" : "zip" };
  }
  if (startsWith(data, [0xff, 0xd8, 0xff])) return { type: "image" }; // JPEG
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47])) return { type: "image" }; // PNG
  if (startsWith(data, [0x49, 0x49, 0x2a, 0x00]) || startsWith(data, [0x4d, 0x4d, 0x00, 0x2a]))
    return { type: "image" }; // TIFF

  if (!isLikelyText(data)) return { type: "unknown", note: "binary content" };

  const head = data
    .subarray(0, 512)
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (head.startsWith("<?xml") || /^<[A-Za-z_][\w.-]*[\s>]/.test(head)) return { type: "xml" };

  const lower = filename.toLowerCase();
  if (looksLikeRfc5322(data)) return { type: "eml" };
  if (lower.endsWith(".eml") || lower.endsWith(".msg")) {
    return { type: lower.endsWith(".eml") ? "eml" : "msg", note: "filename hint only" };
  }
  if (head.startsWith("{") || head.startsWith("[")) return { type: "json" };
  if (sniffCsv(data)) return { type: "csv" };
  return { type: "txt" };
}
