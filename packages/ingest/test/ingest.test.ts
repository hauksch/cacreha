import { describe, expect, it } from "vitest";
import { renderSt } from "../src/common.ts";
import { ingestFiles } from "../src/ingest.ts";
import { azCandidates, buildMetadataSet } from "../src/metadata.ts";
import {
  makeEml,
  makePdf,
  makeXlsx,
  PNG_1PX,
  SAMPLE_CSV_SEMICOLON,
  SAMPLE_JSON,
  SAMPLE_XML,
} from "./fixtures.ts";

describe("extractXml / extractJson / extractTxt / extractImage", () => {
  it("summarizes XML structure and keeps raw text", async () => {
    const { extractXml } = await import("../src/extract/xml.ts");
    const result = extractXml(SAMPLE_XML, {
      maxDepth: 5,
      maxDocs: 50,
      maxFileBytes: 100_000_000,
      maxTextChars: 200_000,
    });
    const structure = result.sections.find((s) => s.name === "structure");
    expect(structure?.content).toContain("root: Invoice");
    expect(structure?.content).toContain("InvoiceNumber = RE-2026-041");
  });

  it("reports broken XML as a parse failure", async () => {
    const { extractXml } = await import("../src/extract/xml.ts");
    const result = extractXml(Buffer.from("<not-closed>"), {
      maxDepth: 5,
      maxDocs: 50,
      maxFileBytes: 100_000_000,
      maxTextChars: 1000,
    });
    expect(result.issues?.[0]?.code).toBe("E-PARSE-FAILED");
  });

  it("summarizes JSON shape", async () => {
    const { extractJson } = await import("../src/extract/json.ts");
    const result = extractJson(SAMPLE_JSON, {
      maxDepth: 5,
      maxDocs: 50,
      maxFileBytes: 100_000_000,
      maxTextChars: 100_000,
    });
    const structure = result.sections.find((s) => s.name === "structure");
    expect(structure?.content).toContain("case.debtor.name: string = Max Mustermann");
    expect(structure?.content).toContain("events: array[2]");
  });

  it("normalizes and truncates plain text", async () => {
    const { extractTxt } = await import("../src/extract/txt.ts");
    const result = extractTxt(Buffer.from("eins\r\ntwo\r\n"), {
      maxDepth: 5,
      maxDocs: 50,
      maxFileBytes: 100_000_000,
      maxTextChars: 100_000,
    });
    expect(result.sections[0]?.content).toBe("eins\ntwo");
    const truncated = extractTxt(Buffer.from("x".repeat(500)), {
      maxDepth: 5,
      maxDocs: 50,
      maxFileBytes: 100_000_000,
      maxTextChars: 10,
    });
    expect(truncated.notes.join(" ")).toContain("truncated");
    expect(truncated.sections[0]?.content).toContain("[truncated:");
  });

  it("reads image dimensions and flags needs_ocr", async () => {
    const { extractImage } = await import("../src/extract/image.ts");
    const result = extractImage(PNG_1PX, "scan.png");
    expect(result.sections[0]?.content).toContain("dimensions: 1x1");
    expect(result.issues?.some((i) => i.code === "needs_ocr")).toBe(true);
  });
});

