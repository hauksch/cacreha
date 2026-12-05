import { describe, expect, it } from "vitest";
import { extractEml } from "../src/extract/eml.ts";
import { extractMsgFromReader, fieldsFromMsgData, type MsgReaderLike } from "../src/extract/msg.ts";
import { makeEml, makeNestedEml, makePdf } from "./fixtures.ts";

const OPTIONS = {
  maxDepth: 5,
  maxDocs: 50,
  maxFileBytes: 100 * 1024 * 1024,
  maxTextChars: 200_000,
};

describe("extractEml", () => {
  it("surfaces headers and body", async () => {
    const eml = makeEml({
      subject: "AZ 202618774 Rechnung",
      body: "Sehr geehrte Damen und Herren",
    });
    const result = await extractEml(eml, OPTIONS);
    const headers = result.sections.find((s) => s.name === "headers");
    expect(headers?.content).toContain("Subject: AZ 202618774 Rechnung");
    expect(headers?.content).toContain("anke@example.de");
    expect(headers?.content).toContain("claims@example.com");
    const body = result.sections.find((s) => s.name === "body");
    expect(body?.content).toContain("Sehr geehrte Damen und Herren");
    expect(result.children).toHaveLength(0);
  });

  it("lists attachments as children", async () => {
    const pdf = await makePdf(["Rechnung 4711"]);
    const eml = makeEml({
      subject: "Rechnung",
      body: "siehe Anhang",
      attachments: [{ filename: "rechnung.pdf", contentType: "application/pdf", data: pdf }],
    });
    const result = await extractEml(eml, OPTIONS);
    expect(result.children).toHaveLength(1);
    expect(result.children[0]?.filename).toBe("rechnung.pdf");
  });

  it("recurses into nested message/rfc822 via ingestFiles", async () => {
    const { ingestFiles } = await import("../src/ingest.ts");
    const inner = makeEml({ subject: "innere Mail", body: "Inneninhalt" });
    const outer = makeNestedEml(inner);
    const bundle = await ingestFiles([{ filename: "mail.eml", data: outer }], OPTIONS);
    expect(bundle.docs).toHaveLength(2);
    expect(bundle.manifest.map((m) => m.docId)).toEqual(["doc-0000", "doc-0000.0001"]);
    const innerDoc = bundle.docs.find((d) => d.docId === "doc-0000.0001");
    expect(innerDoc?.type).toBe("eml");
    const headers = innerDoc?.sections.find((s) => s.name === "headers");
    expect(headers?.content).toContain("innere Mail");
  });
});

describe("extractMsg (reader injected — real .msg fixtures pending)", () => {
  it("maps fields and attachment content", () => {
    const fake: MsgReaderLike = {
      getFileData: () => ({
        subject: "Anfrage 202618774",
        senderName: "Max Mustermann",
        recipients: [{ name: "Inkasso Team", email: "team@inkasso.de" }],
        clientSubmitTime: new Date("2026-03-01T10:00:00Z"),
        body: "Bitte um Rückmeldung",
        attachments: [{ fileName: "anhang.pdf", number: 0 }],
      }),
      getAttachment: () => ({ content: Buffer.from("%PDF-fake") }),
    };
    const extracted = extractMsgFromReader(fake, OPTIONS);
    const headers = extracted.sections.find((s) => s.name === "headers");
    expect(headers?.content).toContain("Anfrage 202618774");
    expect(headers?.content).toContain("Max Mustermann");
    expect(headers?.content).toContain("Inkasso Team");
    expect(extracted.children).toHaveLength(1);
    expect(extracted.children[0]?.filename).toBe("anhang.pdf");
  });

  it("fieldsFromMsgData tolerates missing fields", () => {
    const fields = fieldsFromMsgData({});
    expect(fields.subject).toBe("");
    expect(fields.attachments).toEqual([]);
  });
});
