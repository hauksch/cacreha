import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { placeholderXmlAdapter } from "@cch/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makePdf } from "../../ingest/test/fixtures.ts";
import { ConfigService } from "../src/config-service.ts";
import { Db } from "../src/db.ts";
import { compileScript, runConversionScript, validateAgainstXsd } from "../src/export-adapter.ts";
import { ExportService } from "../src/export-service.ts";
import { conversionTestSuite } from "../src/export-testsuite.ts";
import { ItemService } from "../src/item-service.ts";
import { validateEventCodes } from "../src/routes/admin-routes.ts";
import { FileStore } from "../src/storage.ts";

const SIMPLE_SCRIPT = `
function convert(iff) {
  const esc = helpers.xmlEscape;
  const cases = iff.cases.map((c, i) => {
    const main = c.debtors.length > 1 ? helpers.sgDebtor(c.debtors) : c.debtors[0];
    const debtorXml = main
      ? \`<debtor persontype="\${main.persontype}" name1="\${esc(main.name.name1)}"/>\`
      : "";
    const existing = c.existing_case_number
      ? \`<existingCaseNumber>\${esc(c.existing_case_number)}</existingCaseNumber>\`
      : "";
    const events = c.events
      .map((ev) => \`<event code="\${ev.code}" amount="\${ev.amount.toFixed(2)}"/>\`)
      .join("");
    return \`<case index="\${i + 1}"><client clientNo="\${esc(c.clientno)}"/>\${existing}\${debtorXml}<events>\${events}</events></case>\`;
  });
  return \`<?xml version="1.0"?><caseExport version="1.0">\${cases.join("")}</caseExport>\`;
}
`;

const SIMPLE_XSD = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <xs:element name="caseExport">
    <xs:complexType>
      <xs:sequence>
        <xs:element name="case" maxOccurs="unbounded">
          <xs:complexType>
            <xs:sequence>
              <xs:element name="client">
                <xs:complexType><xs:attribute name="clientNo" type="xs:string" use="required"/></xs:complexType>
              </xs:element>
              <xs:element name="existingCaseNumber" minOccurs="0" type="xs:string"/>
              <xs:element name="debtor" minOccurs="0">
                <xs:complexType>
                  <xs:attribute name="persontype" type="xs:string" use="required"/>
                  <xs:attribute name="name1" type="xs:string" use="required"/>
                </xs:complexType>
              </xs:element>
              <xs:element name="events">
                <xs:complexType>
                  <xs:sequence>
                    <xs:element name="event" maxOccurs="unbounded">
                      <xs:complexType>
                        <xs:attribute name="code" type="xs:string" use="required"/>
                        <xs:attribute name="amount" type="xs:string" use="required"/>
                      </xs:complexType>
                    </xs:element>
                  </xs:sequence>
                </xs:complexType>
              </xs:element>
            </xs:sequence>
            <xs:attribute name="index" type="xs:string" use="required"/>
          </xs:complexType>
        </xs:element>
      </xs:sequence>
      <xs:attribute name="version" type="xs:string" use="required"/>
    </xs:complexType>
  </xs:element>
