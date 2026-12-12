import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildApp } from "./app.ts";
import { applyBootstrap, readBootstrapFile } from "./bootstrap.ts";
import { loadConfig } from "./config.ts";
import { recoverAfterCrash } from "./lifecycle.ts";
import { RetentionService } from "./retention-service.ts";
import { createPiExecutor, type ResolvedAiSettings } from "./run-service.ts";
import { createAppServices } from "./services.ts";

const log = (message: string): void => console.log(`[cch] ${new Date().toISOString()} ${message}`);

/** Fails fast when the data directory is not writable (disk, permissions). */
function assertDataDirWritable(dataDir: string): void {
  const probe = path.join(dataDir, ".write-test");
  try {
    writeFileSync(probe, "ok");
    if (!existsSync(probe)) throw new Error("probe file missing after write");
  } finally {
    try {
      rmSync(probe, { force: true });
    } catch {
      // ignore
    }
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function main(): Promise<void> {
  const config = loadConfig();
  assertDataDirWritable(config.dataDir);

  // The executor reads AI settings per run — Verwaltung changes apply
  // to the next run without a restart.
  let configServiceRef: { getAiSettings: () => Promise<ResolvedAiSettings> } | undefined;
  const executor = createPiExecutor(
    async () =>
      (await configServiceRef?.getAiSettings()) ?? {
        provider: config.llmProvider,
        model: config.llmModelId,
        thinkingLevel: config.thinkingLevel,
        baseUrls: {},
      },
    { provider: config.llmProvider, model: config.llmModelId },
  );
  const { services, store, queue, freshDatabase } = await createAppServices(config, {
    runExecutor: executor,
  });
  configServiceRef = services.configService;
  const retention = new RetentionService(services.db, store, services.items);

  // A previous crash may have left transient states behind; without recovery
  // the affected items could never be started again.
  const recovery = await recoverAfterCrash(services.db, services.items);
  if (recovery.runsFailed + recovery.jobsFailed + recovery.itemsFailed > 0) {
    log(
      `crash recovery: ${recovery.runsFailed} Läufe, ${recovery.jobsFailed} Queue-Jobs, ${recovery.itemsFailed} Vorgänge als fehlgeschlagen markiert`,
    );
  }
  await services.auth.purgeExpiredSessions();

  // First-boot bootstrap: a bootstrap file is honored ONLY on a fresh database
  // (no users, no config, no items); afterwards the database rules. A missing
  // file on a fresh DB falls through to the CCH_ADMIN_PASSWORD flow below.
  const bootstrapPath = config.bootstrapFile ?? path.join(process.cwd(), "bootstrap.json");
  let bootstrapped = false;
  if (freshDatabase && existsSync(bootstrapPath)) {
    const applied = await applyBootstrap(services, readBootstrapFile(bootstrapPath));
    bootstrapped = applied.length > 0;
    log(`bootstrap angewendet (${bootstrapPath}): ${applied.join(", ")}`);
  }

  if ((await services.auth.countUsers()) === 0 && !bootstrapped) {
    if (config.adminPassword) {
      services.auth.createUser("admin", "admin", config.adminPassword);
      log("seeded admin user");
    } else {
      console.warn(
        "[cch] KEIN BENUTZER vorhanden — beim ersten Start CCH_ADMIN_PASSWORD setzen (oder Demo-Modus nutzen).",
      );
    }
  }

  const ai = await services.configService.getAiSettings();
  if (!ai.model && !config.demo) {
    console.warn(
      "[cch] KEIN KI-MODELL konfiguriert — Runs werden fehlschlagen. Provider/Modell in der Verwaltung unter „Einstellungen“ setzen (oder CCH_PROVIDER/CCH_MODEL).",
    );
  }

  const app = await buildApp(services, config);
  queue.startWorker(config.queueConcurrency);

  // Retention + session sweeper: hourly.
  const sweep = async (): Promise<void> => {
    try {
      const purged = await retention.purgeExpired(
        await services.configService.getRetentionDays(config.retentionDays),
      );
      for (const itemId of purged) log(`retention: Vorgang ${itemId} bereinigt`);
      const sessions = await services.auth.purgeExpiredSessions();
      if (sessions > 0) log(`housekeeping: ${sessions} abgelaufene Sitzungen gelöscht`);
    } catch (error) {
      console.error("[cch] sweeper failed:", error);
    }
  };
  const sweeper = setInterval(() => void sweep(), 3600 * 1000);
  sweeper.unref();

  await app.listen({ port: config.port, host: config.host });
  log(`listening on http://${config.host}:${config.port}`);

  // ---- graceful shutdown ----------------------------------------------------
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`${signal} — fahre herunter (Wartezeit ${config.shutdownGraceS}s für aktive Läufe)`);
    clearInterval(sweeper);
    queue.stopWorker();
    try {
      // Stops accepting requests and closes websockets/keep-alive sessions.
      await app.close();
    } catch (error) {
      console.error("[cch] error while closing http server:", error);
    }

    const active = services.runs.activeRunIds();
    if (active.length > 0) {
      log(`warte auf ${active.length} aktive Läufe …`);
      await Promise.race([
        Promise.allSettled(active.map((runId) => services.runs.runCompletion(runId))),
        sleep(config.shutdownGraceS * 1000),
      ]);
    }
    const stillActive = services.runs.activeRunIds();
    if (stillActive.length > 0) {
      log(
        `${stillActive.length} Läufe noch aktiv — Prozess wird beendet; beim nächsten Start markiert crash-recovery sie als fehlgeschlagen.`,
      );
    } else {
      await services.db.close();
    }
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
