import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Pool, types as pgTypes } from "pg";

/**
 * Database layer with two drivers behind one async query surface:
 *
 *   - `sqlite` (default): node:sqlite, file-per-deployment, WAL. Synchronous
 *     engine wrapped in the same Promise API.
 *   - `postgres` (CCH_DB_DRIVER=postgres + CCH_DATABASE_URL): pg Pool. `?`
 *     placeholders are translated to `$n` centrally; `rowid` (a SQLite
 *     concept) is translated to the `seq` identity column that the postgres
 *     schema carries on messages/iff_submissions/agent_runs.
 *
 * Consumers: `await db.get/all/run(...)`, `await db.exec(sql)`, `await db.close()`.
 * `db.sqlite` remains as a compatibility accessor for `db.sqlite.prepare(...)`
 * (used by tests) and works with both drivers.
 */

export type DbDriver = "sqlite" | "postgres";

export interface DbOptions {
  /** SQLite only: database file name inside dataDir. */
  filename?: string;
  driver?: DbDriver;
  /** Postgres connection string (CCH_DATABASE_URL). */
  databaseUrl?: string;
}

export interface QueryResult {
  changes: number;
}

interface Engine {
  run(sql: string, params?: unknown[]): Promise<QueryResult>;
  get(sql: string, params?: unknown[]): Promise<unknown | undefined>;
  all(sql: string, params?: unknown[]): Promise<unknown[]>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** pg returns int8 (BIGINT) as strings and json/jsonb parsed — normalize to what the code expects. */
pgTypes.setTypeParser(20, (value) => Number(value));
pgTypes.setTypeParser(114, (value) => String(value));
pgTypes.setTypeParser(3802, (value) => String(value));

class SqliteEngine implements Engine {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, import("node:sqlite").StatementSync>();

  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
  }

  #statement(sql: string): import("node:sqlite").StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  async run(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const result = this.#statement(sql).run(...(params as SQLInputValue[]));
    return { changes: Number(result.changes) };
  }

  async get(sql: string, params: unknown[] = []): Promise<unknown | undefined> {
    return this.#statement(sql).get(...(params as SQLInputValue[]));
  }

  async all(sql: string, params: unknown[] = []): Promise<unknown[]> {
    return this.#statement(sql).all(...(params as SQLInputValue[]));
  }

  async exec(sql: string): Promise<void> {
    this.#db.exec(sql);
  }

  async close(): Promise<void> {
    this.#db.close();
  }
}

class PostgresEngine implements Engine {
  readonly #pool: Pool;
  readonly #translated = new Map<string, string>();

  constructor(databaseUrl: string) {
    this.#pool = new Pool({ connectionString: databaseUrl, max: 10 });
  }

  /** `?` → $n numbering + the documented `rowid` → `seq` tiebreaker mapping. */
  #translate(sql: string): string {
    let translated = this.#translated.get(sql);
    if (!translated) {
      let index = 0;
      translated = sql.replace(/\?/g, () => `$${++index}`).replace(/\browid\b/g, "seq");
      this.#translated.set(sql, translated);
    }
    return translated;
  }

  async run(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const result = await this.#pool.query(this.#translate(sql), params);
    return { changes: result.rowCount ?? 0 };
  }

  async get(sql: string, params: unknown[] = []): Promise<unknown | undefined> {
    const result = await this.#pool.query(this.#translate(sql), params);
    return result.rows[0];
  }

  async all(sql: string, params: unknown[] = []): Promise<unknown[]> {
    const result = await this.#pool.query(this.#translate(sql), params);
    return result.rows;
  }

  /** Simple query protocol (no parameters) — multi-statement strings allowed. */
  async exec(sql: string): Promise<void> {
    await this.#pool.query(sql);
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}

export class Db {
  readonly driver: DbDriver;
  readonly #engine: Engine;
  readonly #migration: Promise<void>;

  constructor(dataDir: string, opts: DbOptions = {}) {
    this.driver = opts.driver ?? "sqlite";
    if (this.driver === "postgres") {
      if (!opts.databaseUrl) {
        throw new Error("CCH_DATABASE_URL ist erforderlich, wenn CCH_DB_DRIVER=postgres");
      }
      this.#engine = new PostgresEngine(opts.databaseUrl);
    } else {
      this.#engine = new SqliteEngine(path.join(dataDir, opts.filename ?? "cch.sqlite"));
    }
    this.#migration = this.#runMigrations();
  }

