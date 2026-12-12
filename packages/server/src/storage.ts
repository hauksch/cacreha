import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Db } from "./db.ts";

/**
 * File store: original source files and extracted attachments under
 * `<dataDir>/files/<work_item_id>/<sha256>/<filename>`. Purging deletes the
 * whole per-item folder.
 */
export class FileStore {
  readonly #root: string;
  readonly #db: Db;

  constructor(dataDir: string, db: Db) {
    this.#root = path.join(dataDir, "files");
    this.#db = db;
    mkdirSync(this.#root, { recursive: true });
  }

  store(itemId: string, sha256: string, filename: string, data: Buffer): string {
    const safeName = path.basename(filename).replace(/[^\w.\-() äöüÄÖÜß]/g, "_") || "file";
    const key = path.join(itemId, sha256.slice(0, 16), safeName);
    const absolute = path.join(this.#root, key);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, data);
    return key;
  }

  read(storageKey: string): Buffer {
    return readFileSync(path.join(this.#root, storageKey));
  }

  /** Registers a stored file row and writes the bytes. */
  async addFile(input: {
    itemId: string;
    parentId?: string | null;
    filename: string;
    mime: string;
    sha256: string;
    data: Buffer;
    kind: "source" | "extracted";
    docId?: string | null;
  }): Promise<string> {
    const fileId = `file_${crypto.randomUUID().replaceAll("-", "")}`;
    const storageKey = this.store(input.itemId, input.sha256, input.filename, input.data);
    await this.#db.run(
      `INSERT INTO files (id, work_item_id, parent_file_id, filename, mime, size, sha256, storage_key, kind, doc_id, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'stored')`,
      [
        fileId,
        input.itemId,
        input.parentId ?? null,
        input.filename,
        input.mime,
        input.data.length,
        input.sha256,
        storageKey,
        input.kind,
        input.docId ?? null,
      ],
    );
    return fileId;
  }

  async addFileRowOnly(input: {
    itemId: string;
    filename: string;
    mime: string;
    size: number;
    sha256: string;
    kind: string;
    docId: string | null;
  }): Promise<string> {
    const fileId = `file_${crypto.randomUUID().replaceAll("-", "")}`;
    await this.#db.run(
      `INSERT INTO files (id, work_item_id, parent_file_id, filename, mime, size, sha256, storage_key, kind, doc_id, status)
       VALUES (?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, 'stored')`,
      [
        fileId,
        input.itemId,
        input.filename,
        input.mime,
        input.size,
        input.sha256,
        input.kind,
        input.docId,
      ],
    );
    return fileId;
  }

  async filesForItem(itemId: string): Promise<
    Array<{
      id: string;
      filename: string;
      storage_key: string | null;
      sha256: string;
      doc_id: string | null;
      kind: string;
    }>
  > {
    return (await this.#db.all(
      "SELECT id, filename, storage_key, sha256, doc_id, kind FROM files WHERE work_item_id = ?",
      [itemId],
    )) as Array<{
      id: string;
      filename: string;
      storage_key: string | null;
      sha256: string;
      doc_id: string | null;
      kind: string;
    }>;
  }

  purgeItem(itemId: string): void {
    rmSync(path.join(this.#root, itemId), { recursive: true, force: true });
  }
}
