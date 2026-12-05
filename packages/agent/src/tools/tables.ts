import { readTabular, type StBundle, type StDoc } from "@cch/ingest";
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
 * Windowed table read. CSV serves the normalized text captured at ingest
 * (`table` section); XLSX is re-parsed from the raw bytes via the shared
 * {@link readTabular} reader (same rows the review grid shows).
 */
export function readTableTool(bundle: StBundle): AgentTool<typeof readTableParams> {
  const readTableParams = obj({
    doc_id: str({ description: "Dokument-ID" }),
    sheet: opt(
      str({ description: "Blattname (XLSX, siehe list_sheets) — CSV nutzt die eine Tabelle" }),
    ),
    start_row: opt(
      int({ description: "Erste Datenzeile (1-basiert, ohne Kopfzeile; Standard 1)" }),
    ),
    max_rows: opt(int({ description: "Maximale Zeilen (Standard 50)" })),
  });
  return {
    name: "read_table",
    label: "Tabellenausschnitt",
    description:
      "Liest einen zeilenweisen Ausschnitt einer CSV- oder XLSX-Tabelle (Kopfzeile + Datenzeilen, Leerzeilen übersprungen). Immer alle Datenzeilen lesen, bevor Fälle erstellt werden.",
    parameters: readTableParams,
    execute: async (_id, params) => {
      const doc = docById(bundle, params.doc_id);
      if (!doc) throw new Error(`unknown doc_id „${params.doc_id}“`);
      const start = Math.max(1, params.start_row ?? 1);
      const max = Math.min(200, params.max_rows ?? 50);

      let columns: string[];
      let rows: string[][];
      let totalRows: number;
      if (doc.type === "xlsx") {
        if (!(doc.raw instanceof Buffer))
          throw new Error(`${doc.docId}: xlsx raw bytes unavailable`);
        const sheet = await readTabular(doc.raw, {
          kind: "xlsx",
          sheet: params.sheet,
          start,
          max,
        });
        columns = sheet.columns;
        rows = sheet.rows;
        totalRows = sheet.totalRows;
      } else {
        const tableSection = doc.sections.find((s) => s.name === "table");
        if (!tableSection)
          throw new Error(
            `${doc.docId} is not tabular (${doc.type}); tables need a csv/xlsx document`,
          );
        const parsed = Papa.parse<string[]>(tableSection.content, { skipEmptyLines: "greedy" });
        columns = parsed.data[0] ?? [];
        rows = parsed.data.slice(start, start + max).map((row) => row.map((c) => String(c)));
        totalRows = Math.max(0, parsed.data.length - 1);
      }

      if (totalRows === 0) return text("(leere Tabelle)");
      const lines = rows.map((row, i) => `${start + i}: ${row.join(" | ")}`);
      const headerLine = `header: ${columns.join(" | ")}`;
      const more =
        start + rows.length <= totalRows
          ? `\n[rows ${start + rows.length}..${totalRows} not shown — weiter mit start_row=${start + rows.length}]`
          : "";
      return text(`${headerLine}\n${lines.join("\n")}${more}` || "(leerer Ausschnitt)");
    },
  };
}
