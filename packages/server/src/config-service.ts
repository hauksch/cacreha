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
    if (!this.#db.sqlite.prepare("SELECT value FROM config WHERE key = 'event_codes'").get()) {
      this.setEventCodes(defaultEventCodeTable.entries);
    }
  }

  setEventCodes(entries: EventCodeEntry[]): void {
    this.#db.sqlite
      .prepare(
        `INSERT INTO config (key, value, updated_at) VALUES ('event_codes', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(entries), new Date().toISOString());
  }

  getEventCodes(): EventCodeTable {
    const row = this.#db.sqlite
      .prepare("SELECT value FROM config WHERE key = 'event_codes'")
      .get() as { value: string } | undefined;
    const entries = row
      ? (JSON.parse(row.value) as EventCodeEntry[])
      : defaultEventCodeTable.entries;
    return new EventCodeTable(entries);
  }

  getRetentionDays(fallback: number): number {
    const row = this.#db.sqlite
      .prepare("SELECT value FROM config WHERE key = 'retention_days'")
      .get() as { value: string } | undefined;
    return row ? Number(JSON.parse(row.value)) : fallback;
  }

  setRetentionDays(days: number): void {
    this.#db.sqlite
      .prepare(
        `INSERT INTO config (key, value, updated_at) VALUES ('retention_days', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(days), new Date().toISOString());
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
