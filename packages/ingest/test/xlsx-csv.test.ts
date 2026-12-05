import { describe, expect, it } from "vitest";
import { extractCsv } from "../src/extract/csv.ts";
import { extractXlsx } from "../src/extract/xlsx.ts";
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
