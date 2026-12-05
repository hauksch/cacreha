import { placeholderXmlAdapter } from "@cch/domain";
import archiver from "archiver";
import type { FastifyReply } from "fastify";
import type { Db } from "./db.ts";
import type { ItemService } from "./item-service.ts";

interface SubmissionRow {
  id: string;
  work_item_id: string;
  iff_json: string;
  status: string;
  signed_off_at: string | null;
}

/** Batch export: signed-off items → Fachanwendung XML files in a ZIP stream. */
export class ExportService {
  readonly #db: Db;
  readonly #items: ItemService;

  constructor(db: Db, items: ItemService) {
    this.#db = db;
    this.#items = items;
  }

  readyItemIds(itemIds?: string[]): string[] {
    if (itemIds && itemIds.length > 0) return itemIds;
    return (
      this.#db.sqlite
        .prepare("SELECT id FROM work_items WHERE status = 'ready_for_export' ORDER BY created_at")
        .all() as Array<{ id: string }>
    ).map((r) => r.id);
  }

  latestSignedOff(itemId: string): SubmissionRow | undefined {
    const rows = this.#db.sqlite
      .prepare(
        "SELECT id, work_item_id, iff_json, status, signed_off_at FROM iff_submissions WHERE work_item_id = ? AND status = 'signed_off' ORDER BY created_at DESC LIMIT 1",
      )
      .all(itemId) as unknown as SubmissionRow[];
    return rows[0];
  }

  /** Sends a ZIP with one folder per item; replies 404 when nothing is ready. */
  async sendZip(reply: FastifyReply, itemIds: string[], actorId: string): Promise<void> {
    const entries: Array<{ itemId: string; title: string; xmlName: string; xml: string }> = [];
    const exportedItemIds: string[] = [];
    for (const itemId of itemIds) {
      const submission = this.latestSignedOff(itemId);
      if (!submission) continue;
      const item = this.#items.getItem(itemId);
      if (!item) continue;
      const iff = JSON.parse(submission.iff_json) as Parameters<
        typeof placeholderXmlAdapter.serialize
      >[0];
      const check = placeholderXmlAdapter.check(iff);
      if (!check.ok) continue;
      const files = placeholderXmlAdapter.serialize(iff).files;
      for (const file of files) {
        entries.push({ itemId, title: item.title, xmlName: file.name, xml: file.content });
      }
      exportedItemIds.push(itemId);
    }
    if (entries.length === 0) {
      reply.code(404).send({ error: "no signed-off items ready for export" });
      return;
    }

    // A successful export completes the items: „exportbereit“ → „exportiert“.
    for (const itemId of exportedItemIds) {
      this.#items.setStatus(itemId, "exported");
    }
    this.#items.audit(
      actorId,
      "item.exported",
      exportedItemIds.join(","),
      `${entries.length} files`,
    );

    const archive = archiver("zip", { zlib: { level: 9 } });
    reply.header("Content-Type", "application/zip");
    reply.header(
      "Content-Disposition",
      `attachment; filename="cch-export-${new Date().toISOString().slice(0, 10)}.zip"`,
    );
    for (const entry of entries) {
      archive.append(entry.xml, { name: `${entry.itemId}/${entry.xmlName}` });
    }
    const manifest = {
      generated_at: new Date().toISOString(),
      adapter: placeholderXmlAdapter.id,
      items: entries.map((e) => ({
        item_id: e.itemId,
        title: e.title,
        file: `${e.itemId}/${e.xmlName}`,
      })),
    };
    archive.append(JSON.stringify(manifest, null, 2), { name: "manifest.json" });
    void archive.finalize();
    this.#items.audit(actorId, "export.zip", itemIds.join(","), `${entries.length} files`);
    await reply.send(archive);
  }
}
