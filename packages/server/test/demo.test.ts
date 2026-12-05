import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AppServices, buildApp } from "../src/app.ts";
import { AuthService } from "../src/auth.ts";
import { ClientService } from "../src/client-service.ts";
import { loadConfig } from "../src/config.ts";
import { ConfigService } from "../src/config-service.ts";
import { Db } from "../src/db.ts";
import { DemoExecutor } from "../src/demo/demo-executor.ts";
import { buildDemoScripts } from "../src/demo/scripts.ts";
import { DEMO_ACCOUNTS, seedDemo } from "../src/demo/seed.ts";
import { ExportService } from "../src/export-service.ts";
import { ItemService } from "../src/item-service.ts";
import { QueueService } from "../src/queue.ts";
import { ReportingService } from "../src/reporting-service.ts";
import { type RunExecutor, RunService } from "../src/run-service.ts";
import { FileStore } from "../src/storage.ts";
import { WsHub } from "../src/ws.ts";

let app: FastifyInstance;
let services: AppServices;
let itemIds: Record<string, string>;
const csrf = { "x-cch-request": "1" };

async function login(name: string, password: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { name, password },
  });
  expect(res.statusCode).toBe(200);
  return res.cookies.find((c) => c.name === "cch_session")?.value ?? "";
}

async function waitForStatus(itemId: string, status: string, timeoutMs = 30_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const current = services.items.getItem(itemId)?.status;
    if (current === status) return current;
    if (Date.now() > deadline) return current ?? "(none)";
    await new Promise((r) => setTimeout(r, 200));
  }
}

beforeEach(async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "cch-demo-test-"));
  const db = new Db(dataDir);
  const store = new FileStore(dataDir, db);
  const configService = new ConfigService(db);
  const auth = new AuthService(db);
  const items = new ItemService(db, store);
  const ws = new WsHub();

  const demoExecutor = new DemoExecutor();
  const demoScripts = buildDemoScripts();
  const executor: RunExecutor = {
    model: () => {
      throw new Error("demo only");
    },
    streamFn: () => {
      throw new Error("demo only");
    },
    thinkingLevel: () => "medium",
  };
  const runs = new RunService(db, items, configService, () => {}, executor, {
    demoExecutor,
    demoScripts,
    demoAutoAnswerMs: 400,
  });
  const queue = new QueueService(db, items, runs);
  const exporter = new ExportService(db, items);
  const clients = new ClientService(db);
  const reporting = new ReportingService(db);
  services = {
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
  const config = {
    ...loadConfig({}),
    dataDir,
    demo: true,
    demoAutoAnswerMs: 400,
    webDistDir: undefined,
  };
  app = await buildApp(services, config);

  const seeded = await seedDemo(db, auth, items);
  itemIds = seeded.itemIds;
});

afterEach(async () => {
  await app.close();
});

