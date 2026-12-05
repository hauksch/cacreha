import { decodeText, type ExtractResult, normalizeText, truncateText } from "../common.ts";
import type { IngestOptions } from "../types.ts";

/** Plain text: NFC-normalized, LF line endings, trailing whitespace trimmed, explicit truncation. */
export function extractTxt(data: Buffer, options: Required<IngestOptions>): ExtractResult {
  const { text: raw, issues } = decodeText(data);
  const { text, note } = truncateText(normalizeText(raw).trimEnd(), options.maxTextChars);
  const notes: string[] = [];
  if (note) notes.push(note);
  return { sections: [{ name: "body", content: text }], notes, children: [], issues };
}
