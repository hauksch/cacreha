import { checkIff, type Iff, placeholderXmlAdapter, type SerializerAdapter } from "@cch/domain";
import archiver from "archiver";
import type { FastifyReply } from "fastify";
import type { ConfigService } from "./config-service.ts";
import type { Db } from "./db.ts";
import { runConversionScript } from "./export-adapter.ts";
import type { ItemService } from "./item-service.ts";

interface SubmissionRow {
  id: string;
  work_item_id: string;
  iff_json: string;
  status: string;
  signed_off_at: string | null;
}

interface ExportEntry {
  itemId: string;
  title: string;
  xmlName: string;
  xml: string;
}

/** Batch export: signed-off items → Fachanwendung XML files in a ZIP stream. */
export class ExportService {
  readonly #db: Db;
  readonly #items: ItemService;
  readonly #config: ConfigService;

  constructor(db: Db, items: ItemService, config: ConfigService) {
    this.#db = db;
    this.#items = items;
    this.#config = config;
  }

  /**
   * The active serializer: the admin-configured conversion script when one is
   * stored, otherwise the placeholder adapter. The rule machine runs in both
   * cases; adapter-specific conversion checks for scripts live in the test
   * suite (XSD).
   */
  async activeAdapter(): Promise<SerializerAdapter> {
    const cfg = await this.#config.getExportAdapter();
    if (!cfg.script) return placeholderXmlAdapter;
    return {
      id: cfg.name?.trim() || "custom-script",
      version: "scripted",
      check: (iff, ctx) => checkIff(iff, ctx),
      serialize: (iff: Iff) => ({ files: runConversionScript(cfg.script ?? "", iff).files }),
    };
  }

  async readyItemIds(itemIds?: string[]): Promise<string[]> {
    if (itemIds && itemIds.length > 0) return itemIds;
    const rows = (await this.#db.all(
      "SELECT id FROM work_items WHERE status = 'ready_for_export' ORDER BY created_at",
    )) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  async latestSignedOff(itemId: string): Promise<SubmissionRow | undefined> {
    const rows = (await this.#db.all(
      "SELECT id, work_item_id, iff_json, status, signed_off_at FROM iff_submissions WHERE work_item_id = ? AND status = 'signed_off' ORDER BY created_at DESC LIMIT 1",
      [itemId],
    )) as unknown as SubmissionRow[];
    return rows[0];
  }

  /** Sends a ZIP with one folder per item; replies 404 when nothing is ready. */
  async sendZip(reply: FastifyReply, itemIds: string[], actorId: string): Promise<void> {
    const adapter = await this.activeAdapter();
    const entries: ExportEntry[] = [];
    const errors: Array<{ item_id: string; error: string }> = [];
    const exportedItemIds: string[] = [];
    for (const itemId of itemIds) {
      const submission = await this.latestSignedOff(itemId);
      if (!submission) continue;
      const item = await this.#items.getItem(itemId);
      if (!item) continue;
      const iff = JSON.parse(submission.iff_json) as Parameters<
        typeof placeholderXmlAdapter.serialize
      >[0];
      const check = adapter.check(iff);
      if (!check.ok) {
        errors.push({
          item_id: itemId,
          error: check.violations.map((v) => `[${v.rule_id}] ${v.message}`).join("; "),
        });
        continue;
      }
      try {
        for (const file of adapter.serialize(iff).files) {
          entries.push({ itemId, title: item.title, xmlName: file.name, xml: file.content });
        }
      } catch (error) {
        errors.push({
          item_id: itemId,
          error: `Konvertierung fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`,
        });
        continue;
      }
      exportedItemIds.push(itemId);
    }
    if (entries.length === 0) {
      reply.code(422).send({
        error: "keine exportfähigen Vorgänge",
        details: errors,
      });
      return;
    }

    // A successful export completes the items: „exportbereit“ → „exportiert“.
    // Items with conversion errors stay in „exportbereit“.
    for (const itemId of exportedItemIds) {
      await this.#items.setStatus(itemId, "exported");
    }
    await this.#items.audit(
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
      adapter: adapter.id,
      ...(errors.length > 0 ? { errors } : {}),
      items: entries.map((e) => ({
        item_id: e.itemId,
        title: e.title,
        file: `${e.itemId}/${e.xmlName}`,
      })),
    };
    archive.append(JSON.stringify(manifest, null, 2), { name: "manifest.json" });
    void archive.finalize();
    await this.#items.audit(actorId, "export.zip", itemIds.join(","), `${entries.length} files`);
    await reply.send(archive);
  }
}
