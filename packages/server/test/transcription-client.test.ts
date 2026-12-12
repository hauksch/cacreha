import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TranscriptionSettings } from "../src/config-service.ts";
import { createTranscriptionClient } from "../src/transcription/client.ts";

describe("transcription client", () => {
  let server: Server;
  let baseUrl: string;
  let lastRequest: { url?: string; headers: Record<string, unknown>; body: any } | null = null;
  let responder: (req: { method?: string; url?: string }) => { status: number; body: unknown };

  const baseSettings = (): TranscriptionSettings => ({
    apiStyle: "openai",
    model: "vision-1",
    baseUrl: "",
    apiKeyEnv: "T_KEY",
    promptDefault: "DEFAULT-TASK",
    maxChars: 5000,
  });

  let settings: TranscriptionSettings;
  let env: Record<string, string | undefined>;

  beforeEach(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        lastRequest = {
          url: req.url,
          headers: { ...req.headers },
          body: raw ? JSON.parse(raw) : null,
        };
        const out = responder({ method: req.method, url: req.url });
        res.writeHead(out.status, { "content-type": "application/json" });
        res.end(JSON.stringify(out.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const host = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    // openai-style default expects the API root incl. /v1; anthropic without.
    baseUrl = host;
    settings = { ...baseSettings(), baseUrl: `${host}/v1` };
    env = { T_KEY: "sk-test-123" };
    responder = () => ({
      status: 200,
      body: { choices: [{ message: { content: "HALLO" } }] },
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const makeClient = () =>
    createTranscriptionClient({
      getSettings: async () => settings,
      getEnv: (name) => env[name],
    });

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  it("openai style: data-URI image + bearer auth, text extracted from choices", async () => {
    const result = await makeClient().transcribe({
      docId: "doc-0000",
      image: png,
      mimeType: "image/png",
    });
    expect(result).toEqual({ text: "HALLO", model: "vision-1" });
    expect(lastRequest?.url).toBe("/v1/chat/completions");
    expect(lastRequest?.headers.authorization).toBe("Bearer sk-test-123");
    const content = lastRequest?.body.messages[0].content;
    expect(content[0].text).toBe("DEFAULT-TASK");
    expect(content[1].image_url.url).toBe(`data:image/png;base64,${png.toString("base64")}`);
  });

  it("anthropic style: /v1/messages with base64 image block and x-api-key", async () => {
    settings = { ...settings, apiStyle: "anthropic", baseUrl: baseUrl };
    responder = () => ({
      status: 200,
      body: { content: [{ type: "text", text: "ANTWORT" }] },
    });
    const result = await makeClient().transcribe({
      docId: "doc-0000",
      image: png,
      mimeType: "image/jpeg",
      prompt: "Erfasse den Betrag",
    });
    expect(result.text).toBe("ANTWORT");
    expect(lastRequest?.url).toBe("/v1/messages");
    expect(lastRequest?.headers["x-api-key"]).toBe("sk-test-123");
    expect(lastRequest?.headers["anthropic-version"]).toBe("2023-06-01");
    const content = lastRequest?.body.messages[0].content;
    expect(content[0].type).toBe("image");
    expect(content[0].source).toEqual({
      type: "base64",
      media_type: "image/jpeg",
      data: png.toString("base64"),
    });
    expect(content[1].text).toBe("Erfasse den Betrag");
  });

  it("non-2xx responses become descriptive errors", async () => {
    responder = () => ({ status: 401, body: { error: { message: "bad key" } } });
    await expect(
      makeClient().transcribe({ docId: "doc-0000", image: png, mimeType: "image/png" }),
    ).rejects.toThrow(/401.*bad key/);
  });

  it("settings are read per call — changes apply without recreating the client", async () => {
    const client = makeClient();
    await client.transcribe({ docId: "doc-0000", image: png, mimeType: "image/png" });
    settings = { ...settings, model: "vision-2" };
    responder = () => ({
      status: 200,
      body: { choices: [{ message: { content: "ok" } }] },
    });
    await client.transcribe({ docId: "doc-0000", image: png, mimeType: "image/png" });
    expect(lastRequest?.body.model).toBe("vision-2");
  });

  it("status reports missing model/env without throwing", async () => {
    settings = { ...settings, model: "" };
    expect(await makeClient().status()).toEqual({
      available: false,
      reason: "kein Modell konfiguriert (Verwaltung → Einstellungen)",
    });
    settings = { ...settings, model: "vision-1" };
    env = {};
    expect(await makeClient().status()).toEqual({
      available: false,
      reason: "Umgebungsvariable T_KEY ist nicht gesetzt",
    });
    env = { T_KEY: "x" };
    expect(await makeClient().status()).toEqual({ available: true, model: "vision-1" });
  });
});
