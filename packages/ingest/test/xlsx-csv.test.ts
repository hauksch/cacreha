import { describe, expect, it } from "vitest";
import { extractCsv } from "../src/extract/csv.ts";
import { extractXlsx } from "../src/extract/xlsx.ts";
import { readTabular } from "../src/tabular.ts";
import { makeXlsx, SAMPLE_CSV_SEMICOLON } from "./fixtures.ts";

const OPTIONS = {
  maxDepth: 5,
  maxDocs: 50,
  maxFileBytes: 100 * 1024 * 1024,
  maxTextChars: 200_000,
};

describe("extractXlsx", () => {
  it("lists sheets with dimensions and a sample", async () => {
    const xlsx = await makeXlsx([
      {
        name: "Forderungen",
        rows: [
          ["Belegnr", "Betrag"],
          ["RE-1", "1200,00"],
        ],
      },
      {
        name: "Zahlungen",
        rows: [
          ["Datum", "Betrag"],
          ["05.03.2026", "200,00"],
        ],
      },
    ]);
    const result = await extractXlsx(xlsx);
    expect(result.sections).toHaveLength(2);
    const first = result.sections[0];
    expect(first?.name).toBe("sheet-1");
    expect(first?.content).toContain("name: Forderungen");
    expect(first?.content).toContain("Belegnr | Betrag");
    const second = result.sections[1];
    expect(second?.content).toContain("name: Zahlungen");
  });

  it("reports a non-workbook zip as unsupported", async () => {
    const notXlsx = Buffer.from("PK\x03\x04 definitely not openxml content");
    const result = await extractXlsx(notXlsx);
    expect(result.issues?.[0]?.code).toBe("E-UNSUPPORTED-TYPE");
  });
});

describe("readTabular", () => {
  it("reads every xlsx data row incl. later rows, header excluded", async () => {
    const xlsx = await makeXlsx([
      {
        name: "Forderungen",
        rows: [
          ["Belegnr", "Name", "Betrag"],
          ["RE-1", "Müller", "100"],
          ["RE-2", "Meier", "200"],
          ["RE-3", "Schulze", "300"],
        ],
      },
    ]);
    const data = await readTabular(xlsx, { kind: "xlsx" });
    expect(data.sheetNames).toEqual(["Forderungen"]);
    expect(data.columns).toEqual(["Belegnr", "Name", "Betrag"]);
    expect(data.totalRows).toBe(3);
    expect(data.rows.map((r) => r[0])).toEqual(["RE-1", "RE-2", "RE-3"]);
    // Windowing over data rows (1-based, header excluded).
    const window = await readTabular(xlsx, { kind: "xlsx", start: 2, max: 1 });
    expect(window.rows).toEqual([["RE-2", "Meier", "200"]]);
    expect(window.totalRows).toBe(3);
  });

  it("skips empty xlsx rows in numbering and totals", async () => {
    const xlsx = await makeXlsx([
      {
        name: "T",
        rows: [
          ["A", "B"],
          ["1", "x"],
          ["", ""],
          ["2", "y"],
        ],
      },
    ]);
    const data = await readTabular(xlsx, { kind: "xlsx" });
    expect(data.totalRows).toBe(2);
    expect(data.rows.map((r) => r[0])).toEqual(["1", "2"]);
  });

  it("selects sheets by name and rejects unknown names", async () => {
    const xlsx = await makeXlsx([
      { name: "Forderungen", rows: [["Belegnr"], ["RE-1"]] },
      { name: "Zahlungen", rows: [["Datum"], ["05.03.2026"]] },
    ]);
    const payments = await readTabular(xlsx, { kind: "xlsx", sheet: "Zahlungen" });
    expect(payments.sheet).toBe("Zahlungen");
    expect(payments.rows[0]).toEqual(["05.03.2026"]);
    await expect(readTabular(xlsx, { kind: "xlsx", sheet: "Nope" })).rejects.toThrow(
      /unknown sheet/,
    );
  });

  it("windows csv rows with the same data-row semantics", async () => {
    const data = await readTabular(SAMPLE_CSV_SEMICOLON, { kind: "csv" });
    expect(data.columns).toEqual(["Belegnr", "Datum", "Betrag"]);
    expect(data.totalRows).toBe(2);
    const window = await readTabular(SAMPLE_CSV_SEMICOLON, { kind: "csv", start: 2 });
    expect(window.rows[0]?.[0]).toBe("RE-2026-002");
  });
});

describe("extractCsv", () => {
  it("sniffs the delimiter and reports header + rows", () => {
    const result = extractCsv(SAMPLE_CSV_SEMICOLON, OPTIONS);
    const header = result.sections.find((s) => s.name === "table-header");
    expect(header?.content).toContain('";"');
    expect(header?.content).toContain("columns: 3");
    expect(header?.content).toContain("rows: 2");
    expect(header?.content).toContain("Belegnr | Datum | Betrag");
  });

  it("keeps the normalized table text for windowed reads", () => {
    const result = extractCsv(SAMPLE_CSV_SEMICOLON, OPTIONS);
    const table = result.sections.find((s) => s.name === "table");
    expect(table?.content).toContain("RE-2026-002;15.03.2026;89,90");
  });

  it("reports latin1 input as charset warning but still extracts", () => {
    const latin1 = Buffer.from("Name;Betrag\nMüller;100\n", "latin1");
    const result = extractCsv(latin1, OPTIONS);
    expect(result.issues?.some((i) => i.code === "E-CHARSET-UNDECODABLE")).toBe(true);
    const header = result.sections.find((s) => s.name === "table-header");
    expect(header?.content).toContain("Müller");
  });
});
