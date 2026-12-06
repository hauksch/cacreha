import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * SQLite (WAL) via node:sqlite. Multi-user single-node deployment; a
 * repository layer keeps the door open for a Postgres swap later.
 */

const MIGRATIONS: string[] = [
  // 001 — initial schema
  `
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

  // 002 — OCR result cache (keyed by content hash, never PII-linked)
  `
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

  // 003 — tool calls carry their agent event id, a display summary and a
  // timestamp so the chat can interleave them at their chronological position.
  `
  ALTER TABLE tool_calls ADD COLUMN tool_call_id TEXT;
  ALTER TABLE tool_calls ADD COLUMN args_summary TEXT;
  ALTER TABLE tool_calls ADD COLUMN created_at TEXT;
  `,

  // 004 — API keys are stored as SHA-256 hashes, never plaintext. Existing
  // plaintext keys are re-hashed at boot (see AuthService#migrateApiKeys).
  `
  ALTER TABLE users ADD COLUMN api_key_hash TEXT;
  `,
];

export class Db {
  readonly sqlite: DatabaseSync;

  constructor(dataDir: string, filename = "cch.sqlite") {
    this.sqlite = new DatabaseSync(path.join(dataDir, filename));
    this.sqlite.exec("PRAGMA journal_mode = WAL;");
    this.sqlite.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  private migrate(): void {
    this.sqlite.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);",
    );
    const applied = new Set(
      this.sqlite
        .prepare("SELECT version FROM schema_migrations")
        .all()
        .map((r) => Number((r as { version: number }).version)),
    );
    MIGRATIONS.forEach((sql, i) => {
      const version = i + 1;
      if (applied.has(version)) return;
      this.sqlite.exec(sql);
      this.sqlite
        .prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)")
        .run(version, new Date().toISOString());
    });
  }

  close(): void {
    this.sqlite.close();
  }
}
