import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AppServices, buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createAppServices } from "../src/services.ts";
import { ensurePgTestDatabase, pgDriverFields } from "./helpers-pg.ts";

let app: FastifyInstance;
let services: AppServices;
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

function authed(cookie: string): Record<string, string> {
  return { cookie: `cch_session=${cookie}`, ...csrf };
}

let dataDir: string;

beforeEach(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "cch-admin-test-"));
  const databaseUrl = await ensurePgTestDatabase("cch_test_adminrep", { recreate: true });
  const config = {
    ...loadConfig({}),
    dataDir,
    webDistDir: undefined,
    ...pgDriverFields(databaseUrl),
  };
  const bootstrap = await createAppServices(config, {
    runExecutor: {
      model: () => {
        throw new Error("no llm");
      },
      streamFn: () => {
        throw new Error("no llm");
      },
      thinkingLevel: () => "medium",
    },
    broadcaster: () => {},
  });
  services = bootstrap.services;
  app = await buildApp(services, config);

  await services.auth.createUser("admin", "admin", "admin-pass");
  await services.auth.createUser("mailer", "system");
});

afterEach(async () => {
  await app.close();
  await services.db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("user management", () => {
  it("detailed list, patch, disable, and api key rotation are admin-only and functional", async () => {
    const admin = await login("admin", "admin-pass");
    const mailer = (await services.auth.listUsers()).find((u) => u.name === "mailer")!;

    const detailed = await app.inject({
      method: "GET",
      url: "/api/v1/users/detailed",
      headers: authed(admin),
    });
    expect(detailed.statusCode).toBe(200);
    const users = detailed.json() as Array<{
      id: string;
      name: string;
      role: string;
      hasApiKey: boolean;
    }>;
    expect(users.find((u) => u.name === "mailer")?.hasApiKey).toBe(true);

    // role change + password reset
    const clerk = await services.auth.createUser("temp-clerk", "clerk", "old-pass");
    const patched = await app.inject({
      method: "PATCH",
      url: `/api/v1/users/${clerk.id}`,
      headers: authed(admin),
      payload: { role: "teamleader", password: "new-pass" },
    });
    expect(patched.statusCode).toBe(200);
    const loginWithNew = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { name: "temp-clerk", password: "new-pass" },
    });
    expect(loginWithNew.statusCode).toBe(200);
    expect((loginWithNew.json() as { user: { role: string } }).user.role).toBe("teamleader");

    // disable kills sessions and blocks login
    await login("temp-clerk", "new-pass");
    const disabled = await app.inject({
      method: "PATCH",
      url: `/api/v1/users/${clerk.id}`,
      headers: authed(admin),
      payload: { disabled: true },
    });
    expect(disabled.statusCode).toBe(200);
    const loginAfterDisable = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { name: "temp-clerk", password: "new-pass" },
    });
    expect(loginAfterDisable.statusCode).toBe(401);

    // api key rotation for the system user: old key invalid, new key works.
    // Keys are stored hashed, so the plaintext is only available from the
    // rotation response — rotate once up front to capture the current key.
    const initial = await app.inject({
      method: "POST",
      url: `/api/v1/users/${mailer.id}/api-key`,
      headers: authed(admin),
    });
    expect(initial.statusCode).toBe(200);
    const oldKey = (initial.json() as { key: string }).key;
    const rotate = await app.inject({
      method: "POST",
      url: `/api/v1/users/${mailer.id}/api-key`,
      headers: authed(admin),
    });
    expect(rotate.statusCode).toBe(200);
    const newKey = (rotate.json() as { key: string }).key;
    expect(newKey).not.toBe(oldKey);
    const withOld = await app.inject({
      method: "GET",
      url: "/api/v1/items",
      headers: { authorization: `Bearer ${oldKey}` },
    });
    expect(withOld.statusCode).toBe(401);
    const withNew = await app.inject({
      method: "GET",
      url: "/api/v1/items",
      headers: { authorization: `Bearer ${newKey}` },
    });
    expect(withNew.statusCode).toBe(200);
  });
});

describe("client master data", () => {
  it("creates, lists, patches and deletes clients", async () => {
    const admin = await login("admin", "admin-pass");
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/clients",
      headers: authed(admin),
      payload: { clientno: "4712", name: "Beispiel Inkasso", settings: { crn_suffix: "221" } },
    });
    expect(created.statusCode).toBe(201);
    const client = created.json() as {
      id: string;
      clientno: string;
      settings: Record<string, unknown>;
    };
    expect(client.clientno).toBe("4712");
    expect(client.settings.crn_suffix).toBe("221");

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/v1/clients/${client.id}`,
      headers: authed(admin),
      payload: { name: "Beispiel Inkasso GmbH" },
    });
    expect((patched.json() as { name: string }).name).toBe("Beispiel Inkasso GmbH");

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/v1/clients/${client.id}`,
      headers: authed(admin),
    });
    expect(removed.statusCode).toBe(200);
  });
});

