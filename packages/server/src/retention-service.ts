import type { Db } from "./db.ts";
import type { ItemService } from "./item-service.ts";
import type { FileStore } from "./storage.ts";

/**
 * Retention: purges all PII of finished items after the retention window.
 * PII-free records (agent runs, tool-call digests, violation counts, audit)
 * are retained forever. Also removes orphaned OCR cache entries — recognized
 * page text is document content and must die with its files.
 */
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
        .prepare("UPDATE iff_submissions SET iff_json = '{}' WHERE work_item_id = ?")
        .run(itemId);
      this.#db.sqlite
        .prepare(
          "UPDATE work_items SET purged_at = ?, metadata = '{}', attachment_types = '[]' WHERE id = ?",
        )
        .run(new Date().toISOString(), itemId);
      this.#items.audit("system", "item.purge", itemId, `retention=${retentionDays}d`);
      purged.push(itemId);
    }

    // OCR cache is keyed by content hash: drop entries whose file is gone.
    this.#db.sqlite
      .prepare("DELETE FROM ocr_results WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM files)")
      .run();

    return purged;
  }
}
