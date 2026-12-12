import type { NumberHints } from "@cch/agent";
import { defaultEventCodeTable, type EventCodeEntry, EventCodeTable } from "@cch/domain";
import type { Db } from "./db.ts";

export interface AiSettings {
  provider: string;
  model: string;
  thinkingLevel: string;
  /** Provider → base URL override; empty = catalog default. */
  baseUrls: Record<string, string>;
}

/** Endpoint for the AI transcription tool — wire style, model, key location. */
export interface TranscriptionSettings {
  /** Wire format of the endpoint: Anthropic Messages or OpenAI Chat Completions. */
  apiStyle: "anthropic" | "openai";
  /** Model id at that endpoint (deployment-specific, never hard-coded). */
  model: string;
  /** API root, e.g. https://api.anthropic.com or https://api.z.ai/api/paas/v4 */
  baseUrl: string;
  /** NAME of the environment variable carrying the API key (key never stored). */
  apiKeyEnv: string;
  /** Default task when the agent does not supply one. */
  promptDefault: string;
  /** Text truncation limit for returned transcriptions. */
  maxChars: number;
}

/** Which extraction paths are registered as agent tools. */
export interface ExtractionSettings {
  /** Local Tesseract OCR (ocr_status/ocr_page). */
  ocr: boolean;
  /** AI transcription via the configured endpoint (transcribe_document). */
  ai: boolean;
}

export const DEFAULT_TRANSCRIBE_PROMPT =
  "Transkribiere den Text dieses Dokuments vollständig, inklusive Kopf- und Fußzeilen. Gib Beträge und Daten genau so wieder, wie sie im Dokument stehen.";

/**
 * Deployment configuration (event codes, AI settings, retention). Stored in
 * the config table as JSON; admin-editable at runtime with env fallbacks.
 * Post-construction init() seeds the default event-code table once.
 */
export class ConfigService {
  readonly #db: Db;
  readonly #aiFallback: Omit<AiSettings, "baseUrls">;

  constructor(
    db: Db,
    aiFallback: Omit<AiSettings, "baseUrls"> = {
      provider: "anthropic",
      model: "",
      thinkingLevel: "medium",
    },
  ) {
    this.#db = db;
    this.#aiFallback = aiFallback;
  }

  async init(): Promise<void> {
    if ((await this.getConfig("event_codes")) === undefined) {
      await this.setEventCodes(defaultEventCodeTable.entries);
    }
  }

  async setEventCodes(entries: EventCodeEntry[]): Promise<void> {
    await this.setConfig("event_codes", entries);
  }

  async getEventCodes(): Promise<EventCodeTable> {
    const entries =
      ((await this.getConfig("event_codes")) as EventCodeEntry[] | undefined) ??
      defaultEventCodeTable.entries;
    return new EventCodeTable(entries);
  }

  async getRetentionDays(fallback: number): Promise<number> {
    const stored = await this.getConfig("retention_days");
    return stored === undefined ? fallback : Number(stored);
  }

  async setRetentionDays(days: number): Promise<void> {
    await this.setConfig("retention_days", days);
  }

  async getAiSettings(): Promise<AiSettings> {
    const stored = ((await this.getConfig("ai_settings")) ?? {}) as Partial<AiSettings>;
    return {
      provider: stored.provider ?? this.#aiFallback.provider,
      model: stored.model ?? this.#aiFallback.model,
      thinkingLevel: stored.thinkingLevel ?? this.#aiFallback.thinkingLevel,
      baseUrls: stored.baseUrls ?? {},
    };
  }

  async setAiSettings(patch: Partial<AiSettings>): Promise<AiSettings> {
    const current = await this.getAiSettings();
    const next: AiSettings = {
      provider: patch.provider ?? current.provider,
      model: patch.model ?? current.model,
      thinkingLevel: patch.thinkingLevel ?? current.thinkingLevel,
      baseUrls: patch.baseUrls ?? current.baseUrls,
    };
    await this.setConfig("ai_settings", next);
    return next;
  }

