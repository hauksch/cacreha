import type { Db } from "./db.ts";
import type { ItemService } from "./item-service.ts";
import type { FileStore } from "./storage.ts";

/**
 * Retention: purges all PII of finished items after the retention window.
 * PII-free records (agent runs, tool-call digests, violation counts, audit
 * facts) are retained as anonymized tombstones — but every free-text field
 * that could carry personal data *by proxy* (derived from documents or chat)
 * is redacted too: rule findings, tool-call summaries, audit details and the
 * item title. Also removes orphaned OCR cache entries — recognized page text
 * is document content and must die with its files.
 */

/** The redacted title of a purged item's tombstone row (original is free text). */
export const PURGED_TITLE = "(bereinigt)";

/**
 * OCR cache is keyed by content hash (item-independent, shared across items):
 * drop entries whose file no longer exists in any item. Runs on retention
 * purge AND manual item deletion — otherwise Art.-17 deletion would leave
 * recognized page text behind forever.
 */
export function purgeOrphanOcrCache(db: Db): number {
  const result = db.sqlite
    .prepare("DELETE FROM ocr_results WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM files)")
    .run();
  return Number(result.changes);
}

export class RetentionService {
  readonly #db: Db;
  readonly #store: FileStore;
  readonly #items: ItemService;

  constructor(db: Db, store: FileStore, items: ItemService) {
    this.#db = db;
    this.#store = store;
    this.#items = items;
  }

  /**
   * Purges every item whose retention window has expired. Returns the purged
   * item ids. `now` is injectable for tests.
   */
  purgeExpired(retentionDays: number, now: Date = new Date()): string[] {
    const cutoff = new Date(now.getTime() - retentionDays * 24 * 3600 * 1000).toISOString();
    const due = this.#db.sqlite
      .prepare(
        "SELECT id FROM work_items WHERE purged_at IS NULL AND completed_at IS NOT NULL AND completed_at < ?",
      )
      .all(cutoff) as Array<{ id: string }>;

    const purged: string[] = [];
    for (const { id: itemId } of due) {
      this.#store.purgeItem(itemId);
      this.#db.sqlite.prepare("DELETE FROM files WHERE work_item_id = ?").run(itemId);
      this.#db.sqlite.prepare("DELETE FROM messages WHERE work_item_id = ?").run(itemId);
      this.#db.sqlite
        .prepare(
          "UPDATE iff_submissions SET iff_json = '{}', rule_json = '{}' WHERE work_item_id = ?",
        )
        .run(itemId);
      // args_summary is free text derived from tool arguments (search queries
      // can quote document content) — the digest/count columns stay.
      this.#db.sqlite
        .prepare(
          "UPDATE tool_calls SET args_summary = NULL WHERE run_id IN (SELECT id FROM agent_runs WHERE work_item_id = ?)",
        )
        .run(itemId);
      // Audit facts survive; free-text details (e.g. renamed titles) do not.
      this.#db.sqlite.prepare("UPDATE audit_log SET detail = '' WHERE target = ?").run(itemId);
      this.#db.sqlite
        .prepare(
          "UPDATE work_items SET purged_at = ?, title = ?, metadata = '{}', attachment_types = '[]' WHERE id = ?",
        )
        .run(new Date().toISOString(), PURGED_TITLE, itemId);
      this.#items.audit("system", "item.purge", itemId, `retention=${retentionDays}d`);
      purged.push(itemId);
    }

    purgeOrphanOcrCache(this.#db);
    // Housekeeping: done/failed queue jobs carry ids only, but their count
    // should stay bounded alongside the item records they reference.
    this.#db.sqlite
      .prepare("DELETE FROM queue_jobs WHERE status IN ('done', 'failed') AND created_at < ?")
      .run(cutoff);

    return purged;
  }
}
