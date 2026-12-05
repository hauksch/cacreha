import { decodeText } from "@cch/ingest";
import ExcelJS from "exceljs";
import Papa from "papaparse";

export interface GridData {
  columns: string[];
  rows: string[][];
  /** Data rows excluding the header row. */
  totalRows: number;
  sheet?: string;
  sheetNames?: string[];
}

const MAX_CELL_CHARS = 120;
const MAX_WINDOW = 200;

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ("richText" in record && Array.isArray(record.richText)) {
      return (record.richText as Array<{ text: string }>).map((part) => part.text).join("");
    }
    if ("result" in record) return String(record.result ?? "");
    if (value instanceof Date) return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, MAX_CELL_CHARS);
}

/**
 * Windowed tabular view for the review UI: csv parsed inline, xlsx via
 * exceljs. Rows are 1-based *data* rows (the header is always row one of the
 * response).
 */
export async function buildGrid(
  data: Buffer,
  opts: { kind: "csv" | "xlsx"; sheet?: string; start?: number; max?: number },
): Promise<GridData> {
  const start = Math.max(1, opts.start ?? 1);
  const max = Math.min(MAX_WINDOW, Math.max(1, opts.max ?? 100));

  if (opts.kind === "csv") {
    const { text } = decodeText(data);
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
    const all = parsed.data;
    const columns = (all[0] ?? []).map((c) => String(c).slice(0, MAX_CELL_CHARS));
    const rows = all
      .slice(start, start + max)
      .map((row) => row.map((c) => String(c).slice(0, MAX_CELL_CHARS)));
    return { columns, rows, totalRows: Math.max(0, all.length - 1) };
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data as unknown as ExcelJS.Buffer);
  const sheetNames = workbook.worksheets.map((s) => s.name);
  const sheet =
    (opts.sheet ? workbook.worksheets.find((s) => s.name === opts.sheet) : undefined) ??
    workbook.worksheets[0];
  if (!sheet) return { columns: [], rows: [], totalRows: 0, sheetNames };

  const columns: string[] = [];
  const headerRow = sheet.getRow(1);
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    if (colNumber <= 100) columns[colNumber - 1] = cellText(cell.value);
  });
  for (let i = 0; i < columns.length; i++) if (columns[i] === undefined) columns[i] = "";

  const rows: string[][] = [];
  const lastRow = Math.min(sheet.rowCount, start + max);
  for (let r = start + 1; r <= lastRow; r++) {
    const row = sheet.getRow(r);
    const cells: string[] = [];
    for (let c = 1; c <= columns.length; c++) cells.push(cellText(row.getCell(c).value));
    rows.push(cells);
  }
  return {
    columns,
    rows,
    totalRows: Math.max(0, (sheet.actualRowCount ?? sheet.rowCount) - 1),
    sheet: sheet.name,
    sheetNames,
  };
}