  async getExportAdapter(): Promise<{
    script: string | null;
    xsd: string | null;
    name: string | null;
  }> {
    const stored = (await this.getConfig("export_adapter")) as
      | { script?: string | null; xsd?: string | null; name?: string | null }
      | undefined;
    return {
      script: stored?.script ?? null,
      xsd: stored?.xsd ?? null,
      name: stored?.name ?? null,
    };
  }

  async setExportAdapter(patch: {
    script?: string | null;
    xsd?: string | null;
    name?: string | null;
  }): Promise<void> {
    const current = await this.getExportAdapter();
    await this.setConfig("export_adapter", {
      script: patch.script !== undefined ? patch.script : current.script,
      xsd: patch.xsd !== undefined ? patch.xsd : current.xsd,
      name: patch.name !== undefined ? patch.name : current.name,
    });
  }

  /** AI transcription endpoint (Verwaltung-editable; key stays in the env). */
  async getTranscription(): Promise<TranscriptionSettings> {
    const stored = ((await this.getConfig("transcription")) ??
      {}) as Partial<TranscriptionSettings>;
    return {
      apiStyle: stored.apiStyle === "anthropic" ? "anthropic" : "openai",
      model: stored.model ?? "",
      baseUrl: stored.baseUrl ?? "",
      apiKeyEnv: stored.apiKeyEnv ?? "",
      promptDefault: stored.promptDefault ?? DEFAULT_TRANSCRIBE_PROMPT,
      maxChars: stored.maxChars ?? 20_000,
    };
  }

  async setTranscription(patch: Partial<TranscriptionSettings>): Promise<TranscriptionSettings> {
    const current = await this.getTranscription();
    const next: TranscriptionSettings = {
      apiStyle: patch.apiStyle ?? current.apiStyle,
      model: patch.model ?? current.model,
      baseUrl: patch.baseUrl ?? current.baseUrl,
      apiKeyEnv: patch.apiKeyEnv ?? current.apiKeyEnv,
      promptDefault: patch.promptDefault ?? current.promptDefault,
      maxChars: patch.maxChars ?? current.maxChars,
    };
    await this.setConfig("transcription", next);
    return next;
  }

  /** Extraction tool toggles (both on → the model chooses the path). */
  async getExtraction(): Promise<ExtractionSettings> {
    const stored = ((await this.getConfig("extraction")) ?? {}) as Partial<ExtractionSettings>;
    return { ocr: stored.ocr ?? true, ai: stored.ai ?? false };
  }

  async setExtraction(patch: Partial<ExtractionSettings>): Promise<ExtractionSettings> {
    const current = await this.getExtraction();
    const next: ExtractionSettings = {
      ocr: patch.ocr ?? current.ocr,
      ai: patch.ai ?? current.ai,
    };
    await this.setConfig("extraction", next);
    return next;
  }

  /** Number pattern hints injected into the agent prompt (Verwaltung-editable). */
  async getNumberHints(): Promise<NumberHints> {
    const stored = (await this.getConfig("number_hints")) as Partial<NumberHints> | undefined;
    return {
      casePattern: stored?.casePattern ?? "^\\d{2}\\d{5}111$",
      clientPattern: stored?.clientPattern ?? "^111\\d{7}$",
    };
  }

  async setNumberHints(patch: Partial<NumberHints>): Promise<NumberHints> {
    const current = await this.getNumberHints();
    const next: NumberHints = {
      casePattern: patch.casePattern ?? current.casePattern,
      clientPattern: patch.clientPattern ?? current.clientPattern,
    };
    await this.setConfig("number_hints", next);
    return next;
  }

  async getConfig(key: string): Promise<unknown> {
    const row = (await this.#db.get("SELECT value FROM config WHERE key = ?", [key])) as
      | { value: string }
      | undefined;
    return row ? (JSON.parse(row.value) as unknown) : undefined;
  }

  async setConfig(key: string, value: unknown): Promise<void> {
    await this.#db.run(
      `INSERT INTO config (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), new Date().toISOString()],
    );
  }
}
