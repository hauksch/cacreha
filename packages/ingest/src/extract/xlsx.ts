import ExcelJS from "exceljs";
import type { ExtractResult } from "../common.ts";
import { Errors } from "../types.ts";

const SAMPLE_ROWS = 3;
const MAX_CELL_CHARS = 60;
const MAX_COLUMNS = 30;

function cellText(cell: ExcelJS.Cell): string {
  if (cell === null || cell === undefined) return "";
  const value: unknown = cell.value;
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && "richText" in (value as Record<string, unknown>)) {
    return (value as { richText: Array<{ text: string }> }).richText
      .map((part) => part.text)
      .join("");
  }
  if (typeof value === "object" && "result" in (value as Record<string, unknown>)) {
    return String((value as { result: unknown }).result ?? "");
  }
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, MAX_CELL_CHARS);
}

/**
 * XLSX: sheet inventory with dimensions and a header/sample preview. Full
 * windowed reads happen in the agent's table tool, which re-opens the raw
 * bytes.
 */
export async function extractXlsx(data: Buffer): Promise<ExtractResult> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(data as unknown as ExcelJS.Buffer);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A zip that is not an OpenXML workbook is unsupported, not broken.
    const code = /Can't find end of central directory|corrupt|zip/i.test(message)
      ? Errors.unsupportedType
      : Errors.parseFailed;
    return {
      sections: [],
      notes: [],
      children: [],
      issues: [{ code, message: `xlsx load failed: ${message}` }],
    };
  }

  const sections: ExtractResult["sections"] = [];
  const notes: string[] = [];

  workbook.eachSheet((sheet, index) => {
    const rows: string[] = [];
    const rowCount = Math.min(sheet.rowCount, SAMPLE_ROWS);
    for (let r = 1; r <= rowCount; r++) {
      const row = sheet.getRow(r);
      const cells: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        if (colNumber <= MAX_COLUMNS) cells.push(cellText(cell));
      });
      rows.push(cells.join(" | "));
    }
    sections.push({
      name: `sheet-${index}`,
      content: [
        `name: ${sheet.name}`,
        `rows: ${sheet.actualRowCount ?? sheet.rowCount}`,
        `columns: ${sheet.columnCount}`,
        ...rows.map((r, i) => `row ${i + 1}: ${r}`),
      ].join("\n"),
    });
    if (sheet.state === "hidden") notes.push(`hidden sheet: ${sheet.name}`);
  });

  return { sections, notes, children: [] };
}
