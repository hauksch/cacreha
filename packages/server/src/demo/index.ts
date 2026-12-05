import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type AppServices, buildApp } from "../app.ts";
import { AuthService } from "../auth.ts";
import { ClientService } from "../client-service.ts";
import { loadConfig } from "../config.ts";
import { ConfigService } from "../config-service.ts";
import { Db } from "../db.ts";
import { ExportService } from "../export-service.ts";
import { ItemService } from "../item-service.ts";
import { QueueService } from "../queue.ts";
import { ReportingService } from "../reporting-service.ts";
import { RunService } from "../run-service.ts";
import { FileStore } from "../storage.ts";
import { WsHub } from "../ws.ts";
import { DemoExecutor } from "./demo-executor.ts";
import { buildDemoScripts } from "./scripts.ts";
import { DEMO_ACCOUNTS, seedDemo } from "./seed.ts";

const CHEATSHEET = `
════════════════════════════════════════════════════════════
 casecreationharness — DEMO (offline, deterministisch, reset
 durch Neustart)
════════════════════════════════════════════════════════════
 Zugänge (Passwort = Benutzername):
   admin  (Admin)      lea (Teamleitung)
   anna  (Sachbearbeitung)        ben (Sachbearbeitung)

 Ablauf (docs/DEMO.md):
   1. Als lea anmelden → Vorgangsliste
   2. „Rechnung RE-2026-041“ → Agent starten → Werkzeug-Stream
      erzählen → Freigabe-Karte → Sign-off
   3. „Eingescannte Anfrage“ → Agent startet → Rückfrage
      beantworten (Auto-Antwort greift nach kurzem Warten)
   4. „Zahlungseingang RE-2026-100“ → Regelverstoß → Korrektur
   5. „Mahnung Gesamtschuldner“ → SG-Debitor + Subdebitoren
   6. „Bestandsfall AZ 202618774“ → bestehender Fall
   7. „Sammelliste“ → 3 Fälle aus einem Vorgang
   8. Verwaltung → Monitoring (A/B-Vergleich) → Export ZIP
════════════════════════════════════════════════════════════
`;

async function main(): Promise<void> {
  // Repo root, independent of the process cwd (npm run executes there, but be safe).
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
  const base = process.env.CCH_DATA_DIR ?? path.join(repoRoot, "data");
  const dataDir = path.join(base, "demo");
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });

  // Serve the built SPA unless overridden; a demo without UI is pointless, so
  // fail loudly with the fix instead of 404ing every route.
  const webDistDir = process.env.CCH_WEB_DIST ?? path.join(repoRoot, "packages", "web", "dist");
  if (!existsSync(path.join(webDistDir, "index.html"))) {
    console.error(`Web-Frontend nicht gefunden unter ${webDistDir}`);
    console.error("Bitte zuerst `npm run build` im Repository-Root ausführen.");
    process.exit(1);
  }

  const config = {
    ...loadConfig(),
    dataDir,
    demo: true,
    demoAutoAnswerMs: Number(process.env.CCH_DEMO_AUTOANSWER_MS ?? 15_000),
  };
  const db = new Db(dataDir);
  const store = new FileStore(dataDir, db);
  const configService = new ConfigService(db);
  const auth = new AuthService(db);
  const items = new ItemService(db, store);
  const ws = new WsHub();

  const demoExecutor = new DemoExecutor();
  const demoScripts = buildDemoScripts();
  const runs = new RunService(
    db,
    items,
    configService,
    (itemId, envelope) => ws.broadcast(itemId, envelope),
    // Production executor: absent in demo — scripted items are the only runs.
    {
      model: () => {
        throw new Error("demo mode: nur skriptierte Vorgänge ausführen");
      },
      streamFn: () => {
        throw new Error("demo mode");
      },
      thinkingLevel: () => "medium",
    },
    { demoExecutor, demoScripts, demoAutoAnswerMs: config.demoAutoAnswerMs },
  );
  const queue = new QueueService(db, items, runs);
  const exporter = new ExportService(db, items);
  const clients = new ClientService(db);
  const reporting = new ReportingService(db);

  await seedDemo(db, auth, items);

  const services: AppServices = {
    db,
    auth,
    items,
    runs,
    queue,
    export: exporter,
    ws,
    configService,
    store,
    clients,
    reporting,
    demoInfo: {
      accounts: DEMO_ACCOUNTS.map(({ name, role, password }) => ({ name, role, password })),
    },
  };
  const app = await buildApp(services, { ...config, webDistDir });
  queue.startWorker(config.queueConcurrency);
  await app.listen({ port: config.port, host: config.host });

  console.log(CHEATSHEET);
  console.log(`demo listening on http://${config.host}:${config.port} (frontend: ${webDistDir})`);
  const { exec } = await import("node:child_process");
  exec(`xdg-open http://${config.host}:${config.port}`, () => {});
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
