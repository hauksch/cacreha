import MsgReader from "@kenjiuno/msgreader";
import { type ExtractChild, type ExtractResult, normalizeText, truncateText } from "../common.ts";
import type { IngestOptions } from "../types.ts";

/** The fields we surface, tolerant of msgreader's loose shapes. */
export interface MsgFields {
  subject: string;
  sender: string;
  recipients: string;
  date: string;
  body: string;
  attachments: Array<{ filename: string; number: number }>;
}

export interface MsgReaderLike {
  getFileData(): Record<string, unknown>;
  getAttachment(number: number): { content: Uint8Array | Buffer };
}

function asString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  return "";
}

export function fieldsFromMsgData(d: Record<string, unknown>): MsgFields {
  const recipientsRaw = Array.isArray(d.recipients) ? d.recipients : [];
  const recipients = recipientsRaw
    .map((r) => {
      const rec = r as Record<string, unknown>;
      return (
        asString(rec.name) ||
        asString(rec.displayName) ||
        asString(rec.email) ||
        asString(rec.address)
      );
    })
    .filter((s) => s.length > 0)
    .join(", ");

  const attachmentsRaw = Array.isArray(d.attachments) ? d.attachments : [];
  const attachments = attachmentsRaw.map((a, i) => {
    const att = a as Record<string, unknown>;
    return {
      filename: asString(att.fileName) || asString(att.attachFilename) || `attachment-${i + 1}`,
      number: typeof att.number === "number" ? att.number : i,
    };
  });

  return {
    subject: asString(d.subject),
    sender: asString(d.senderName) || asString(d.senderEmailAddress),
    recipients,
    date: asString(d.messageDeliveryTime) || asString(d.clientSubmitTime),
    body: asString(d.body),
    attachments,
  };
}

export function extractMsgFromReader(
  reader: MsgReaderLike,
  options: Required<IngestOptions>,
): ExtractResult {
  const d = reader.getFileData();
  const fields = fieldsFromMsgData(d);

  const sections: ExtractResult["sections"] = [
    {
      name: "headers",
      content: [
        `From: ${fields.sender}`,
        `To: ${fields.recipients}`,
        `Subject: ${fields.subject}`,
        `Date: ${fields.date}`,
      ]
        .filter((line) => !line.endsWith(": "))
        .join("\n"),
    },
  ];
  const notes: string[] = [];
  const { text, note } = truncateText(normalizeText(fields.body), options.maxTextChars);
  sections.push({ name: "body", content: text });
  if (note) notes.push(note);

  const children: ExtractChild[] = [];
  for (const att of fields.attachments) {
    let content: Uint8Array | Buffer;
    try {
      content = reader.getAttachment(att.number).content;
    } catch {
      notes.push(`attachment unreadable: ${att.filename}`);
      continue;
    }
    children.push({ filename: att.filename, data: Buffer.from(content) });
  }

  return { sections, notes, children };
}

export function extractMsg(data: Buffer, options: Required<IngestOptions>): ExtractResult {
  const reader = new MsgReader(data as unknown as ArrayBuffer) as unknown as MsgReaderLike;
  return extractMsgFromReader(reader, options);
}
