import { randomUUID } from "node:crypto";
import type { Db } from "./db.ts";

export interface ClientRecord {
  id: string;
  clientno: string;
  name: string;
  settings: Record<string, unknown>;
}

/** „Gläubiger“ master data, admin-managed. */
export class ClientService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  list(): ClientRecord[] {
    return (
      this.#db.sqlite
        .prepare("SELECT id, clientno, name, settings FROM clients ORDER BY clientno")
        .all() as Array<{
        id: string;
        clientno: string;
        name: string;
        settings: string;
      }>
    ).map((row) => ({
      ...row,
      settings: JSON.parse(row.settings || "{}") as Record<string, unknown>,
    }));
  }

  create(input: {
    clientno: string;
    name: string;
    settings?: Record<string, unknown>;
  }): ClientRecord {
    const id = `client_${randomUUID().replaceAll("-", "")}`;
    this.#db.sqlite
      .prepare("INSERT INTO clients (id, clientno, name, settings) VALUES (?, ?, ?, ?)")
      .run(id, input.clientno, input.name, JSON.stringify(input.settings ?? {}));
    return this.get(id)!;
  }

  get(id: string): ClientRecord | undefined {
    const row = this.#db.sqlite
      .prepare("SELECT id, clientno, name, settings FROM clients WHERE id = ?")
      .get(id) as { id: string; clientno: string; name: string; settings: string } | undefined;
    if (!row) return undefined;
    return { ...row, settings: JSON.parse(row.settings || "{}") as Record<string, unknown> };
  }

  update(
    id: string,
    patch: { clientno?: string; name?: string; settings?: Record<string, unknown> },
  ): ClientRecord | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    this.#db.sqlite
      .prepare("UPDATE clients SET clientno = ?, name = ?, settings = ? WHERE id = ?")
      .run(
        patch.clientno ?? existing.clientno,
        patch.name ?? existing.name,
        JSON.stringify(patch.settings ?? existing.settings),
        id,
      );
    return this.get(id);
  }

  remove(id: string): boolean {
    const result = this.#db.sqlite.prepare("DELETE FROM clients WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }
}