  /**
   * Compatibility accessor (legacy name): the query engine for the configured
   * driver. Exposes `prepare(sql)` → `{ get, all, run }` (promise-based).
   */
  get sqlite(): {
    prepare(sql: string): {
      get(...params: unknown[]): Promise<unknown | undefined>;
      all(...params: unknown[]): Promise<unknown[]>;
      run(...params: unknown[]): Promise<QueryResult>;
    };
  } {
    const engine = this.#engine;
    return {
      prepare(sql: string) {
        return {
          get: (...params: unknown[]) => engine.get(sql, params),
          all: (...params: unknown[]) => engine.all(sql, params),
          run: (...params: unknown[]) => engine.run(sql, params),
        };
      },
    };
  }

  run(sql: string, params: unknown[] = []): Promise<QueryResult> {
    return this.#engine.run(sql, params);
  }

  get(sql: string, params: unknown[] = []): Promise<unknown | undefined> {
    return this.#engine.get(sql, params);
  }

  all(sql: string, params: unknown[] = []): Promise<unknown[]> {
    return this.#engine.all(sql, params);
  }

  exec(sql: string): Promise<void> {
    return this.#engine.exec(sql);
  }

  /** Resolves once migrations finished — consumers must await it before querying. */
  ready(): Promise<void> {
    return this.#migration;
  }

  async close(): Promise<void> {
    await this.#migration;
    await this.#engine.close();
  }

  async #runMigrations(): Promise<void> {
    try {
      await this.#engine.exec(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);",
      );
      const applied = new Set(
        (await this.#engine.all("SELECT version FROM schema_migrations")).map((row) =>
          Number((row as { version: number }).version),
        ),
      );
      for (const [index, migration] of MIGRATIONS.entries()) {
        const version = index + 1;
        if (applied.has(version)) continue;
        const sql = this.driver === "postgres" ? migration.postgres : migration.sqlite;
        const stamp = new Date().toISOString().replaceAll("'", "");
        // One transactional unit per migration (BEGIN/COMMIT work in both
        // drivers' exec paths — multi-statement simple queries on pg).
        await this.#engine.exec(
          `BEGIN;\n${sql}\nINSERT INTO schema_migrations (version, applied_at) VALUES (${version}, '${stamp}');\nCOMMIT;`,
        );
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`DB-Migration fehlgeschlagen (${this.driver}): ${message}`);
    }
  }
}

