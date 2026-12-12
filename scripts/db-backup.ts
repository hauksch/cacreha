/**
 * Consistent SQLite snapshot via `VACUUM INTO` (safe against WAL writers),
 * then prunes older snapshots. Read-only operation on the live database.
 *
 *   npm run db:backup                       # CCH_DATA_DIR / defaults
 *   CCH_BACKUP_DIR=/srv/backups npm run db:backup
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../packages/server/src/config.ts";

const KEEP = Number(process.env.CCH_BACKUP_KEEP ?? 14);

const config = loadConfig();
if (config.dbDriver === "postgres") {
  console.error(
    "db-backup unterstützt nur SQLite-Datenbanken. Der konfigurierte Treiber ist postgres — " +
      "bitte dort einen Dump erzeugen, z. B.: podman exec cch-postgres pg_dump -U postgres -d cch > backup.sql",
  );
  process.exit(1);
}
const sourcePath = path.join(config.dataDir, "cch.sqlite");
const backupDir = config.backupDir ?? path.join(config.dataDir, "backups");
if (!existsSync(sourcePath)) {
  console.error(`no database at ${sourcePath}`);
  process.exit(1);
}
mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = path.join(backupDir, `cch-${stamp}.db`);
const db = new DatabaseSync(sourcePath);
try {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  // Quotes escaped per SQLite string-literal rules; the path is operator-provided.
  db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
} finally {
  db.close();
}

// Marker so operators can verify integrity of the snapshot at a glance.
writeFileSync(
  `${target}.meta.json`,
  JSON.stringify({ source: sourcePath, created: stamp }, null, 2),
);

const snapshots = readdirSync(backupDir)
  .filter((f) => /^cch-\d{4}-\d{2}-\d{2}T.*\.db$/.test(f))
  .sort()
  .reverse();
for (const stale of snapshots.slice(KEEP)) {
  rmSync(path.join(backupDir, stale));
  const meta = path.join(backupDir, `${stale}.meta.json`);
  if (existsSync(meta)) rmSync(meta);
}

const sizeMb = (statSync(target).size / 1024 / 1024).toFixed(1);
console.log(
  `backup written: ${target} (${sizeMb} MB, keeping ${Math.min(KEEP, snapshots.length)} newest)`,
);
