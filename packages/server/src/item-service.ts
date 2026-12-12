import { randomUUID } from "node:crypto";
import { buildMetadataSet, ingestFiles, type SourceFile, type StBundle } from "@cch/ingest";
import type { Db } from "./db.ts";
import { purgeOrphanOcrCache } from "./retention-service.ts";
import type { FileStore } from "./storage.ts";

export type ItemStatus =
  | "new"
  | "preparsed"
  | "queued"
  | "running"
  | "awaiting_user"
  | "awaiting_signoff"
  | "ready_for_export"
  | "exported"
  | "failed"
  | "cancelled";

export interface WorkItem {
  id: string;
  title: string;
  status: ItemStatus;
  assigned_user_id: string | null;
  source: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  purged_at: string | null;
  metadata: string;
  attachment_types: string[];
}

function now(): string {
  return new Date().toISOString();
}

/** Proper content types so the file-review endpoints can serve inline views. */
function mimeFor(type: string, data: Buffer): string {
  switch (type) {
    case "pdf":
      return "application/pdf";
    case "image":
      return data[0] === 0x89 ? "image/png" : "image/jpeg";
    case "csv":
      return "text/csv; charset=utf-8";
    case "xml":
      return "text/xml; charset=utf-8";
    case "json":
      return "application/json";
    case "txt":
      return "text/plain; charset=utf-8";
    case "eml":
      return "message/rfc822";
    case "msg":
      return "application/vnd.ms-outlook";
    case "xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "zip":
      return "application/zip";
    default:
      return "application/octet-stream";
  }
}

