import { defaultRuleContext, EventCodeTable } from "@cch/domain";
import { describe, expect, it } from "vitest";
import { ingestFiles } from "../../ingest/src/index.ts";
import { makeEml, makePdf, makeXlsx, SAMPLE_CSV_SEMICOLON } from "../../ingest/test/fixtures.ts";
import { listDocumentsTool, readDocumentTool, searchTextTool } from "../src/tools/documents.ts";
import { listSheetsTool, readTableTool } from "../src/tools/tables.ts";

async function testBundle() {
  const pdf = await makePdf(["Mandant 4711", "Hauptforderung 1200,00 EUR", "Az. 202618774"]);
  const eml = makeEml({
    subject: "Zahlungsremember AZ 202618774",
    body: "Bitte begleichen Sie den offenen Betrag. Bankrücklastkosten sind bereits entstanden.",
    attachments: [{ filename: "rechnung.pdf", contentType: "application/pdf", data: pdf }],
  });
  return ingestFiles([
    { filename: "mail.eml", data: eml },
    { filename: "liste.csv", data: SAMPLE_CSV_SEMICOLON },
  ]);
}

async function exec(
  // biome-ignore lint/suspicious/noExplicitAny: test helper over the heterogeneous tool union
  tool: any,
  args: Record<string, unknown>,
): Promise<string> {
  const result = await tool.execute("call-1", args);
  return (result.content as Array<{ type: string; text?: string }>)
    .map((c) => c.text ?? "")
    .join("\n");
}

describe("document tools", () => {
  it("list_documents shows the manifest incl. sections", async () => {
    const bundle = await testBundle();
    const out = await exec(listDocumentsTool(bundle), {});
    expect(out).toContain("doc-0000 | mail.eml | eml");
    expect(out).toContain("doc-0000.0001 | rechnung.pdf | pdf");
    expect(out).toContain("doc-0001 | liste.csv | csv");
    expect(out).toContain("sections: headers,body");
  });

  it("read_document serves sections and truncates explicitly", async () => {
    const bundle = await testBundle();
    const tool = readDocumentTool(bundle);
    const headers = await exec(tool, { doc_id: "doc-0000", section: "headers" });
    expect(headers).toContain("AZ 202618774");
    const truncated = await exec(tool, { doc_id: "doc-0000", section: "headers", max_chars: 10 });
    expect(truncated).toContain("[truncated:");
    await expect(exec(tool, { doc_id: "doc-9999" })).rejects.toThrow(/unknown doc_id/);
    await expect(exec(tool, { doc_id: "doc-0000", section: "nope" })).rejects.toThrow(
      /unknown section/,
    );
  });

  it("search_text finds hits with provenance", async () => {
    const bundle = await testBundle();
    const out = await exec(searchTextTool(bundle), { query: "202618774" });
    expect(out).toMatch(/doc-0000\.0001:page-0001:\d+: .*Az\. 202618774/);
    const bodyHit = await exec(searchTextTool(bundle), {
      query: "Bankr[uü]cklastkosten",
      regex: true,
      doc_id: "doc-0000",
    });
    expect(bodyHit).toContain("doc-0000:body:");
  });

  it("search_text tolerates PCRE-style inline flags", async () => {
    const bundle = await testBundle();
    // Models habitually emit (?i) — dropped instead of erroring.
    const out = await exec(searchTextTool(bundle), {
      query: "(?i)(mandant|az)",
      regex: true,
    });
    expect(out).not.toContain("invalid regex");
    expect(out).toMatch(/Treffer/);
  });
});

describe("table tools", () => {
  it("list_sheets surfaces the csv table header", async () => {
    const bundle = await testBundle();
    const out = await exec(listSheetsTool(bundle), { doc_id: "doc-0001" });
    expect(out).toContain('delimiter: ";"');
    expect(out).toContain("Belegnr | Datum | Betrag");
  });

  it("read_table windows rows", async () => {
    const bundle = await testBundle();
    const tool = readTableTool(bundle);
    const out = await exec(tool, { doc_id: "doc-0001", start_row: 1, max_rows: 1 });
    expect(out).toContain("header: Belegnr | Datum | Betrag");
    expect(out).toContain("1: RE-2026-001");
    expect(out).not.toContain("RE-2026-002");
    const rest = await exec(tool, { doc_id: "doc-0001", start_row: 2 });
    expect(rest).toContain("2: RE-2026-002");
    await expect(exec(tool, { doc_id: "doc-0000" })).rejects.toThrow(/not tabular/);
  });

  it("read_table serves every xlsx row from the raw bytes", async () => {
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
    const bundle = await ingestFiles([{ filename: "liste.xlsx", data: xlsx }]);
    const out = await exec(readTableTool(bundle), {
      doc_id: "doc-0000",
      sheet: "Forderungen",
    });
    expect(out).toContain("header: Belegnr | Name | Betrag");
    expect(out).toContain("1: RE-1 | Müller | 100");
    expect(out).toContain("3: RE-3 | Schulze | 300");
    expect(out).not.toContain("not shown");
    const windowed = await exec(readTableTool(bundle), {
      doc_id: "doc-0000",
      start_row: 2,
      max_rows: 1,
    });
    expect(windowed).toContain("2: RE-2 | Meier | 200");
    expect(windowed).toContain("[rows 3..3 not shown");
    await expect(
      exec(readTableTool(bundle), { doc_id: "doc-0000", sheet: "Nope" }),
    ).rejects.toThrow(/unknown sheet/);
  });
});

describe("rule context over tools", () => {
  it("default rule context uses the default code table", () => {
    const ctx = defaultRuleContext();
    expect(ctx.eventCodes.lookup("H05")?.label).toBe("05 - Dienstleistungsvertrag");
    const custom = defaultRuleContext(
      new EventCodeTable([{ code: "H77", label: "X", category: "principal", sign: "positive" }]),
    );
    expect(custom.eventCodes.lookup("H05")).toBeUndefined();
  });
});