const MIGRATIONS: Array<{ sqlite: string; postgres: string }> = [
  {
    // 001 — initial schema
    sqlite: `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('admin','teamleader','clerk','system')),
    password_hash TEXT,
    api_key TEXT UNIQUE,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE clients (
    id TEXT PRIMARY KEY,
    clientno TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    settings TEXT NOT NULL DEFAULT '{}'
  );
  CREATE TABLE work_items (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new',
    assigned_user_id TEXT REFERENCES users(id),
    source TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    purged_at TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    attachment_types TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    parent_file_id TEXT,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    storage_key TEXT,
    kind TEXT NOT NULL,
    doc_id TEXT,
    status TEXT NOT NULL DEFAULT 'stored'
  );
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    run_id TEXT,
    role TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text',
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE agent_runs (
    id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    user_id TEXT,
    model TEXT NOT NULL,
    thinking_level TEXT NOT NULL,
    experiment_id TEXT,
    variant_key TEXT,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    usage_json TEXT NOT NULL DEFAULT '{}',
    turns INTEGER NOT NULL DEFAULT 0,
    ended_reason TEXT
  );
  CREATE TABLE tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES agent_runs(id),
    seq INTEGER NOT NULL,
    tool TEXT NOT NULL,
    args_digest TEXT NOT NULL,
    args_length INTEGER NOT NULL,
    duration_ms INTEGER,
    is_error INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE iff_submissions (
    id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    run_id TEXT,
    iff_json TEXT NOT NULL,
    rule_json TEXT NOT NULL,
    accepted INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    signed_off_at TEXT,
    signed_off_by TEXT
  );
  CREATE TABLE experiments (
    id TEXT PRIMARY KEY,
    definition_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE queue_jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    error TEXT
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_items_status ON work_items(status);
  CREATE INDEX idx_items_assignee ON work_items(assigned_user_id);
  CREATE INDEX idx_files_item ON files(work_item_id);
  CREATE INDEX idx_messages_item ON messages(work_item_id);
  CREATE INDEX idx_tool_calls_run ON tool_calls(run_id);
  CREATE INDEX idx_queue_status ON queue_jobs(status);
  `,
    // Postgres variant: BIGSERIAL surrogate ids (ORDER BY insertion semantics),
    // SMALLINT 0/1 flags (the code compares === 1), and a `seq` identity on the
    // three tables whose ordering used SQLite's rowid tiebreaker (the adapter
    // translates `rowid` → `seq`).
    postgres: `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('admin','teamleader','clerk','system')),
    password_hash TEXT,
    api_key TEXT UNIQUE,
    disabled SMALLINT NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE clients (
    id TEXT PRIMARY KEY,
    clientno TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    settings TEXT NOT NULL DEFAULT '{}'
  );
  CREATE TABLE work_items (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new',
    assigned_user_id TEXT REFERENCES users(id),
    source TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    purged_at TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    attachment_types TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    parent_file_id TEXT,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    storage_key TEXT,
    kind TEXT NOT NULL,
    doc_id TEXT,
    status TEXT NOT NULL DEFAULT 'stored'
  );
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    seq BIGINT GENERATED BY DEFAULT AS IDENTITY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    run_id TEXT,
    role TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text',
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE agent_runs (
    id TEXT PRIMARY KEY,
    seq BIGINT GENERATED BY DEFAULT AS IDENTITY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    user_id TEXT,
    model TEXT NOT NULL,
    thinking_level TEXT NOT NULL,
    experiment_id TEXT,
    variant_key TEXT,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    usage_json TEXT NOT NULL DEFAULT '{}',
    turns INTEGER NOT NULL DEFAULT 0,
    ended_reason TEXT
  );
  CREATE TABLE tool_calls (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES agent_runs(id),
    seq INTEGER NOT NULL,
    tool TEXT NOT NULL,
    args_digest TEXT NOT NULL,
    args_length INTEGER NOT NULL,
    duration_ms INTEGER,
    is_error SMALLINT NOT NULL DEFAULT 0
  );
  CREATE TABLE iff_submissions (
    id TEXT PRIMARY KEY,
    seq BIGINT GENERATED BY DEFAULT AS IDENTITY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    run_id TEXT,
    iff_json TEXT NOT NULL,
    rule_json TEXT NOT NULL,
    accepted SMALLINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    signed_off_at TEXT,
    signed_off_by TEXT
  );
  CREATE TABLE experiments (
    id TEXT PRIMARY KEY,
    definition_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE queue_jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    error TEXT
  );
  CREATE TABLE audit_log (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_items_status ON work_items(status);
  CREATE INDEX idx_items_assignee ON work_items(assigned_user_id);
  CREATE INDEX idx_files_item ON files(work_item_id);
  CREATE INDEX idx_messages_item ON messages(work_item_id);
  CREATE INDEX idx_tool_calls_run ON tool_calls(run_id);
  CREATE INDEX idx_queue_status ON queue_jobs(status);
  `,
  },
  {
    // 002 — OCR result cache (keyed by content hash, never PII-linked)
    sqlite: `
  CREATE TABLE ocr_results (
    sha256 TEXT NOT NULL,
    page INTEGER NOT NULL,
    langs TEXT NOT NULL,
    text TEXT NOT NULL,
    confidence REAL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (sha256, page, langs)
  );
  `,
    postgres: `
  CREATE TABLE ocr_results (
    sha256 TEXT NOT NULL,
    page INTEGER NOT NULL,
    langs TEXT NOT NULL,
    text TEXT NOT NULL,
    confidence REAL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (sha256, page, langs)
  );
  `,
  },
  {
    // 003 — tool calls carry their agent event id, a display summary and a
    // timestamp so the chat can interleave them at their chronological position.
    sqlite: `
  ALTER TABLE tool_calls ADD COLUMN tool_call_id TEXT;
  ALTER TABLE tool_calls ADD COLUMN args_summary TEXT;
  ALTER TABLE tool_calls ADD COLUMN created_at TEXT;
  `,
    postgres: `
  ALTER TABLE tool_calls ADD COLUMN tool_call_id TEXT;
  ALTER TABLE tool_calls ADD COLUMN args_summary TEXT;
  ALTER TABLE tool_calls ADD COLUMN created_at TEXT;
  `,
  },
  {
    // 004 — API keys are stored as SHA-256 hashes, never plaintext. Existing
    // plaintext keys are re-hashed at boot (see AuthService#migrateApiKeys).
    sqlite: `
  ALTER TABLE users ADD COLUMN api_key_hash TEXT;
  `,
    postgres: `
  ALTER TABLE users ADD COLUMN api_key_hash TEXT;
  `,
  },
];