describe("ingestFiles — orchestration", () => {
  it("extracts a mixed set of sources with a manifest", async () => {
    const pdf = await makePdf(["Forderungsaufstellung"]);
    const bundle = await ingestFiles([
      {
        filename: "mail.eml",
        data: makeEml({ subject: "AZ 202618774", body: "Anbei die Rechnung" }),
      },
      { filename: "rechnung.pdf", data: pdf },
      { filename: "liste.csv", data: SAMPLE_CSV_SEMICOLON },
      { filename: "daten.json", data: SAMPLE_JSON },
      { filename: "struktur.xml", data: SAMPLE_XML },
      { filename: "scan.png", data: PNG_1PX },
      { filename: "virus.exe", data: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x00, 0x03]) },
    ]);
    // Not every part could be extracted (the .exe is unsupported) ⇒ partial_ok,
    // but the other six documents are unaffected.
    expect(bundle.report.status).toBe("partial_ok");
    expect(bundle.docs).toHaveLength(6);
    const exe = bundle.manifest.find((m) => m.filename === "virus.exe");
    expect(exe?.status).toBe("unsupported");
    expect(exe?.detail).toBe("E-UNSUPPORTED-TYPE");
  });

  it("recurses deep: eml → eml → pdf", async () => {
    const leaf = await makePdf(["Tiefste Ebene"]);
    const inner = makeEml({
      subject: "weitergeleitet",
      body: "s.u.",
      attachments: [{ filename: "tief.pdf", contentType: "application/pdf", data: leaf }],
    });
    const outer = makeEml({
      subject: "Fwd: weitergeleitet",
      body: "s.u.",
      attachments: [{ filename: "weiterleitung.eml", contentType: "message/rfc822", data: inner }],
    });
    const bundle = await ingestFiles([{ filename: "mail.eml", data: outer }]);
    expect(bundle.docs.map((d) => `${d.docId}:${d.type}:${d.filename}`)).toEqual([
      "doc-0000:eml:mail.eml",
      "doc-0000.0001:eml:weiterleitung.eml",
      "doc-0000.0001.0001:pdf:tief.pdf",
    ]);
    const root = bundle.manifest.find((m) => m.docId === "doc-0000");
    expect(root?.children).toEqual(["doc-0000.0001"]);
  });

  it("enforces the document cap", async () => {
    const pdf = await makePdf(["x"]);
    const eml = makeEml({
      subject: "viele Anhänge",
      body: "m",
      attachments: [
        { filename: "a.pdf", contentType: "application/pdf", data: pdf },
        { filename: "b.pdf", contentType: "application/pdf", data: pdf },
        { filename: "c.pdf", contentType: "application/pdf", data: pdf },
      ],
    });
    const bundle = await ingestFiles([{ filename: "mail.eml", data: eml }], { maxDocs: 2 });
    expect(bundle.report.status).toBe("partial_ok");
    expect(bundle.report.errors.some((e) => e.code === "E-DOC-LIMIT")).toBe(true);
  });

  it("marks needs_ocr warnings without failing the run", async () => {
    const bundle = await ingestFiles([{ filename: "scan.png", data: PNG_1PX }]);
    expect(bundle.report.status).toBe("ok");
    expect(bundle.report.warnings.some((w) => w.code === "needs_ocr")).toBe(true);
  });

  it("is deterministic: same input ⇒ identical bundle", async () => {
    const pdf = await makePdf(["Determinismus"]);
    const sources = [
      {
        filename: "mail.eml",
        data: makeEml({
          subject: "AZ 202618774",
          body: "b",
          attachments: [{ filename: "a.pdf", contentType: "application/pdf", data: pdf }],
        }),
      },
      { filename: "liste.csv", data: SAMPLE_CSV_SEMICOLON },
    ];
    const a = await ingestFiles(sources);
    const b = await ingestFiles(sources);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("renders a readable ST envelope", async () => {
    const bundle = await ingestFiles([{ filename: "liste.csv", data: SAMPLE_CSV_SEMICOLON }]);
    const st = renderSt(bundle.docs[0]!);
    expect(st).toContain("doc-id:  doc-0000");
    expect(st).toContain("file:    liste.csv");
    expect(st).toContain("[section: table-header]");
    expect(st).toContain("[section: table]");
    expect(st.endsWith("======================================================")).toBe(true);
  });
});

describe("metadata set", () => {
  it("contains the manifest table, doc summaries and AZ candidates", async () => {
    const pdf = await makePdf(["Az. 202618774 Zahlungsaufforderung"]);
    const bundle = await ingestFiles([
      {
        filename: "mail.eml",
        data: makeEml({ subject: "AZ 202618774 Zahlungsaufforderung", body: "Bitte zahlen" }),
      },
      { filename: "rechnung.pdf", data: pdf },
    ]);
    const metadata = buildMetadataSet(bundle);
    expect(metadata).toContain("## Documents (2 extracted");
    expect(metadata).toContain("| doc-0000 | mail.eml | eml |");
    expect(metadata).toContain("### doc-0001 (rechnung.pdf, pdf, 1 page(s))");
    expect(metadata).toContain("202618774");
    expect(azCandidates(bundle)).toContain("202618774");
  });

  it("reports ingest errors in the metadata set", async () => {
    const bundle = await ingestFiles([
      { filename: "virus.exe", data: Buffer.from([0x4d, 0x5a, 0x90, 0x00]) },
    ]);
    const metadata = buildMetadataSet(bundle);
    expect(metadata).toContain("unsupported (E-UNSUPPORTED-TYPE)");
    expect(metadata).toContain("run status: failed");
  });

  it("xlsx summary appears in the metadata set", async () => {
    const xlsx = await makeXlsx([{ name: "Forderungen", rows: [["Belegnr", "Betrag"]] }]);
    const bundle = await ingestFiles([{ filename: "forderungen.xlsx", data: xlsx }]);
    const metadata = buildMetadataSet(bundle);
    expect(metadata).toContain("forderungen.xlsx");
    expect(metadata).toContain("1 sheet(s)");
  });
});
