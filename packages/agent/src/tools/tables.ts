import type { StBundle, StDoc } from "@cch/ingest";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import Papa from "papaparse";

function docById(bundle: StBundle, docId: string): StDoc | undefined {
  return bundle.docs.find((d) => d.docId === docId);
}

function text(result: string) {
  return { content: [{ type: "text" as const, text: result }], details: { length: result.length } };
}

export function listSheetsTool(bundle: StBundle): AgentTool<typeof listSheetsParams> {
  const listSheetsParams = obj({
    doc_id: str({ description: "Dokument-ID einer xlsx/csv-Datei" }),
  });
  return {
    name: "list_sheets",
    label: "Tabellenübersicht",
    description:
      "Listet Arbeitsblätter einer XLSX- bzw. die Tabelle einer CSV-Datei mit Spalten und Zeilenzahl.",
    parameters: listSheetsParams,
    execute: async (_id, params) => {
      const doc = docById(bundle, params.doc_id);
      if (!doc) throw new Error(`unknown doc_id „${params.doc_id}“`);
      const headers = doc.sections.filter((s) => s.name === "table-header");
      const sheets = doc.sections.filter((s) => s.name.startsWith("sheet-"));
      const relevant = [...headers, ...sheets];
      if (relevant.length === 0) throw new Error(`${doc.docId} is not tabular (${doc.type})`);
      return text(relevant.map((s) => `[${s.name}]\n${s.content}`).join("\n\n"));
    },
  };
}

/**
 * Windowed CSV read. XLSX cell windows are re-parsed by the server-side
 * provider when needed; for the in-process tool we serve the normalized CSV
 * text captured at ingest (`table` section).
 */
export function readTableTool(bundle: StBundle): AgentTool<typeof readTableParams> {
  const readTableParams = obj({
    doc_id: str({ description: "Dokument-ID" }),
    sheet: opt(str({ description: "Blattname (XLSX) — CSV nutzt die eine Tabelle" })),
    start_row: opt(
      int({ description: "Erste Datenzeile (1-basiert, ohne Kopfzeile; Standard 1)" }),
    ),
    max_rows: opt(int({ description: "Maximale Zeilen (Standard 50)" })),
  });
  return {
    name: "read_table",
    label: "Tabellenausschnitt",
    description: "Liest einen zeilenweisen Ausschnitt einer CSV/XLSX-Tabelle (mit Kopfzeile).",
    parameters: readTableParams,
    execute: async (_id, params) => {
      const doc = docById(bundle, params.doc_id);
      if (!doc) throw new Error(`unknown doc_id „${params.doc_id}“`);
      const tableSection = doc.sections.find((s) => s.name === "table");
      if (!tableSection)
        throw new Error(
          `${doc.docId} has no table section (${doc.type}); xlsx rows are explored via list_sheets + ingest metadata`,
        );
      const parsed = Papa.parse<string[]>(tableSection.content, { skipEmptyLines: "greedy" });
      const rows = parsed.data;
      if (rows.length === 0) return text("(leere Tabelle)");
      const start = Math.max(1, params.start_row ?? 1);
      const max = Math.min(200, params.max_rows ?? 50);
      const slice = rows.slice(start, start + max);
      const lines = slice.map((row, i) => `${start + i}: ${row.join(" | ")}`);
      const headerLine = `header: ${rows[0]?.join(" | ") ?? ""}`;
      const more =
        start + slice.length < rows.length
          ? `\n[rows ${start + slice.length}..${rows.length - 1} not shown]`
          : "";
      return text(`${headerLine}\n${lines.join("\n")}${more}` || "(leerer Ausschnitt)");
    },
  };
}
