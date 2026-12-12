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
    if (this.getConfig("event_codes") === undefined) {
      this.setEventCodes(defaultEventCodeTable.entries);
    }
  }

  setEventCodes(entries: EventCodeEntry[]): void {
    this.setConfig("event_codes", entries);
  }

  getEventCodes(): EventCodeTable {
    const entries =
      (this.getConfig("event_codes") as EventCodeEntry[] | undefined) ??
      defaultEventCodeTable.entries;
    return new EventCodeTable(entries);
  }

  getRetentionDays(fallback: number): number {
    const stored = this.getConfig("retention_days");
    return stored === undefined ? fallback : Number(stored);
  }

  setRetentionDays(days: number): void {
    this.setConfig("retention_days", days);
  }

  getAiSettings(): AiSettings {
    const stored = (this.getConfig("ai_settings") ?? {}) as Partial<AiSettings>;
    return {
      provider: stored.provider ?? this.#aiFallback.provider,
      model: stored.model ?? this.#aiFallback.model,
      thinkingLevel: stored.thinkingLevel ?? this.#aiFallback.thinkingLevel,
      baseUrls: stored.baseUrls ?? {},
    };
  }

  setAiSettings(patch: Partial<AiSettings>): AiSettings {
    const current = this.getAiSettings();
    const next: AiSettings = {
      provider: patch.provider ?? current.provider,
      model: patch.model ?? current.model,
      thinkingLevel: patch.thinkingLevel ?? current.thinkingLevel,
      baseUrls: patch.baseUrls ?? current.baseUrls,
    };
    this.setConfig("ai_settings", next);
    return next;
  }

  getExportAdapter(): { script: string | null; xsd: string | null; name: string | null } {
    const stored = this.getConfig("export_adapter") as
      | { script?: string | null; xsd?: string | null; name?: string | null }
      | undefined;
    return {
      script: stored?.script ?? null,
      xsd: stored?.xsd ?? null,
      name: stored?.name ?? null,
    };
  }

  setExportAdapter(patch: {
    script?: string | null;
    xsd?: string | null;
    name?: string | null;
  }): void {
    const current = this.getExportAdapter();
    this.setConfig("export_adapter", {
      script: patch.script !== undefined ? patch.script : current.script,
      xsd: patch.xsd !== undefined ? patch.xsd : current.xsd,
      name: patch.name !== undefined ? patch.name : current.name,
    });
  }

  /** Number pattern hints injected into the agent prompt (Verwaltung-editable). */
  getNumberHints(): NumberHints {
    const stored = this.getConfig("number_hints") as Partial<NumberHints> | undefined;
    return {
      casePattern: stored?.casePattern ?? "^\\d{2}\\d{5}111$",
      clientPattern: stored?.clientPattern ?? "^111\\d{7}$",
    };
  }

  setNumberHints(patch: Partial<NumberHints>): NumberHints {
    const current = this.getNumberHints();
    const next: NumberHints = {
      casePattern: patch.casePattern ?? current.casePattern,
      clientPattern: patch.clientPattern ?? current.clientPattern,
    };
    this.setConfig("number_hints", next);
    return next;
  }

  /** AI transcription endpoint (Verwaltung-editable; key stays in the env). */
  getTranscription(): TranscriptionSettings {
    const stored = (this.getConfig("transcription") ?? {}) as Partial<TranscriptionSettings>;
    return {
      apiStyle: stored.apiStyle === "anthropic" ? "anthropic" : "openai",
      model: stored.model ?? "",
      baseUrl: stored.baseUrl ?? "",
      apiKeyEnv: stored.apiKeyEnv ?? "",
      promptDefault: stored.promptDefault ?? DEFAULT_TRANSCRIBE_PROMPT,
      maxChars: stored.maxChars ?? 20_000,
    };
  }

  setTranscription(patch: Partial<TranscriptionSettings>): TranscriptionSettings {
    const current = this.getTranscription();
    const next: TranscriptionSettings = {
      apiStyle: patch.apiStyle ?? current.apiStyle,
      model: patch.model ?? current.model,
      baseUrl: patch.baseUrl ?? current.baseUrl,
      apiKeyEnv: patch.apiKeyEnv ?? current.apiKeyEnv,
      promptDefault: patch.promptDefault ?? current.promptDefault,
      maxChars: patch.maxChars ?? current.maxChars,
    };
    this.setConfig("transcription", next);
    return next;
  }

  /** Extraction tool toggles (both on → the model chooses the path). */
  getExtraction(): ExtractionSettings {
    const stored = (this.getConfig("extraction") ?? {}) as Partial<ExtractionSettings>;
    return { ocr: stored.ocr ?? true, ai: stored.ai ?? false };
  }

  setExtraction(patch: Partial<ExtractionSettings>): ExtractionSettings {
    const current = this.getExtraction();
    const next: ExtractionSettings = {
      ocr: patch.ocr ?? current.ocr,
      ai: patch.ai ?? current.ai,
    };
    this.setConfig("extraction", next);
    return next;
  }

  getConfig(key: string): unknown {
    const row = this.#db.sqlite.prepare("SELECT value FROM config WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row ? (JSON.parse(row.value) as unknown) : undefined;
  }

  setConfig(key: string, value: unknown): void {
    this.#db.sqlite
      .prepare(
        `INSERT INTO config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), new Date().toISOString());
  }
}
