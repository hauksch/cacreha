import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DbDriver } from "./db.ts";

export interface ServerConfig {
  port: number;
  host: string;
  /** Root directory for the SQLite database and the file store. */
  dataDir: string;
  /** Days a finished item is kept before its PII is purged. */
  retentionDays: number;
  /** Batch queue concurrency. */
  queueConcurrency: number;
  /** LLM: provider id per pi-ai (e.g. "anthropic") + model id. */
  llmProvider: string;
  llmModelId: string;
  thinkingLevel: string;
  /** Dev convenience: create a default admin if the users table is empty. */
  adminPassword: string | undefined;
  webDistDir: string | undefined;
  /** Demo mode: seeded, scripted, offline presentation instance. */
  demo: boolean;
  /** Demo: ms before a scripted reply answers an `ask_user` (0 = presenter only). */
  demoAutoAnswerMs: number;
  /** OCR: parallel worker threads (bounded so OCR never saturates the box). */
  ocrConcurrency: number;
  /** OCR: Tesseract language pack ids joined with '+'. */
  ocrLangs: string;
  /** Set `Secure` on the session cookie — required when served behind TLS. */
  cookieSecure: boolean;
  /** Pino log level for the HTTP server ("silent" disables request logs). */
  logLevel: string;
  /** Maximum agent runs executing at the same time (token-budget guard). */
  maxConcurrentRuns: number;
  /** Seconds to wait for active runs on SIGTERM before finishing them as failed. */
  shutdownGraceS: number;
  /** Directory for `npm run db:backup` snapshots (default: <dataDir>/backups). */
  backupDir: string | undefined;
  /** First-boot bootstrap file, applied only to a fresh database (CCH_BOOTSTRAP_FILE). */
  bootstrapFile: string | undefined;
  /** Database driver: sqlite (default, file-per-deployment) or postgres. */
  dbDriver: DbDriver;
  /** Postgres connection string (required when dbDriver is postgres). */
  databaseUrl: string | undefined;
}

function num(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const dataDir = env.CCH_DATA_DIR ?? path.join(process.cwd(), "data");
  mkdirSync(dataDir, { recursive: true });
  return {
    port: num(env, "CCH_PORT", 8420),
    host: env.CCH_HOST ?? "127.0.0.1",
    dataDir,
    retentionDays: num(env, "CCH_RETENTION_DAYS", 14),
    queueConcurrency: Math.max(1, num(env, "CCH_QUEUE_CONCURRENCY", 1)),
    llmProvider: env.CCH_PROVIDER ?? "anthropic",
    llmModelId: env.CCH_MODEL ?? "",
    thinkingLevel: env.CCH_THINKING ?? "medium",
    adminPassword: env.CCH_ADMIN_PASSWORD,
    webDistDir: env.CCH_WEB_DIST,
    demo: env.CCH_DEMO === "1" || env.CCH_DEMO === "true",
    demoAutoAnswerMs: num(env, "CCH_DEMO_AUTOANSWER_MS", 15_000),
    ocrConcurrency: Math.max(
      1,
      num(env, "CCH_OCR_CONCURRENCY", Math.max(1, Math.min(4, os.cpus().length - 1))),
    ),
    ocrLangs: env.CCH_OCR_LANGS ?? "deu+eng",
    cookieSecure: env.CCH_COOKIE_SECURE === "1" || env.CCH_COOKIE_SECURE === "true",
    logLevel: env.CCH_LOG_LEVEL ?? "info",
    maxConcurrentRuns: Math.max(1, num(env, "CCH_MAX_CONCURRENT_RUNS", 4)),
    shutdownGraceS: Math.max(1, num(env, "CCH_SHUTDOWN_GRACE_S", 30)),
    backupDir: env.CCH_BACKUP_DIR,
    bootstrapFile: env.CCH_BOOTSTRAP_FILE,
    dbDriver: env.CCH_DB_DRIVER === "postgres" ? "postgres" : "sqlite",
    databaseUrl: env.CCH_DATABASE_URL,
  };
}
