import type { TranscribeClient } from "@cch/agent";
import type { TranscriptionSettings } from "../config-service.ts";

/**
 * Outbound client for the AI transcription tool. Speaks both Anthropic
 * Messages and OpenAI Chat Completions wire formats — the deployment picks a
 * style + model + base URL in the Verwaltung; the API key lives in an
 * environment variable (referenced by name, never stored or logged).
 * Settings are read per call, so Verwaltung changes apply immediately.
 */

const REQUEST_TIMEOUT_MS = 90_000;
const DEFAULT_BASE_URL: Record<TranscriptionSettings["apiStyle"], string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
};

export interface TranscriptionDeps {
  getSettings: () => Promise<TranscriptionSettings>;
  /** Env lookup, injectable for tests. */
  getEnv?: (name: string) => string | undefined;
}

/** Resolves availability without throwing — used by the agent's status tool. */
async function availability(
  deps: TranscriptionDeps,
): Promise<{ available: true; model: string } | { available: false; reason: string }> {
  const s = await deps.getSettings();
  if (!s.model)
    return { available: false, reason: "kein Modell konfiguriert (Verwaltung → Einstellungen)" };
  if (!s.apiKeyEnv)
    return { available: false, reason: "keine API-Key-Umgebungsvariable konfiguriert" };
  if (!deps.getEnv?.(s.apiKeyEnv)) {
    return { available: false, reason: `Umgebungsvariable ${s.apiKeyEnv} ist nicht gesetzt` };
  }
  return { available: true, model: s.model };
}

async function request(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; body: unknown; raw: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const raw = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    return { ok: response.ok, status: response.status, body, raw };
  } finally {
    clearTimeout(timer);
  }
}

function textFromAnthropic(body: unknown): string {
  const b = body as { content?: Array<{ type: string; text?: string }> } | null;
  const text = (b?.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("\n")
    .trim();
  if (!text) throw new Error("Antwort des Modells enthielt keinen Text");
  return text;
}

function textFromOpenAi(body: unknown): string {
  const b = body as { choices?: Array<{ message?: { content?: string | null } }> } | null;
  const text = b?.choices?.[0]?.message?.content?.trim() ?? "";
  if (!text) throw new Error("Antwort des Modells enthielt keinen Text");
  return text;
}

function errorFrom(status: number, body: unknown, raw: string): Error {
  const b = body as { error?: { message?: string } | string; message?: string } | null;
  const detail =
    (typeof b?.error === "string" ? b.error : b?.error?.message) ?? b?.message ?? raw.slice(0, 300);
  return new Error(`Modell-Endpoint antwortete ${status}: ${detail}`);
}

export function createTranscriptionClient(deps: TranscriptionDeps): TranscribeClient {
  const env = deps.getEnv ?? ((name: string) => process.env[name]);
  return {
    async status() {
      return availability(deps);
    },

    async transcribe({ image, mimeType, prompt }) {
      const s = await deps.getSettings();
      const ready = await availability(deps);
      if (!ready.available) throw new Error(`KI-Transkription nicht verfügbar: ${ready.reason}`);
      const apiKey = env(s.apiKeyEnv)!;
      const task = prompt?.trim() || s.promptDefault;
      const base = (s.baseUrl || DEFAULT_BASE_URL[s.apiStyle]).replace(/\/+$/, "");
      const maxTokens = Math.max(1024, Math.min(16_384, Math.round(s.maxChars / 2)));

      let response: { ok: boolean; status: number; body: unknown; raw: string };
      if (s.apiStyle === "anthropic") {
        response = await request(
          `${base}/v1/messages`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-api-key": apiKey,
              "anthropic-version": "2023-06-01",
            },
            body: JSON.stringify({
              model: s.model,
              max_tokens: maxTokens,
              messages: [
                {
                  role: "user",
                  content: [
                    {
                      type: "image",
                      source: {
                        type: "base64",
                        media_type: mimeType,
                        data: image.toString("base64"),
                      },
                    },
                    { type: "text", text: task },
                  ],
                },
              ],
            }),
          },
          REQUEST_TIMEOUT_MS,
        );
        if (!response.ok) throw errorFrom(response.status, response.body, response.raw);
        return { text: textFromAnthropic(response.body).slice(0, s.maxChars), model: s.model };
      }

      response = await request(
        `${base}/chat/completions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: s.model,
            max_tokens: maxTokens,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: task },
                  {
                    type: "image_url",
                    image_url: { url: `data:${mimeType};base64,${image.toString("base64")}` },
                  },
                ],
              },
            ],
          }),
        },
        REQUEST_TIMEOUT_MS,
      );
      if (!response.ok) throw errorFrom(response.status, response.body, response.raw);
      return { text: textFromOpenAi(response.body).slice(0, s.maxChars), model: s.model };
    },
  };
}
