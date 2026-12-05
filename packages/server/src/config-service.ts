import { defaultEventCodeTable, type EventCodeEntry, EventCodeTable } from "@cch/domain";
import type { Db } from "./db.ts";

/**
 * Deployment configuration tables (event codes, client settings). Stored in
 * the config table as JSON; admin-editable.
 */
export class ConfigService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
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
}