describe("config and experiment status", () => {
  it("patches retention days", async () => {
    const admin = await login("admin", "admin-pass");
    const patched = await app.inject({
      method: "PATCH",
      url: "/api/v1/config",
      headers: authed(admin),
      payload: { retentionDays: 30 },
    });
    expect((patched.json() as { retentionDays: number }).retentionDays).toBe(30);
  });

  it("pauses and reactivates an experiment", async () => {
    const admin = await login("admin", "admin-pass");
    await services.runs.setExperiments([
      {
        id: "exp-admin-test",
        name: "test",
        status: "active",
        trafficSplit: 1,
        variants: [{ key: "control", weight: 100 }],
      },
    ]);
    const paused = await app.inject({
      method: "POST",
      url: "/api/v1/experiments/exp-admin-test/status",
      headers: authed(admin),
      payload: { status: "paused" },
    });
    expect(paused.statusCode).toBe(200);
    expect((await services.runs.listExperiments())[0]?.status).toBe("paused");
  });
});

describe("reporting", () => {
  async function seedScenarioRun(
    db: import("../src/db.ts").Db,
    variant: string,
    accepted: boolean,
    hoursAgo: number,
  ): Promise<void> {
    const runId = `run_${crypto.randomUUID().replaceAll("-", "")}`;
    await db.run(
      `INSERT INTO agent_runs (id, work_item_id, variant_key, model, thinking_level, status, started_at, finished_at, usage_json, turns, experiment_id)
       VALUES (?, 'report-history', ?, 'demo-agent', ?, ?, ?, ?, ?, 4, 'exp-report')`,
      [
        runId,
        variant,
        "medium",
        accepted ? "accepted" : "awaiting_user",
        new Date(Date.now() - hoursAgo * 3600e3).toISOString(),
        new Date(Date.now() - (hoursAgo - 1) * 3600e3).toISOString(),
        JSON.stringify({ input: 20000, output: 1500, cost: 0.02, totalTokens: 21500 }),
      ],
    );
    if (!accepted) {
      await db.run(
        "INSERT INTO iff_submissions (id, work_item_id, run_id, iff_json, rule_json, accepted, status, created_at) VALUES (?, 'report-history', ?, '{}', ?, 0, 'rejected', ?)",
        [
          `sub_${crypto.randomUUID().replaceAll("-", "")}`,
          runId,
          JSON.stringify({ violations: [{ rule_id: "R-BALANCE-EXCEEDED" }] }),
          new Date().toISOString(),
        ],
      );
    }
  }

  it("computes per-variant acceptance rates, significance leader and overview buckets", async () => {
    // Placeholder FK target + deterministic scenario: control never accepts,
    // treatment always accepts — the report must name the leader.
    await services.db.run(
      "INSERT INTO work_items (id, title, status, source, created_at, updated_at, metadata, attachment_types) VALUES ('report-history', 'Report-Verlauf', 'exported', 'api', ?, ?, '{}', '[]')",
      [new Date().toISOString(), new Date().toISOString()],
    );
    await services.runs.setExperiments([
      {
        id: "exp-report",
        name: "Report-Test",
        status: "done",
        trafficSplit: 1,
        variants: [
          { key: "control", weight: 50 },
          { key: "treatment", weight: 50 },
        ],
      },
    ]);
    for (let i = 0; i < 8; i++) await seedScenarioRun(services.db, "control", false, 20 + i);
    for (let i = 0; i < 8; i++) await seedScenarioRun(services.db, "treatment", true, 20 + i);

    const admin = await login("admin", "admin-pass");
    const report = await app.inject({
      method: "GET",
      url: "/api/v1/reporting/experiments/exp-report/report",
      headers: authed(admin),
    });
    expect(report.statusCode).toBe(200);
    const body = report.json() as {
      controlKey: string;
      variants: Array<{
        key: string;
        runs: number;
        acceptanceRate: number;
        avgRejections: number;
        violations: Record<string, number>;
      }>;
      comparison: { significant: boolean; leader: string | null; delta: number };
    };
    const control = body.variants.find((v) => v.key === "control")!;
    const treatment = body.variants.find((v) => v.key === "treatment")!;
    expect(control.runs).toBe(8);
    expect(control.acceptanceRate).toBeCloseTo(0, 5);
    expect(treatment.acceptanceRate).toBeCloseTo(1, 5);
    expect(control.avgRejections).toBe(1);
    expect(control.violations["R-BALANCE-EXCEEDED"]).toBe(8);
    expect(body.comparison.significant).toBe(true);
    expect(body.comparison.leader).toBe("treatment");
    expect(body.comparison.delta).toBeCloseTo(1, 5);

    const overview = await app.inject({
      method: "GET",
      url: "/api/v1/reporting/overview?days=14",
      headers: authed(admin),
    });
    const overviewBody = overview.json() as {
      totals: { runs: number };
      daily: Array<{ runs: number; accepted: number }>;
      byModel: Array<{ model: string; runs: number }>;
    };
    expect(overviewBody.totals.runs).toBe(16);
    // Regression: daily buckets must not double-count rows.
    const dailyRuns = overviewBody.daily.reduce((sum, d) => sum + d.runs, 0);
    expect(dailyRuns).toBe(16);
    const dailyAccepted = overviewBody.daily.reduce((sum, d) => sum + d.accepted, 0);
    expect(dailyAccepted).toBe(8);
    expect(overviewBody.daily.length).toBeGreaterThan(0);
    expect(overviewBody.byModel[0]?.model).toBe("demo-agent");
  });
});
