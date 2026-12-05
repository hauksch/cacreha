import { simpleParser } from "mailparser";
import {
  type ExtractChild,
  type ExtractResult,
  htmlToText,
  normalizeText,
  truncateText,
} from "../common.ts";
import type { IngestOptions } from "../types.ts";

function headerValue(headers: Map<string, unknown>, key: string): string {
  const value = headers.get(key);
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && "text" in (value as Record<string, unknown>)) {
    return String((value as { text: unknown }).text);
  }
  return String(value);
}

/** Minimal RFC 5322 / MIME extraction: headers, best body, attachments as children. */
export async function extractEml(
  data: Buffer,
  options: Required<IngestOptions>,
): Promise<ExtractResult> {
  const parsed = await simpleParser(data, { skipImageLinks: true });
  const sections: ExtractResult["sections"] = [];
  const notes: string[] = [];
  const children: ExtractChild[] = [];

  const headerLines = [
    `From: ${headerValue(parsed.headers, "from")}`,
    `To: ${headerValue(parsed.headers, "to")}`,
    `Cc: ${headerValue(parsed.headers, "cc")}`,
    `Subject: ${headerValue(parsed.headers, "subject")}`,
    `Date: ${headerValue(parsed.headers, "date")}`,
    `Message-ID: ${headerValue(parsed.headers, "message-id")}`,
    `In-Reply-To: ${headerValue(parsed.headers, "in-reply-to")}`,
    `References: ${headerValue(parsed.headers, "references")}`,
  ].filter((line) => !line.endsWith(": "));
  sections.push({ name: "headers", content: headerLines.join("\n") });

  const body = parsed.text ?? (parsed.html ? htmlToText(parsed.html) : "");
  const { text, note } = truncateText(normalizeText(body), options.maxTextChars);
  sections.push({ name: "body", content: text });
  if (note) notes.push(note);
  if (!parsed.text && parsed.html) notes.push("body converted from html");

  for (const attachment of parsed.attachments ?? []) {
    const filename = attachment.filename ?? `attachment-${children.length + 1}`;
    children.push({ filename, data: Buffer.from(attachment.content) });
    if (attachment.related) notes.push(`inline part: ${filename}`);
  }

  return { sections, notes, children };
}

/** The HTML alternative of a mail body, for the sandboxed preview iframe. */
export async function extractHtmlBody(data: Buffer): Promise<string | null> {
  const parsed = await simpleParser(data, { skipImageLinks: true });
  return typeof parsed.html === "string" ? parsed.html : null;
}
