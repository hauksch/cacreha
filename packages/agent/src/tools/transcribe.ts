import type { StBundle } from "@cch/ingest";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import type { TranscribeClient } from "../types.ts";
import { findImagePage } from "./ocr.ts";

/** Hard cap for one image sent to the model — above it the providers reject anyway. */
export const MAX_TRANSCRIBE_IMAGE_BYTES = 4 * 1024 * 1024;

export function transcribeDocumentTool(
  bundle: StBundle,
  client: TranscribeClient,
): AgentTool<typeof transcribeParams> {
  const transcribeParams = obj({
    doc_id: str({ description: "Dokument-ID eines Bilddokuments (PNG/JPEG)" }),
    prompt: opt(
      str({
        description:
          "Aufgabe für das Modell, z. B. „Transkribiere den Text vollständig“ oder „Erfasse Schuldner, Belegnummer, Betrag und Datum als Stichpunkte“. Leer = vollständige Transkription.",
      }),
    ),
    page: opt(int({ description: "Seitennummer (ab 1; Bilder: 1)" })),
  });
  return {
    name: "transcribe_document",
    label: "KI-Transkription",
    description:
      "Sendet ein Bilddokument (PNG/JPEG, z. B. Scan) an das konfigurierte Erkennungsmodell und liefert dessen Textantwort. Für PDFs nutze read_document (Textlayer) oder ocr_page.",
    parameters: transcribeParams,
    execute: async (_id, params) => {
      const page = Math.max(1, params.page ?? 1);
      const found = findImagePage(bundle, params.doc_id, page);
      if ("error" in found) {
        if (found.error.includes("nicht gerastert")) {
          throw new Error(
            `${found.error} Die KI-Transkription unterstützt derzeit Bilddokumente (PNG/JPEG).`,
          );
        }
        throw new Error(found.error);
      }
      if (found.doc.raw.length > MAX_TRANSCRIBE_IMAGE_BYTES) {
        throw new Error(
          `Bild zu groß für die KI-Transkription (${Math.round(found.doc.raw.length / 1024 / 1024)} MB, Limit ${MAX_TRANSCRIBE_IMAGE_BYTES / 1024 / 1024} MB) — den Benutzer um eine kleinere/bessere Auflösung bitten.`,
        );
      }
      const result = await client.transcribe({
        docId: found.doc.docId,
        image: found.doc.raw,
        mimeType: found.mime,
        prompt: params.prompt?.trim() || undefined,
      });
      const header = `${result.model} zu ${found.doc.docId}${page !== 1 ? ` Seite ${page}` : ""}:`;
      return {
        content: [{ type: "text" as const, text: `${header}\n${result.text}` }],
        details: { docId: params.doc_id, model: result.model, chars: result.text.length },
      };
    },
  };
}
