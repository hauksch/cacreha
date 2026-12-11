import type { StBundle } from "@cch/ingest";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { int, obj, str } from "@earendil-works/pi-schema";
import type { TranscribeClient } from "../types.ts";

/**
 * OCR provider boundary. v1 ships an in-process implementation
 * (`TesseractOcrProvider`, optional dependency) behind this interface; an
 * API-backed provider drops in later without touching tools or loop.
 */
export interface OcrProvider {
  /** OCR one image buffer. `page` refers to the source doc's page/section (images: 1). */
  ocrImage(
    docId: string,
    page: number,
    image: Buffer,
    mimeType: string,
  ): Promise<{ text: string; confidence?: number }>;
  /** Rasterize + OCR one PDF page; `null` when rasterization is unsupported. */
  ocrPdfPage?(
    docId: string,
    page: number,
    pdf: Buffer,
  ): Promise<{ text: string; confidence?: number } | null>;
  status(): Promise<{ available: true; engine: string } | { available: false; reason: string }>;
}

function needsOcrPages(bundle: StBundle, docId?: string): string[] {
  const lines: string[] = [];
  for (const doc of bundle.docs) {
    if (docId && doc.docId !== docId) continue;
    const flagged = doc.notes.some((n) => n.includes("needs_ocr")) || doc.type === "image";
    if (flagged) lines.push(`${doc.docId} (${doc.filename}, ${doc.type}): OCR sinnvoll`);
  }
  return lines;
}

export function ocrStatusTool(
  bundle: StBundle,
  provider: OcrProvider | undefined,
  transcription?: TranscribeClient,
): AgentTool<typeof statusParams> {
  const statusParams = obj({
    doc_id: str({ description: "Dokument-ID (optional: nur dieses Dokument prüfen)" }),
  });
  return {
    name: "ocr_status",
    label: "OCR-Status",
    description: "Zeigt, welche Dokumente OCR-Text fehlt und ob der OCR-Dienst verfügbar ist.",
    parameters: statusParams,
    execute: async (_id, params) => {
      const engine = (await provider?.status()) ?? {
        available: false as const,
        reason: "no OCR provider configured",
      };
      const docs = needsOcrPages(bundle, params.doc_id);
      const status = engine.available
        ? `OCR verfügbar: ${engine.engine}`
        : `OCR nicht verfügbar: ${engine.reason}`;
      const ai = transcription ? await transcription.status() : undefined;
      const aiLine = ai
        ? ai.available
          ? `KI-Transkription verfügbar (Modell ${ai.model}) — Werkzeug transcribe_document für Scans/Bilder.`
          : `KI-Transkription nicht verfügbar: ${ai.reason}`
        : "";
      return {
        content: [
          {
            type: "text" as const,
            text: `${status}${aiLine ? `\n${aiLine}` : ""}\n${docs.join("\n") || "keine Dokumente mit fehlendem OCR-Text"}`,
          },
        ],
        details: { engine, ai: ai ?? null },
      };
    },
  };
}

/** Locates an image doc for OCR/transcription; images only — PDFs are not rasterized. */
export function findImagePage(
  bundle: StBundle,
  docId: string,
  page: number,
): { doc: StBundle["docs"][number]; mime: string } | { error: string } {
  const doc = bundle.docs.find((d) => d.docId === docId);
  if (!doc) return { error: `unknown doc_id „${docId}“` };
  if (doc.type === "image") {
    if (page !== 1) return { error: "image docs have a single page" };
    const mime = doc.raw[0] === 0x89 ? "image/png" : "image/jpeg";
    return { doc, mime };
  }
  if (doc.type === "pdf") {
    return {
      error:
        "PDF-Seiten können aktuell nicht gerastert werden; bitte das Dokument als Bild einreichen oder den Benutzer fragen.",
    };
  }
  return { error: `doc ${docId} is a ${doc.type}, not an image` };
}

export function ocrPageTool(
  bundle: StBundle,
  provider: OcrProvider | undefined,
): AgentTool<typeof ocrParams> {
  const ocrParams = obj({
    doc_id: str({ description: "Dokument-ID" }),
    page: int({ description: "Seitennummer (ab 1; Bilder: 1)" }),
  });
  return {
    name: "ocr_page",
    label: "OCR",
    description:
      "Erkennt Text auf einer Bildseite per OCR (Deutsch/Englisch). Für PDFs siehe ocr_status.",
    parameters: ocrParams,
    execute: async (_id, params) => {
      if (!provider)
        throw new Error(
          "no OCR provider configured on this deployment; ask the user to read the content",
        );
      const found = findImagePage(bundle, params.doc_id, params.page);
      if ("error" in found) throw new Error(found.error);
      const result = await provider.ocrImage(
        found.doc.docId,
        params.page,
        found.doc.raw,
        found.mime,
      );
      const header = `OCR ${found.doc.docId} page ${params.page}${result.confidence !== undefined ? ` (confidence ${(result.confidence * 100).toFixed(0)} %)` : ""}:`;
      return {
        content: [{ type: "text" as const, text: `${header}\n${result.text}` }],
        details: { docId: found.doc.docId, page: params.page },
      };
    },
  };
}
