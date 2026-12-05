import type { DocType, IngestIssue, ManifestEntry, StBundle, StDoc, StSection } from "./types.ts";

export interface ExtractChild {
  filename: string;
  data: Buffer;
}

export interface ExtractResult {
  sections: StSection[];
  notes: string[];
  children: ExtractChild[];
  /** e.g. `needs_ocr:page=3` */
  issues?: IngestIssue[];
  /** Hard status override, e.g. `locked` for encrypted PDFs. */
  status?: "locked";
  meta?: Partial<Pick<StDoc, "type">>;
}

export interface Extractor {
  type: DocType;
  extract(data: Buffer, filename: string): Promise<ExtractResult>;
}

export function truncateText(text: string, maxChars: number): { text: string; note?: string } {
  if (text.length <= maxChars) return { text };
  const note = `truncated: showing ${maxChars} of ${text.length} chars`;
  return { text: `${text.slice(0, maxChars)}\n[${note}]`, note };
}

const utf8Strict = new TextDecoder("utf-8", { fatal: true });
const latin1 = new TextDecoder("latin1");

/** UTF-8 strict decode with latin1 fallback and undecodable-byte reporting. */
export function decodeText(data: Buffer): { text: string; issues: IngestIssue[] } {
  const issues: IngestIssue[] = [];
  let text: string;
  try {
    text = utf8Strict.decode(data);
  } catch {
    text = latin1.decode(data);
    issues.push({ code: "E-CHARSET-UNDECODABLE", message: "not valid UTF-8; decoded as latin1" });
  }
  const replacementRatio = (text.match(/\uFFFD/g) ?? []).length / Math.max(1, text.length);
  if (replacementRatio > 0.05) {
    issues.push({
      code: "E-CHARSET-UNDECODABLE",
      message: `high replacement-character ratio (${(replacementRatio * 100).toFixed(1)} %)`,
    });
  }
  return { text, issues };
}

export function normalizeText(text: string): string {
  return text.normalize("NFC").replace(/\r\n?/g, "\n");
}

/** Minimal HTML→text that preserves block structure; enough for mail bodies. */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Deterministic ST envelope. Line-wraps nothing, escapes nothing — content is
 * verbatim between explicit section markers.
 */
export function renderSt(doc: StDoc): string {
  const lines: string[] = [];
  lines.push(`=== cch structured text ==============================`);
  lines.push(`doc-id:  ${doc.docId}`);
  lines.push(`file:    ${doc.filename}`);
  lines.push(`type:    ${doc.type}`);
  lines.push(`size:    ${doc.size}`);
  lines.push(`sha256:  ${doc.sha256}`);
  if (doc.notes.length > 0) lines.push(`notes:   ${doc.notes.join("; ")}`);
  lines.push(`------------------------------------------------------`);
  for (const section of doc.sections) {
    lines.push(`[section: ${section.name}]`);
    lines.push(section.content);
  }
  lines.push(`======================================================`);
  return lines.join("\n");
}

/** Compact, PII-light manifest row for tables and logs. */
export function manifestRow(entry: ManifestEntry): string {
  const status = entry.detail ? `${entry.status} (${entry.detail})` : entry.status;
  return `| ${entry.docId} | ${entry.filename} | ${entry.type} | ${entry.size} | ${status} |`;
}

export function summarizeBundle(bundle: StBundle): string {
  const lines = bundle.manifest.map(manifestRow);
  return `| docId | file | type | size | status |\n${lines.join("\n")}`;
}
