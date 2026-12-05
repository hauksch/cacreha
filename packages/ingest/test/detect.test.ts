import { describe, expect, it } from "vitest";
import { detectType } from "../src/detect.ts";
import { PNG_1PX, SAMPLE_CSV_SEMICOLON, SAMPLE_JSON, SAMPLE_XML } from "./fixtures.ts";

describe("detectType", () => {
  it("detects PDFs by magic bytes regardless of filename", () => {
    expect(detectType(Buffer.from("%PDF-1.7 whatever"), "wrong.txt").type).toBe("pdf");
  });

  it("detects .msg via OLE2 magic plus property streams", () => {
    const data = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0]),
      Buffer.from("junk"),
      Buffer.from("__substg1.0_0037001F"),
    ]);
    expect(detectType(data, "mail.msg").type).toBe("msg");
  });

  it("rejects OLE2 without msg property streams", () => {
    const data = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(100, 1)]);
    const result = detectType(data, "legacy.doc");
    expect(result.type).toBe("unknown");
  });

  it("detects images by magic bytes", () => {
    expect(detectType(PNG_1PX, "scan.png").type).toBe("image");
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.alloc(64)]);
    expect(detectType(jpeg, "scan.jpg").type).toBe("image");
  });

  it("detects RFC 5322 e-mail by header shape", () => {
    const eml = Buffer.from("From: a@b.de\r\nTo: c@d.de\r\nSubject: x\r\n\r\nbody");
    expect(detectType(eml, "no-extension").type).toBe("eml");
  });

  it("uses the filename hint for extension-only text formats", () => {
    const plain = Buffer.from("some plain content without header shape");
    expect(detectType(plain, "letter.eml").type).toBe("eml");
    expect(detectType(plain, "mail.txt").type).toBe("txt");
  });

  it("detects XML and JSON by leading structure", () => {
    expect(detectType(SAMPLE_XML, "data").type).toBe("xml");
    expect(detectType(SAMPLE_JSON, "data").type).toBe("json");
  });

  it("detects CSV by delimiter consistency", () => {
    expect(detectType(SAMPLE_CSV_SEMICOLON, "liste").type).toBe("csv");
  });

  it("classifies binary content as unknown", () => {
    const binary = Buffer.from([0x00, 0x01, 0x02, 0x00, 0x03, 0x00, 0x01]);
    expect(detectType(binary, "blob.bin").type).toBe("unknown");
  });
});
