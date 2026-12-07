import ExcelJS from "exceljs";
import Papa from "papaparse";
import { decodeText } from "./common.ts";

export interface TabularData {
  columns: string[];
  /** Window of data rows (header excluded), cells aligned to `columns`. */
  rows: string[][];
  /** Data-row count excluding empty rows. */
  totalRows: number;
  sheet?: string;
  sheetNames?: string[];
}

export interface TabularOptions {
  kind: "csv" | "xlsx";
  sheet?: string;
  /** First data row to return (1-based, header excluded; default 1). */
  start?: number;
  /** Maximum data rows to return (default/cap: 200). */
  max?: number;
  maxCellChars?: number;
}

const DEFAULT_MAX_CELL_CHARS = 120;
const MAX_WINDOW = 200;
const MAX_COLUMNS = 100;

/** ExcelJS cell value → flat text (rich text runs, formula results, dates). */
export function cellValueText(value: unknown, maxCellChars: number): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ("richText" in record && Array.isArray(record.richText)) {
      return (record.richText as Array<{ text: string }>).map((part) => part.text).join("");
    }
    if ("result" in record) return String(record.result ?? "");
    if (value instanceof Date) return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, maxCellChars);
}

/**
 * Windowed tabular read for csv and xlsx with unified semantics: the first
 * row is the header; data rows skip fully empty rows (matching papaparse's
 * `skipEmptyLines: "greedy"` for csv — xlsx workbooks often carry trailing
 * formatted-but-empty rows). The agent's `read_table` tool and the review
 * grid endpoint share this reader.
 */
export async function readTabular(data: Buffer, options: TabularOptions): Promise<TabularData> {
  const start = Math.max(1, options.start ?? 1);
  const max = Math.min(MAX_WINDOW, Math.max(1, options.max ?? MAX_WINDOW));
  const maxCellChars = options.maxCellChars ?? DEFAULT_MAX_CELL_CHARS;

  if (options.kind === "csv") {
    const { text } = decodeText(data);
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
    const all = parsed.data;
    const columns = (all[0] ?? []).map((c) => String(c).slice(0, maxCellChars));
    const rows = all
      .slice(start, start + max)
      .map((row) => row.map((c) => String(c).slice(0, maxCellChars)));
    return { columns, rows, totalRows: Math.max(0, all.length - 1) };
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data as unknown as ExcelJS.Buffer);
  const sheetNames = workbook.worksheets.map((s) => s.name);
  const sheet =
    (options.sheet ? workbook.worksheets.find((s) => s.name === options.sheet) : undefined) ??
    workbook.worksheets[0];
  if (!sheet) return { columns: [], rows: [], totalRows: 0, sheetNames };
  if (options.sheet && sheet.name !== options.sheet)
    throw new Error(`unknown sheet „${options.sheet}“; sheets: ${sheetNames.join(", ")}`);

  const columns: string[] = [];
  sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, colNumber) => {
    if (colNumber <= MAX_COLUMNS) columns[colNumber - 1] = cellValueText(cell.value, maxCellChars);
  });
  for (let i = 0; i < columns.length; i++) if (columns[i] === undefined) columns[i] = "";

  // Data rows, skipping empty ones; window applied over the compacted rows.
  const compacted: string[][] = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const cells = columns.map((_, i) => cellValueText(row.getCell(i + 1).value, maxCellChars));
    if (cells.some((c) => c !== "")) compacted.push(cells);
  }
  return {
    columns,
    rows: compacted.slice(start - 1, start - 1 + max),
    totalRows: compacted.length,
    sheet: sheet.name,
    sheetNames,
  };
}
