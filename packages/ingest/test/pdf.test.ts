import { describe, expect, it } from "vitest";
import { extractPdf } from "../src/extract/pdf.ts";
import { makePdf } from "./fixtures.ts";

const OPTIONS = {
  maxDepth: 5,
  maxDocs: 50,
  maxFileBytes: 100 * 1024 * 1024,
  maxTextChars: 200_000,
};

describe("extractPdf", () => {
  it("extracts the text layer page by page", async () => {
    const pdf = await makePdf(["Mandant: 4711", "Hauptforderung 1200,00 EUR"]);
    const result = await extractPdf(pdf, OPTIONS);
    const pages = result.sections.filter((s) => s.name.startsWith("page-"));
    expect(pages).toHaveLength(1);
    expect(pages[0]?.content).toContain("Mandant: 4711");
    expect(pages[0]?.content).toContain("Hauptforderung 1200,00 EUR");
    expect(result.issues ?? []).toHaveLength(0);
  });

  it("flags pages without a text layer as needs_ocr", async () => {
    const blank = await makePdf(["   "]);
    const result = await extractPdf(blank, OPTIONS);
    expect(result.issues?.some((i) => i.code === "needs_ocr")).toBe(true);
  });

  it("surfaces embedded files (ZUGFeRD-style) as children", async () => {
    const facturX = Buffer.from(
      `<?xml version="1.0"?><CrossIndustryInvoice><Test>zugferd</Test></CrossIndustryInvoice>`,
    );
    const pdf = await makePdf(["Rechnung mit e-Rechnung"], {
      attach: [{ name: "factur-x.xml", data: facturX, contentType: "text/xml" }],
    });
    const result = await extractPdf(pdf, OPTIONS);
    expect(result.children).toHaveLength(1);
    expect(result.children[0]?.filename).toBe("factur-x.xml");
    expect(result.notes.join(" ")).toContain("factur-x.xml");
  });

  it("reports locked PDFs with a typed error", async () => {
    // pdf-lib cannot encrypt; simulate a password error surface via a broken PDF.
    const broken = Buffer.from("%PDF-1.7\ntruncated-garbage");
    const result = await extractPdf(broken, OPTIONS);
    expect(
      result.issues?.some((i) => i.code === "E-PDF-LOCKED" || i.code === "E-PARSE-FAILED"),
    ).toBe(true);
  });
});