/** 1 → A, 26 → Z, 27 → AA (bijective base-26, uppercase). */
function toLetters(n: number): string {
  let remaining = n;
  let out = "";
  while (remaining > 0) {
    const rem = (remaining - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return out || "A";
}

function uuid(): string {
  return randomUUID().replaceAll("-", "");
}

/** Question messages carry JSON ({question, options}); flatten for display. */
export function formatQuestionContent(content: string): string {
  try {
    const parsed = JSON.parse(content) as { question: string; options?: string[] };
    return `${parsed.question}${parsed.options?.length ? ` [Optionen: ${parsed.options.join(" | ")}]` : ""}`;
  } catch {
    return content;
  }
}

/** Intake, ingest, assignment rules, audit. */
export class ItemService {
  readonly #db: Db;
  readonly #store: FileStore;

  constructor(db: Db, store: FileStore) {
    this.#db = db;
    this.#store = store;
  }

  async #touch(itemId: string, fields: Record<string, string | null>): Promise<void> {
    const sets = Object.keys(fields)
      .map((k) => `${k} = ?`)
      .join(", ");
    await this.#db.run(`UPDATE work_items SET ${sets}, updated_at = ? WHERE id = ?`, [
      ...Object.values(fields),
      now(),
      itemId,
    ]);
  }

  async audit(actorId: string, action: string, target: string, detail = ""): Promise<void> {
    await this.#db.run(
      "INSERT INTO audit_log (actor_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)",
      [actorId, action, target, detail, now()],
    );
  }

  /**
   * Shared tail of createItem/appendFiles: stores the extracted document tree,
   * then merges bundle, metadata set and attachment types into the item row.
   */
  async #persistBundle(itemId: string, bundle: StBundle, status: ItemStatus): Promise<void> {
    for (const doc of bundle.docs) {
      await this.#store.addFile({
        itemId,
        filename: doc.filename,
        mime: mimeFor(doc.type, doc.raw),
        sha256: doc.sha256,
        data: doc.raw,
        kind: "extracted",
        docId: doc.docId,
      });
    }
    const metadataSet = buildMetadataSet(bundle);
    const attachmentTypes = [...new Set(bundle.manifest.map((m) => m.type))];
    await this.#db.run(
      "UPDATE work_items SET metadata = ?, attachment_types = ?, status = ?, updated_at = ? WHERE id = ?",
      [
        JSON.stringify({ bundle, metadataSet, report: bundle.report } satisfies {
          bundle: StBundle;
          metadataSet: string;
          report: StBundle["report"];
        }),
        JSON.stringify(attachmentTypes),
        status,
        now(),
        itemId,
      ],
    );
  }

  /**
   * Upload titles are „YYYYMMDD-HHMMSS_<letter>“: the creation timestamp plus
   * a letter sequence (A, B, …, Z, AA, …) so same-second uploads still sort
   * alphabetically.
   */
  async generateUploadTitle(now: Date = new Date()): Promise<string> {
    const pad = (n: number, w = 2) => String(n).padStart(w, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const row = (await this.#db.get("SELECT COUNT(*) AS n FROM work_items WHERE title LIKE ?", [
      `${stamp}%`,
    ])) as { n: number };
    return `${stamp}_${toLetters(Number(row.n) + 1)}`;
  }

  /** Intake: store source files, run the deterministic ingest, persist the bundle. */
  async createItem(input: {
    title: string;
    sources: SourceFile[];
    createdBy: string;
    source: "upload" | "api";
    autoAssignUserId?: string | null;
    clientHint?: string | null;
  }): Promise<WorkItem> {
    const itemId = `item_${uuid()}`;
    await this.#db.run(
      `INSERT INTO work_items (id, title, status, assigned_user_id, source, created_by, created_at, updated_at, metadata, attachment_types)
       VALUES (?, ?, 'new', ?, ?, ?, ?, ?, '{}', '[]')`,
      [
        itemId,
        input.title,
        input.autoAssignUserId ?? null,
        input.source,
        input.createdBy,
        now(),
        now(),
      ],
    );

    // Only the extracted document tree is stored. The root doc carries the
    // original filename and bytes, so separate 'source' rows would duplicate
    // every original on disk.
    const bundle: StBundle = await ingestFiles(input.sources);
    await this.#persistBundle(itemId, bundle, bundle.docs.length > 0 ? "preparsed" : "new");

    await this.audit(
      input.createdBy,
      "item.create",
      itemId,
      `source=${input.source} docs=${bundle.docs.length}`,
    );
    return (await this.getItem(itemId))!;
  }

  /**
   * Appends new source files to an existing item: ingest runs in isolation,
   * the resulting root documents are re-numbered past the item's existing
   * docs (doc-0000 → doc-000N including children), and bundle, metadata and
   * stored files are merged into the item.
   */
  async appendFiles(
    itemId: string,
    sources: SourceFile[],
    actorId: string,
  ): Promise<{ ok: boolean; reason?: string; added?: number }> {
    const item = await this.getItem(itemId);
    if (!item) return { ok: false, reason: "not found" };
    if (item.status === "exported") return { ok: false, reason: "exportiert" };
    if (item.status === "running" || item.status === "queued") {
      return { ok: false, reason: "läuft — Dateien anhängen ist während eines Laufs gesperrt" };
    }

    const existing = (await this.ingestData(itemId))?.bundle ?? {
      docs: [],
      manifest: [],
      report: { status: "ok" as const, docCount: 0, warnings: [], errors: [] },
    };
    const rootCount = existing.manifest.filter((m) => /^doc-\d+$/.test(m.docId)).length;

    // Ingest in isolation, then shift the generated root index so the new
    // documents continue the item's numbering (doc-0003, doc-0003.0001, …).
    const fresh = await ingestFiles(sources);
    const offset = `doc-${String(rootCount).padStart(4, "0")}`;
    const remap = (id: string): string => id.replace(/^doc-0000/, offset);
    for (const doc of fresh.docs) {
      doc.docId = remap(doc.docId);
    }
    for (const entry of fresh.manifest) {
      entry.docId = remap(entry.docId);
      entry.children = entry.children?.map(remap);
    }

    const merged: StBundle = {
      docs: [...existing.docs, ...fresh.docs],
      manifest: [...existing.manifest, ...fresh.manifest],
      report: {
        status:
          fresh.report.status === "failed" && existing.docs.length === 0
            ? "failed"
            : fresh.report.errors.length > 0 || existing.report.errors.length > 0
              ? "partial_ok"
              : "ok",
        docCount: existing.report.docCount + fresh.report.docCount,
        warnings: [...existing.report.warnings, ...fresh.report.warnings],
        errors: [...existing.report.errors, ...fresh.report.errors],
      },
    };

    await this.#persistBundle(itemId, merged, "preparsed");

    await this.audit(actorId, "item.files-append", itemId, `${fresh.docs.length} docs`);
    return { ok: true, added: fresh.docs.length };
  }

  async getItem(itemId: string): Promise<WorkItem | undefined> {
    const row = (await this.#db.get("SELECT * FROM work_items WHERE id = ?", [itemId])) as
      | (Omit<WorkItem, "attachment_types"> & { attachment_types: string })
      | undefined;
    if (!row) return undefined;
    return { ...row, attachment_types: JSON.parse(row.attachment_types ?? "[]") as string[] };
  }

  async ingestData(itemId: string): Promise<{ bundle: StBundle; metadataSet: string } | undefined> {
    const row = (await this.#db.get("SELECT metadata FROM work_items WHERE id = ?", [itemId])) as
      | { metadata: string }
      | undefined;
    if (!row) return undefined;
    const parsed = JSON.parse(row.metadata) as { bundle?: StBundle; metadataSet?: string };
    if (!parsed.bundle) return undefined;
    // JSON.stringify turns Buffers into {type:"Buffer", data:[…]} objects; the
    // OCR tool needs the real bytes, so revive them here.
    for (const doc of parsed.bundle.docs) {
      const raw = doc.raw as unknown;
      if (
        raw &&
        typeof raw === "object" &&
        (raw as { type?: string }).type === "Buffer" &&
        Array.isArray((raw as { data?: unknown }).data)
      ) {
        doc.raw = Buffer.from((raw as { data: number[] }).data);
      }
    }
    return { bundle: parsed.bundle, metadataSet: parsed.metadataSet ?? "" };
  }

  async setStatus(itemId: string, status: ItemStatus): Promise<void> {
    const completed =
      status === "exported" || status === "failed" || status === "cancelled" ? now() : null;
    await this.#db.run(
      "UPDATE work_items SET status = ?, updated_at = ?, completed_at = COALESCE(?, completed_at) WHERE id = ?",
      [status, now(), completed, itemId],
    );
  }

  async renameItem(itemId: string, title: string, actorId: string): Promise<void> {
    await this.#touch(itemId, { title });
    await this.audit(actorId, "item.rename", itemId, title);
  }

  async listItems(
    filter: { status?: string; assignee?: string; viewer?: { id: string; role: string } } = {},
  ): Promise<WorkItem[]> {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.assignee) {
      clauses.push("assigned_user_id = ?");
      params.push(filter.assignee);
    }
    // Clerks see only their own items plus unassigned ones; teamleaders and
    // admins see everything.
    if (filter.viewer && filter.viewer.role === "clerk") {
      clauses.push("(assigned_user_id = ? OR assigned_user_id IS NULL)");
      params.push(filter.viewer.id);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = (await this.#db.all(
      `SELECT * FROM work_items ${where} ORDER BY created_at DESC LIMIT 500`,
      params,
    )) as Array<Omit<WorkItem, "attachment_types"> & { attachment_types: string }>;
    return rows.map((row) => ({
      ...row,
      attachment_types: JSON.parse(row.attachment_types ?? "[]") as string[],
    }));
  }

  async assign(itemId: string, actorId: string, userId: string | null): Promise<void> {
    await this.#db.run("UPDATE work_items SET assigned_user_id = ?, updated_at = ? WHERE id = ?", [
      userId,
      now(),
      itemId,
    ]);
    await this.audit(
      actorId,
      userId === null ? "item.unassign" : "item.assign",
      itemId,
      userId ?? "",
    );
  }

  /** Deletion is restricted to unassigned items and requires confirmation. */
  async deleteItem(
    itemId: string,
    actorId: string,
    confirm: boolean,
  ): Promise<{ ok: boolean; reason?: string }> {
    const item = await this.getItem(itemId);
    if (!item) return { ok: false, reason: "not found" };
    if (item.assigned_user_id !== null)
      return { ok: false, reason: "item is assigned; unassign first" };
    if (!confirm) return { ok: false, reason: "confirmation required" };
    this.#store.purgeItem(itemId);
    await this.#db.run("DELETE FROM files WHERE work_item_id = ?", [itemId]);
    await this.#db.run("DELETE FROM messages WHERE work_item_id = ?", [itemId]);
    await this.#db.run("DELETE FROM iff_submissions WHERE work_item_id = ?", [itemId]);
    // tool_calls reference agent_runs — with foreign_keys = ON they must go first.
    await this.#db.run(
      "DELETE FROM tool_calls WHERE run_id IN (SELECT id FROM agent_runs WHERE work_item_id = ?)",
      [itemId],
    );
    await this.#db.run("DELETE FROM agent_runs WHERE work_item_id = ?", [itemId]);
    await this.#db.run("DELETE FROM work_items WHERE id = ?", [itemId]);
    // Erasure must also reach the OCR cache (content-hash keyed, item-
    // independent) — recognized page text of now-deleted files dies here.
    await purgeOrphanOcrCache(this.#db);
    // The audit fact (who deleted which item when) stays; the title must not
    // be copied into a record that is kept forever.
    await this.audit(actorId, "item.delete", itemId, "");
    return { ok: true };
  }

  async addMessage(
    itemId: string,
    runId: string | null,
    role: string,
    content: string,
    kind = "text",
  ): Promise<string> {
    const messageId = `msg_${uuid()}`;
    await this.#db.run(
      "INSERT INTO messages (id, work_item_id, run_id, role, kind, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [messageId, itemId, runId, role, kind, content, now()],
    );
    return messageId;
  }

  async messagesFor(itemId: string): Promise<
    Array<{
      id: string;
      role: string;
      kind: string;
      content: string;
      created_at: string;
      run_id: string | null;
    }>
  > {
    return (await this.#db.all(
      "SELECT id, role, kind, content, created_at, run_id FROM messages WHERE work_item_id = ? ORDER BY created_at, rowid",
      [itemId],
    )) as Array<{
      id: string;
      role: string;
      kind: string;
      content: string;
      created_at: string;
      run_id: string | null;
    }>;
  }
}
