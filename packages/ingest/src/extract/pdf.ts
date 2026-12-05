import { getDocumentProxy } from "unpdf";
import { type ExtractChild, type ExtractResult, normalizeText, truncateText } from "../common.ts";
import { Errors, type IngestOptions } from "../types.ts";

/** Attachment metadata as returned by pdf.js's `getAttachments()`. */
interface AttachmentMeta {
  filename?: string;
  rawFilename?: string;
  content?: Uint8Array | null;
}

/** The lazy content fetch on pdf.js's worker transport (private, but stable). */
interface TransportWithAttachmentContent {
  getAttachmentContent?: (id: string) => Promise<Uint8Array | null>;
}

/**
 * PDF: text layer page by page, embedded files (e.g. ZUGFeRD/Factur-X XML) as
 * children. Scanned pages are flagged `needs_ocr:page=N` — OCR itself is an
 * agent-invoked tool, not an ingest step.
 */
export async function extractPdf(
  data: Buffer,
  options: Required<IngestOptions>,
): Promise<ExtractResult> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(new Uint8Array(data));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/password/i.test(message) || (error as { name?: string })?.name === "PasswordException") {
      return {
        sections: [],
        notes: [],
        children: [],
        issues: [{ code: Errors.pdfLocked, message: "password-protected PDF" }],
        status: "locked",
      };
    }
    return {
      sections: [],
      notes: [],
      children: [],
      issues: [{ code: Errors.parseFailed, message: `PDF parse failed: ${message}` }],
    };
  }

  const sections: ExtractResult["sections"] = [];
  const notes: string[] = [];
  const issues: ExtractResult["issues"] = [];

  const { text: pages } = await (async () => {
    try {
      const mod = await import("unpdf");
      const result = await mod.extractText(pdf, { mergePages: false });
      return { text: result.text as string[] };
    } catch (error) {
      notes.push(
        `text extraction failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { text: [] as string[] };
    }
  })();

  pages.forEach((pageText, i) => {
    const { text, note } = truncateText(normalizeText(pageText.trim()), options.maxTextChars);
    sections.push({ name: `page-${String(i + 1).padStart(4, "0")}`, content: text });
    if (note) notes.push(note);
    if (pageText.trim().length === 0) {
      issues.push({ code: "needs_ocr", message: `no text layer`, part: `page-${i + 1}` });
    }
  });
  if (pages.length === 0) notes.push("no extractable pages");

  const children: ExtractChild[] = [];
  try {
    // pdf.js returns either a Map or a plain name→attachment record; content
    // is lazy — fetched separately from the worker transport.
    const attachments = await pdf.getAttachments();
    const entries: Array<[string, AttachmentMeta]> =
      attachments instanceof Map
        ? [...attachments.entries()]
        : (Object.entries(attachments ?? {}) as unknown as Array<[string, AttachmentMeta]>);
    const transport = (pdf as unknown as { _transport?: TransportWithAttachmentContent })
      ._transport;
    for (const [name, att] of entries) {
      const filename = att?.filename || name || `embedded-${children.length + 1}`;
      let content = att?.content;
      if (!content && transport?.getAttachmentContent !== undefined) {
        content = (await transport.getAttachmentContent(att?.rawFilename ?? name)) ?? undefined;
      }
      if (!content) {
        notes.push(`embedded file without content: ${filename}`);
        continue;
      }
      children.push({ filename, data: Buffer.from(content) });
    }
    if (children.length > 0)
      notes.push(`embedded files: ${children.map((c) => c.filename).join(", ")}`);
  } catch (error) {
    notes.push(
      `embedded-file enumeration failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { sections, notes, children, issues };
}