</xs:schema>`;

describe("conversion script sandbox", () => {
  it("runs convert over every suite sample and produces XML", () => {
    for (const sample of conversionTestSuite()) {
      const run = runConversionScript(SIMPLE_SCRIPT, sample.iff);
      expect(run.files[0]?.content).toContain("<caseExport");
      expect(run.files[0]?.name).toBe(`${sample.iff.work_item_id}.xml`);
    }
  });

  it("provides the deterministic SG debtor helper", () => {
    const schuldnermeinschaft = conversionTestSuite().find(
      (s) => s.name === "schuldnermeinschaft",
    )!;
    const run = runConversionScript(SIMPLE_SCRIPT, schuldnermeinschaft.iff);
    expect(run.files[0]?.content).toContain('name1="SG Müller + Müller-Brandenburger"');
  });

  it("collects console logs and rejects scripts without convert", () => {
    const logScript = `console.log("hallo", { a: 1 });\n${SIMPLE_SCRIPT}`;
    const run = runConversionScript(logScript, conversionTestSuite()[0]!.iff);
    expect(run.logs[0]).toContain("hallo");
    expect(() => runConversionScript("function other() {}", conversionTestSuite()[0]!.iff)).toThrow(
      /convert/,
    );
  });

  it("times out endless loops instead of hanging", { timeout: 12_000 }, () => {
    const endless = "function convert() { while (true) {} }";
    expect(() => runConversionScript(endless, conversionTestSuite()[0]!.iff)).toThrow();
  });

  it("compileScript rejects syntax errors", () => {
    compileScript(SIMPLE_SCRIPT); // ok
    expect(() => compileScript("function convert( {")).toThrow();
  });
});

describe("xsd validation", () => {
  it("accepts conforming output and reports precise schema errors", () => {
    const sample = conversionTestSuite()[0]!.iff;
    const xml = runConversionScript(SIMPLE_SCRIPT, sample).files[0]!.content;
    expect(validateAgainstXsd(xml, SIMPLE_XSD)).toMatchObject({ valid: true, errors: [] });

    const broken = xml.replace('clientNo="4711"', "");
    const check = validateAgainstXsd(broken, SIMPLE_XSD);
    expect(check.valid).toBe(false);
    expect(check.errors[0]).toMatch(/clientNo/);
  });

  it("reports a broken schema itself", () => {
    const check = validateAgainstXsd(
      "<a/>",
      "<xs:schema xmlns:xs='http://www.w3.org/2001/XMLSchema'>",
    );
    expect(check.schemaOk).toBe(false);
    expect(check.errors[0]).toContain("XSD");
  });
});

describe("event code validation", () => {
  const valid = [
    { code: "H05", label: "05 - Dienstleistungsvertrag", category: "principal", sign: "positive" },
    { code: "K01", label: "Auskunftskosten", category: "cost", sign: "positive" },
    { code: "Z02", label: "Gutschrift", category: "payment_credit", sign: "negative" },
  ];
  it("accepts a consistent table", () => {
    expect(validateEventCodes(valid)).toEqual([]);
  });
  it("rejects wrong prefixes, signs and duplicates", () => {
    const problems = validateEventCodes([
      ...valid,
      { code: "H99", label: "x", category: "cost", sign: "positive" },
      { code: "K02", label: "y", category: "cost", sign: "negative" },
      { code: "Z02", label: "z", category: "payment_credit", sign: "positive" },
      { code: "XYZ", label: "w", category: "cost", sign: "positive" },
    ]);
    expect(problems.join(" ")).toMatch(/passt nicht zum Präfix/);
    expect(problems.join(" ")).toMatch(/dürfen negativ/);
    expect(problems.join(" ")).toMatch(/doppelt/);
    expect(problems.join(" ")).toMatch(/Muster/);
  });
});

describe("export service with scripted adapter", () => {
  let dataDir: string;
  let db: Db;
  let items: ItemService;
  let config: ConfigService;
  let exporter: ExportService;
  let itemId: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "cch-export-adapter-"));
    db = new Db(dataDir);
    await db.ready();
    const store = new FileStore(dataDir, db);
    items = new ItemService(db, store);
    config = new ConfigService(db);
    await config.init();
    exporter = new ExportService(db, items, config);
    const pdf = await makePdf(["Rechnung RE-2026-901 Mandant 4711"]);
    const item = await items.createItem({
      title: "Adapter-Test",
      sources: [{ filename: "rechnung.pdf", data: pdf }],
      createdBy: "tester",
      source: "upload",
      autoAssignUserId: null,
    });
    itemId = item.id;
    await db.run(
      "INSERT INTO iff_submissions (id, work_item_id, run_id, iff_json, rule_json, accepted, status, created_at) VALUES ('sub_x', ?, 'run_x', ?, '{}', 1, 'signed_off', ?)",
      [itemId, JSON.stringify(conversionTestSuite()[0]!.iff), new Date().toISOString()],
    );
    await items.setStatus(itemId, "ready_for_export");
  });

  it("uses the stored script as the active adapter", async () => {
    expect((await exporter.activeAdapter()).id).toBe("placeholder-xml");
    await config.setExportAdapter({ script: SIMPLE_SCRIPT, name: "Fachanwendung v12" });
    expect((await exporter.activeAdapter()).id).toBe("Fachanwendung v12");
    const iff = conversionTestSuite()[0]!.iff;
    const files = (await exporter.activeAdapter()).serialize(iff).files;
    expect(files[0]?.content).toContain("<caseExport");
  });

  it("keeps the rule machine in front of the script", async () => {
    await config.setExportAdapter({ script: SIMPLE_SCRIPT });
    const bad = conversionTestSuite()[0]!.iff;
    bad.cases[0]!.events[0]!.amount = -1200; // negative principal
    const check = (await exporter.activeAdapter()).check(bad);
    expect(check.ok).toBe(false);
    expect(check.violations.some((v) => v.rule_id === "R-PRINCIPAL-POSITIVE")).toBe(true);
    expect(placeholderXmlAdapter.id).toBe("placeholder-xml");
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });
});
