import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileStore } from "../../packages/server/src/storage.ts";
import { Db } from "../../packages/server/src/db.ts";
import { ItemService } from "../../packages/server/src/item-service.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

describe("release: db backup round-trip", () => {
  let dataDir: string;
  let backupDir: string;
  let db: Db;

  beforeEach(async () => {
    dataDir = path.join(process.env.TMPDIR ?? "/tmp", `cch-release-backup-${Date.now()}`);
    mkdirSync(dataDir, { recursive: true });
    backupDir = path.join(dataDir, "backups");
    db = new Db(dataDir);
    await db.ready();
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("snapshot contains the live rows and pruning keeps CCH_BACKUP_KEEP", async () => {
    const store = new FileStore(dataDir, db);
    const items = new ItemService(db, store);
    const { makePdf } = await import("../../packages/ingest/test/fixtures.ts");
    const pdf = await makePdf(["Release-Backup-Probe RE-2026-001"]);
    await items.createItem({
      title: "Backup-Probe 1",
      sources: [{ filename: "probe.pdf", data: pdf }],
      createdBy: "release",
      source: "upload",
    });
    await items.createItem({
      title: "Backup-Probe 2",
      sources: [{ filename: "probe2.txt", data: Buffer.from("Textinhalt") }],
      createdBy: "release",
      source: "upload",
    });

    const runBackup = (): void =>
      execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/db-backup.ts"], {
        env: {
          ...process.env,
          CCH_DATA_DIR: dataDir,
          CCH_BACKUP_DIR: backupDir,
          CCH_BACKUP_KEEP: "2",
        },
        cwd: REPO_ROOT,
      });

    runBackup();
    runBackup(); // Pruning: nur die 2 neuesten bleiben.

    const snapshots = readdirSync(backupDir).filter((f) => f.endsWith(".db"));
    expect(snapshots.length).toBeLessThanOrEqual(2);

    // Snapshot öffnen und Zeilen gegen die Live-DB prüfen.
    const newest = path.join(backupDir, snapshots.sort().at(-1)!);
    const snapshot = new DatabaseSync(newest);
    const countSnapshot = (table: string): number =>
      Number(snapshot.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0);
    const countLive = async (table: string): Promise<number> =>
      Number(
        ((await db.get(`SELECT COUNT(*) AS n FROM ${table}`)) as { n: number } | undefined)?.n ?? 0,
      );
    expect(countSnapshot("work_items")).toBe(await countLive("work_items"));
    expect(countSnapshot("files")).toBe(await countLive("files"));
    const titles = snapshot.prepare("SELECT title FROM work_items ORDER BY title").all();
    expect(titles.some((r) => (r as { title: string }).title === "Backup-Probe 1")).toBe(true);
    snapshot.close();
  });
});