describe("demo mode", () => {
  it("exposes demo info without authentication", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/demo/info" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { demo: boolean; accounts: Array<{ name: string }> };
    expect(body.demo).toBe(true);
    expect(body.accounts.map((a) => a.name)).toContain("anna");
  });

  it.each(Object.keys(buildDemoScripts()))(
    "runs scripted scenario „%s“ to awaiting_signoff",
    async (key) => {
      const cookie = await login("anna", DEMO_ACCOUNTS.find((a) => a.name === "anna")!.password);
      const itemId = itemIds[key]!;
      const start = await app.inject({
        method: "POST",
        url: `/api/v1/items/${itemId}/runs`,
        headers: { cookie: `cch_session=${cookie}`, ...csrf },
      });
      expect(start.statusCode).toBe(202);
      const finalStatus = await waitForStatus(itemId, "awaiting_signoff");
      expect(finalStatus).toBe("awaiting_signoff");

      const subs = await app.inject({
        method: "GET",
        url: `/api/v1/items/${itemId}/submissions`,
        headers: { cookie: `cch_session=${cookie}` },
      });
      const submissions = subs.json() as Array<{
        accepted: number;
        status: string;
        iff_json: string;
      }>;
      expect(submissions.some((s) => s.accepted === 1)).toBe(true);
    },
    60_000,
  );

  it("runs all six scenarios CONCURRENTLY without script bleed or lost runs", async () => {
    // Regression: bulk „Agenten starten“ fires all runs in parallel. The demo
    // executor must hand each run its own isolated script, otherwise only one
    // run completes.
    const cookie = await login("anna", "anna");
    const keys = Object.keys(itemIds);
    expect(keys.length).toBe(6);

    const starts = await Promise.all(
      keys.map((key) =>
        app.inject({
          method: "POST",
          url: `/api/v1/items/${itemIds[key]}/runs`,
          headers: { cookie: `cch_session=${cookie}`, ...csrf },
        }),
      ),
    );
    expect(starts.every((r) => r.statusCode === 202)).toBe(true);

    for (const key of keys) {
      const finalStatus = await waitForStatus(itemIds[key]!, "awaiting_signoff", 45_000);
      expect({ key, status: finalStatus }).toEqual({ key, status: "awaiting_signoff" });
    }

    // No script bleed: each item's accepted IFF matches its own scenario.
    const bestandsfall = services.db.sqlite
      .prepare("SELECT iff_json FROM iff_submissions WHERE work_item_id = ? AND accepted = 1")
      .get(itemIds["bestandsfall"]!) as { iff_json: string };
    const bestandsfallIff = JSON.parse(bestandsfall.iff_json) as {
      cases: Array<{ existing_case_number: string | null; debtors: unknown[] }>;
    };
    expect(bestandsfallIff.cases[0]?.existing_case_number).toBe("202618774");
    expect(bestandsfallIff.cases[0]?.debtors).toHaveLength(0);

    const sammelliste = services.db.sqlite
      .prepare("SELECT iff_json FROM iff_submissions WHERE work_item_id = ? AND accepted = 1")
      .get(itemIds["sammelliste-xlsx"]!) as { iff_json: string };
    const sammellisteIff = JSON.parse(sammelliste.iff_json) as {
      cases: Array<{ debtors: Array<{ name: { name1: string } }> }>;
    };
    expect(sammellisteIff.cases).toHaveLength(3);
    expect(sammellisteIff.cases[0]?.debtors[0]?.name.name1).toBe("Muster");
  }, 90_000);

  it("regelverstoß scenario shows a rejected first submission before acceptance", async () => {
    const cookie = await login("anna", "anna");
    const itemId = itemIds["regelverstoß"]!;
    await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: { cookie: `cch_session=${cookie}`, ...csrf },
    });
    await waitForStatus(itemId, "awaiting_signoff");
    const submissions = services.db.sqlite
      .prepare(
        "SELECT accepted FROM iff_submissions WHERE work_item_id = ? ORDER BY created_at, rowid",
      )
      .all(itemId) as Array<{ accepted: number }>;
    expect(submissions.map((s) => s.accepted)).toEqual([0, 1]);
  }, 60_000);

  it("sammelliste scenario creates a three-case IFF", async () => {
    const cookie = await login("anna", "anna");
    const itemId = itemIds["sammelliste-xlsx"]!;
    await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: { cookie: `cch_session=${cookie}`, ...csrf },
    });
    await waitForStatus(itemId, "awaiting_signoff");
    const submission = services.db.sqlite
      .prepare("SELECT iff_json FROM iff_submissions WHERE work_item_id = ? AND accepted = 1")
      .get(itemId) as { iff_json: string };
    const iff = JSON.parse(submission.iff_json) as { cases: unknown[] };
    expect(iff.cases).toHaveLength(3);
  }, 60_000);

  it("seeded monitoring history contains both experiment variants", async () => {
    const cookie = await login("lea", "lea");
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/monitoring/usage",
      headers: { cookie: `cch_session=${cookie}` },
    });
    const body = res.json() as { by_variant: Record<string, unknown> };
    expect(Object.keys(body.by_variant)).toContain("exp-prompt-v2:control");
    expect(Object.keys(body.by_variant)).toContain("exp-prompt-v2:tight-budget");
  });

  it("export includes the pre-seeded ready_for_export item after sign-off", async () => {
    const lea = await login("lea", "lea");
    // Sign off the awaiting_signoff item, then export everything ready.
    const item = services.items.listItems({ status: "awaiting_signoff" })[0]!;
    const signoff = await app.inject({
      method: "POST",
      url: `/api/v1/items/${item.id}/signoff`,
      headers: { cookie: `cch_session=${lea}`, ...csrf },
    });
    expect(signoff.statusCode).toBe(200);
    const exportRes = await app.inject({
      method: "POST",
      url: "/api/v1/export",
      headers: { cookie: `cch_session=${lea}`, ...csrf },
      payload: { all_ready: true },
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.payload.length).toBeGreaterThan(100);
  });
});
