import { ingestFiles } from "@cch/ingest";
import { describe, expect, it } from "vitest";
import { makePdf } from "../../ingest/test/fixtures.ts";
import { MAX_TRANSCRIBE_IMAGE_BYTES, transcribeDocumentTool } from "../src/tools/transcribe.ts";
import type { TranscribeClient } from "../src/types.ts";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);

function stubClient(
  result: { text?: string; model?: string } | { fail: string },
  calls: Array<{ mimeType?: string; prompt?: string; imageBytes: number }> = [],
): TranscribeClient {
  return {
    status: async () => ({ available: true, model: "stub-vision" }),
    transcribe: async (input) => {
      calls.push({
        mimeType: input.mimeType,
        prompt: input.prompt,
        imageBytes: input.image.length,
      });
      if ("fail" in result) throw new Error(result.fail);
      return { text: result.text ?? "TRANSCRIBED", model: result.model ?? "stub-vision" };
    },
  };
}

async function exec(
  tool: ReturnType<typeof transcribeDocumentTool>,
  args: Record<string, unknown>,
) {
  const result = await tool.execute("call-1", args as never);
  return result.content.map((c) => ("text" in c ? c.text : "")).join("\n");
}

describe("transcribe_document tool", () => {
  it("sends the image to the client and returns its text with the model header", async () => {
    const bundle = await ingestFiles([{ filename: "scan.png", data: PNG }]);
    const calls: Array<{ mimeType?: string; prompt?: string; imageBytes: number }> = [];
    const tool = transcribeDocumentTool(
      bundle,
      stubClient({ text: "Transkribierter Inhalt" }, calls),
    );
    const out = await exec(tool, { doc_id: "doc-0000" });
    expect(out).toContain("Transkribierter Inhalt");
    expect(out).toContain("stub-vision");
    expect(calls[0]?.mimeType).toBe("image/png");
    expect(calls[0]?.prompt).toBeUndefined();
  });

  it("forwards a custom prompt", async () => {
    const bundle = await ingestFiles([
      { filename: "scan.jpg", data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.alloc(32)]) },
    ]);
    const calls: Array<{ mimeType?: string; prompt?: string; imageBytes: number }> = [];
    const tool = transcribeDocumentTool(bundle, stubClient({}, calls));
    await exec(tool, { doc_id: "doc-0000", prompt: "Erfasse Betrag und Belegnummer" });
    expect(calls[0]?.prompt).toBe("Erfasse Betrag und Belegnummer");
    expect(calls[0]?.mimeType).toBe("image/jpeg");
  });

  it("rejects unknown doc ids and non-image documents", async () => {
    const pdf = await makePdf(["Rechnung"]);
    const bundle = await ingestFiles([
      { filename: "scan.png", data: PNG },
      { filename: "rechnung.pdf", data: pdf },
    ]);
    const tool = transcribeDocumentTool(bundle, stubClient({}));
    await expect(exec(tool, { doc_id: "doc-9999" })).rejects.toThrow(/unknown doc_id/);
    await expect(exec(tool, { doc_id: "doc-0001" })).rejects.toThrow(/Bilddokumente/);
  });

  it("rejects oversized images with an actionable error", async () => {
    const big = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(MAX_TRANSCRIBE_IMAGE_BYTES + 1),
    ]);
    const bundle = await ingestFiles([{ filename: "riesig.png", data: big }]);
    const tool = transcribeDocumentTool(bundle, stubClient({}));
    await expect(exec(tool, { doc_id: "doc-0000" })).rejects.toThrow(/zu groß/);
  });

  it("propagates provider errors as tool feedback", async () => {
    const bundle = await ingestFiles([{ filename: "scan.png", data: PNG }]);
    const tool = transcribeDocumentTool(
      bundle,
      stubClient({ fail: "Modell-Endpoint antwortete 401: bad key" }),
    );
    await expect(exec(tool, { doc_id: "doc-0000" })).rejects.toThrow(/401.*bad key/);
  });
});
