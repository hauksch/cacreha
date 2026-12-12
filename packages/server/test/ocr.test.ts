import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makePdf } from "../../ingest/test/fixtures.ts";
import { Db } from "../src/db.ts";
import { ServerOcrProvider } from "../src/ocr/provider.ts";

const tempDirs: string[] = [];

async function makeProvider(langDir?: string): Promise<ServerOcrProvider> {
  const dataDir = mkdtempSync(path.join(tmpdir(), "cch-ocr-"));
  tempDirs.push(dataDir);
  const db = new Db(dataDir);
  await db.ready();
  return new ServerOcrProvider({ db, dataDir, langDir, langs: "deu+eng", concurrency: 2 });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function isAvailable(provider: ServerOcrProvider): Promise<boolean> {
  const status = await provider.status();
  return status.available;
}

describe("ServerOcrProvider", () => {
  it("reports availability when language data is bundled", async () => {
    const provider = await makeProvider();
    const status = await provider.status();
    expect(status.available).toBe(true);
    if (status.available) expect(status.engine).toContain("deu+eng");
  });

  it("reports unavailable with a reason when language data is not resolvable", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "cch-ocr-empty-"));
    const db = new Db(dataDir);
    await db.ready();
    // „xyz“ is not an installable language package → nothing can be prepared.
    const provider = new ServerOcrProvider({ db, dataDir, langs: "xyz", concurrency: 1 });
    const status = await provider.status();
    expect(status.available).toBe(false);
    if (!status.available) expect(status.reason).toContain("language data");
  });

  it("recognizes rendered PDF text end-to-end and caches the result", async () => {
    const provider = await makeProvider();
    const pdf = await makePdf(["Mandant 4711", "Rechnung RE-2026-041", "Betrag 1200,00 EUR"]);

    const first = await provider.ocrPdfPage("doc-x", 1, pdf);
    expect(first).not.toBeNull();
    expect(first!.text.length).toBeGreaterThan(10);
    const normalized = first!.text.replace(/\s+/g, "");
    expect(normalized).toContain("4711");
    expect(normalized).toContain("1200");
    expect(normalized.toUpperCase()).toContain("RE-2026-041");

    // Cache hit: identical input returns the identical result, counted as hit.
    const second = await provider.ocrPdfPage("doc-x", 1, pdf);
    expect(second).toEqual(first);
    const stats = provider.stats();
    expect(stats.misses).toBe(1);
    expect(stats.hits).toBe(1);
  }, 120_000);

  it("different documents are cached independently (miss both times)", async () => {
    const provider = await makeProvider();
    const a = await makePdf(["Dokument A 111"]);
    const b = await makePdf(["Dokument B 222"]);
    await provider.ocrPdfPage("doc-a", 1, a);
    await provider.ocrPdfPage("doc-b", 1, b);
    const stats = provider.stats();
    expect(stats.misses).toBe(2);
    expect(stats.hits).toBe(0);
  }, 120_000);

  it("recognizes image buffers directly", async () => {
    const provider = await makeProvider();
    const { PNG_1PX } = await import("../../ingest/test/fixtures.ts");
    // A 1px image yields (near-)empty text but must not crash.
    const result = await provider.ocrImage("doc-img", 1, PNG_1PX, "image/png");
    expect(typeof result.text).toBe("string");
  }, 120_000);
});
