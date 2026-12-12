import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../app.ts";
import { loadConfig } from "../config.ts";
import { createZaiInferenceExecutor } from "../inference/zai-executor.ts";
import type { RunExecutor } from "../run-service.ts";
import { createAppServices } from "../services.ts";
import { DemoExecutor } from "./demo-executor.ts";
import { buildDemoScripts, type DemoScript } from "./scripts.ts";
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
   3. „Eingescannte Anfrage“ → OCR liest den Scan,
      Bestätigung per Rückfrage (Auto-Antwort möglich)
   4. „Zahlungseingang RE-2026-100“ → Regelverstoß → Korrektur
   5. „Mahnung Gesamtschuldner“ → SG-Debitor + Subdebitoren
   6. „Bestandsfall AZ 202618774“ → bestehender Fall
   7. „Sammelliste“ → 3 Fälle aus einem Vorgang
   8. Verwaltung → Monitoring (A/B-Vergleich) → Export ZIP
════════════════════════════════════════════════════════════
`;

async function main(): Promise<void> {
  const inferenceDemo = process.argv.includes("--inference-demo");
  const port = Number(process.env.CCH_PORT ?? 8420);
  const host = process.env.CCH_HOST ?? "127.0.0.1";

  // Fail BEFORE wiping data/demo: a second demo instance must never destroy
  // the first one's database and files (rmSync runs later in this boot).
  const portFree = await new Promise<boolean>((resolve) => {
    const probe = createConnection({ port, host }, () => {
      probe.destroy();
      resolve(false);
    });
    probe.once("error", () => resolve(true));
    probe.setTimeout(1500, () => {
      probe.destroy();
      resolve(true);
    });
  });
  if (!portFree) {
    console.error(
      `Port ${port} ist belegt — es läuft bereits eine Instanz. Diese Demo würde data/demo überschreiben. ` +
        `Erste Instanz stoppen oder CCH_PORT setzen.`,
    );
    process.exit(1);
  }

  // Repo root, independent of the process cwd (npm run executes there, but be safe).
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
  const base = process.env.CCH_DATA_DIR ?? path.join(repoRoot, "data");
  const dataDir = path.join(base, "demo");
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });

  // Serve the built SPA unless overridden; a demo without UI is pointless, so
  // fail loudly with the fix instead of 404ing every route.
  const webDistDir = process.env.CCH_WEB_DIST ?? path.join(repoRoot, "packages", "web", "dist");
  if (!existsSync(webDistDir)) {
    console.error(`Web-Frontend nicht gefunden unter ${webDistDir}`);
    console.error("Bitte zuerst `npm run build` im Repository-Root ausführen.");
    process.exit(1);
  }

  const config = {
    ...loadConfig(),
    dataDir,
    demo: true,
    demoAutoAnswerMs: Number(process.env.CCH_DEMO_AUTOANSWER_MS ?? 15_000),
    port,
    host,
  };

  // --inference-demo: runs execute against the real model (z.ai glm-5.3-flash,
  // high reasoning). The API key is read from the secrets file at startup;
  // contents are never logged.
  let runExecutor: RunExecutor | undefined;
  let demoExecutor: DemoExecutor | undefined;
  let demoScripts: Record<string, DemoScript> | undefined;
  if (inferenceDemo) {
    const keyFile =
      process.env.CCH_API_KEY_FILE ?? path.join(repoRoot, "secrets", "zai-anthropic.key");
    if (!existsSync(keyFile)) {
      console.error(`--inference-demo: API-Key-Datei nicht gefunden: ${keyFile}`);
      process.exit(1);
    }
    process.env.ZAI_API_KEY = readFileSync(keyFile, "utf8").trim();
    runExecutor = createZaiInferenceExecutor({ thinkingLevel: "high" });
    console.log("inference demo: echte LLM-Runs aktiv (z.ai glm-5.3-flash, high reasoning)");
  } else {
    demoExecutor = new DemoExecutor();
    demoScripts = buildDemoScripts();
  }

  const { services, queue } = await createAppServices(config, {
    runExecutor: runExecutor ?? {
      model: () => {
        throw new Error("demo mode: nur skriptierte Vorgänge ausführen");
      },
      streamFn: () => {
        throw new Error("demo mode");
      },
      thinkingLevel: () => "medium",
    },
    demo: true,
    demoExecutor,
    demoScripts,
    demoAutoAnswerMs: config.demoAutoAnswerMs,
    demoInfo: {
      accounts: DEMO_ACCOUNTS.map(({ name, role, password }) => ({ name, role, password })),
    },
  });

  await seedDemo(services.db, services.auth, services.items);

  const app = await buildApp(services, { ...config, webDistDir });
  queue.startWorker(config.queueConcurrency);
  await app.listen({ port: config.port, host: config.host });

  console.log(CHEATSHEET);
  if (inferenceDemo) {
    console.log(
      "MODUS: --inference-demo — Runs nutzen das echte Modell (Kosten!). Reset durch Neustart.",
    );
  }
  console.log(`demo listening on http://${config.host}:${config.port} (frontend: ${webDistDir})`);
  const { exec } = await import("node:child_process");
  exec(`xdg-open http://${config.host}:${config.port}`, () => {});
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
