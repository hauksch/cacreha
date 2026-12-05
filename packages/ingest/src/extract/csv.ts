import Papa from "papaparse";
import { decodeText, type ExtractResult, normalizeText, truncateText } from "../common.ts";
import type { IngestOptions } from "../types.ts";

const SAMPLE_ROWS = 3;
const MAX_CELL_CHARS = 60;

/**
 * CSV: delimiter sniffing (papaparse auto), header row, dimensions and a
 * sample. The full normalized text is kept as the `table` section so the
 * agent's table tool can window into it without re-reading the file.
 */
export function extractCsv(data: Buffer, options: Required<IngestOptions>): ExtractResult {
  const { text: raw, issues } = decodeText(data);
  const text = normalizeText(raw);
  const parsed = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
  const rows = parsed.data;
  const metaDelimiter = parsed.meta.delimiter ?? ",";

  const header = rows[0] ?? [];
  const sampleLines = rows
    .slice(1, 1 + SAMPLE_ROWS)
    .map((row) => row.map((cell) => String(cell).slice(0, MAX_CELL_CHARS)).join(" | "));

  const sections: ExtractResult["sections"] = [
    {
      name: "table-header",
      content: [
        `delimiter: ${JSON.stringify(metaDelimiter)}`,
        `columns: ${header.length}`,
        `rows: ${Math.max(0, rows.length - 1)}`,
        `header: ${header
          .slice(0, 30)
          .map((h) => String(h).slice(0, MAX_CELL_CHARS))
          .join(" | ")}`,
        ...sampleLines.map((line, i) => `row ${i + 2}: ${line}`),
      ].join("\n"),
    },
  ];
  const { text: bodyText, note } = truncateText(text, options.maxTextChars);
  sections.push({ name: "table", content: bodyText });

  const notes: string[] = [];
  if (note) notes.push(note);
  for (const error of parsed.errors.slice(0, 3)) {
    notes.push(`csv parse issue: ${error.message}`);
  }

  return { sections, notes, children: [], issues };
}
