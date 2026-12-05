import { unzipSync } from "fflate";
import type { ExtractChild, ExtractResult } from "../common.ts";
import type { IngestOptions } from "../types.ts";
import { Errors } from "../types.ts";

export interface ZipMember {
  name: string;
  size: number;
}

/**
 * List ZIP central directory entries (names + uncompressed sizes) without
 * extracting. Cheap enough for type sniffing (`xl/workbook.xml` ⇒ xlsx).
 */
export function listZipMembers(data: Buffer): ZipMember[] | null {
  const signature = 0x06054b50; // EOCD
  let eocd = -1;
  for (let i = data.length - 22; i >= 0 && i > data.length - 22 - 65536; i--) {
    if (data.readUInt32LE(i) === signature) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const entryCount = data.readUInt16LE(eocd + 10);
  const centralOffset = data.readUInt32LE(eocd + 16);
  const members: ZipMember[] = [];
  let offset = centralOffset;
  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > data.length || data.readUInt32LE(offset) !== 0x02014b50)
      return members.length > 0 ? members : null;
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    const size = data.readUInt32LE(offset + 24);
    const name = data.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    members.push({ name, size });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return members;
}

export function isXlsxContainer(data: Buffer): boolean {
  const members = listZipMembers(data);
  return members?.some((m) => m.name === "xl/workbook.xml") === true;
}

/**
 * Generic zip attachments: unpack supported members and recurse; resource
 * caps apply (member count, total uncompressed size, compression ratio).
 */
export function extractZip(data: Buffer, options: Required<IngestOptions>): ExtractResult {
  const members = listZipMembers(data);
  if (members === null) {
    return {
      sections: [],
      notes: [],
      children: [],
      issues: [{ code: Errors.unsupportedType, message: "not a readable zip container" }],
    };
  }

  const totalUncompressed = members.reduce((sum, m) => sum + m.size, 0);
  const ratio = totalUncompressed / Math.max(1, data.length);
  const notes: string[] = [];
  const issues: ExtractResult["issues"] = [];

  if (members.length > options.maxDocs) {
    issues.push({
      code: Errors.sizeLimit,
      message: `zip member count ${members.length} exceeds limit ${options.maxDocs}`,
    });
  }
  if (ratio > 500) {
    issues.push({
      code: Errors.sizeLimit,
      message: `suspicious compression ratio ${ratio.toFixed(0)}:1 (zip bomb guard)`,
    });
  }

  let children: ExtractChild[] = [];
  if (issues.length === 0) {
    let extracted: Record<string, Uint8Array> = {};
    try {
      extracted = unzipSync(new Uint8Array(data), {
        filter: (file) => file.size <= options.maxFileBytes && !file.name.endsWith("/"),
      });
    } catch (error) {
      issues.push({
        code: Errors.parseFailed,
        message: `zip extraction failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    children = Object.entries(extracted)
      .filter(([name]) => !name.includes("__MACOSX") && !name.split("/").pop()?.startsWith("._"))
      .map(([name, content]) => ({ filename: name, data: Buffer.from(content) }));
    const skipped = members.length - children.length;
    if (skipped > 0) notes.push(`${skipped} zip member(s) skipped (size cap or unsupported path)`);
  }

  const sections = [
    { name: "members", content: members.map((m) => `${m.name} (${m.size} B)`).join("\n") },
  ];
  return { sections, notes, children, issues };
}
