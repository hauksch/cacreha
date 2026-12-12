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

  async list(): Promise<ClientRecord[]> {
    const rows = (await this.#db.all(
      "SELECT id, clientno, name, settings FROM clients ORDER BY clientno",
    )) as Array<{ id: string; clientno: string; name: string; settings: string }>;
    return rows.map((row) => ({
      ...row,
      settings: JSON.parse(row.settings || "{}") as Record<string, unknown>,
    }));
  }

  async create(input: {
    clientno: string;
    name: string;
    settings?: Record<string, unknown>;
  }): Promise<ClientRecord> {
    const id = `client_${randomUUID().replaceAll("-", "")}`;
    await this.#db.run("INSERT INTO clients (id, clientno, name, settings) VALUES (?, ?, ?, ?)", [
      id,
      input.clientno,
      input.name,
      JSON.stringify(input.settings ?? {}),
    ]);
    return (await this.get(id))!;
  }

  async get(id: string): Promise<ClientRecord | undefined> {
    const row = (await this.#db.get(
      "SELECT id, clientno, name, settings FROM clients WHERE id = ?",
      [id],
    )) as { id: string; clientno: string; name: string; settings: string } | undefined;
    if (!row) return undefined;
    return { ...row, settings: JSON.parse(row.settings || "{}") as Record<string, unknown> };
  }

  async update(
    id: string,
    patch: { clientno?: string; name?: string; settings?: Record<string, unknown> },
  ): Promise<ClientRecord | undefined> {
    const existing = await this.get(id);
    if (!existing) return undefined;
    await this.#db.run("UPDATE clients SET clientno = ?, name = ?, settings = ? WHERE id = ?", [
      patch.clientno ?? existing.clientno,
      patch.name ?? existing.name,
      JSON.stringify(patch.settings ?? existing.settings),
      id,
    ]);
    return this.get(id);
  }

  async remove(id: string): Promise<boolean> {
    const result = await this.#db.run("DELETE FROM clients WHERE id = ?", [id]);
    return result.changes > 0;
  }
}
