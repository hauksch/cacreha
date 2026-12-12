/**
 * Production-readiness behaviors: auth hardening (hashed API keys, login rate
 * limit, session purge), crash recovery, global run concurrency, input caps
 * and the health endpoint.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validIffDocument } from "../../domain/test/iff-fixture.ts";
import { type AppServices, buildApp } from "../src/app.ts";
import { AuthService } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { Db } from "../src/db.ts";
import { recoverAfterCrash } from "../src/lifecycle.ts";
import { resetLoginRateLimit } from "../src/routes/auth-routes.ts";
import type { RunExecutor } from "../src/run-service.ts";
import { createAppServices } from "../src/services.ts";

const csrf = { "x-cch-request": "1" };
let app: FastifyInstance;
let services: AppServices;
let dataDir: string;
let faux: ReturnType<typeof fauxProvider>;

async function login(name: string, password: string): Promise<{ status: number; cookie: string }> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { name, password },
  });
  return {
    status: res.statusCode,
    cookie: res.cookies.find((c) => c.name === "cch_session")?.value ?? "",
  };
}

function authed(cookie: string): Record<string, string> {
  return { cookie: `cch_session=${cookie}`, ...csrf };
}

async function createItem(cookie: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/items",
    headers: authed(cookie),
    payload: {
      title: "Prod-Test",
      files: [
        {
          filename: "mail.eml",
          data_base64: Buffer.from(
            "From: a@b.de\r\nTo: c@d.de\r\nSubject: T\r\n\r\nRechnung 1.200,00 EUR Mandant 4711",
          ).toString("base64"),
        },
      ],
    },
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { id: string }).id;
}

function runExecutor(): RunExecutor {
  faux = fauxProvider({ models: [{ id: "case-agent-mock" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  return {
    model: () => faux.getModel() as never,
    streamFn: () => models.streamSimple.bind(models) as unknown as never,
    thinkingLevel: () => "medium",
  };
}

function scriptedRun(itemId: string): void {
  const iff = validIffDocument(itemId);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("ask_user", { question: "Bitte bestätigen." })], {
      stopReason: "toolUse" as const,
    }),
    fauxAssistantMessage([fauxToolCall("submit_iff", iff)], { stopReason: "toolUse" as const }),
    fauxAssistantMessage("ok", { stopReason: "stop" as const }),
  ]);
}

beforeEach(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "cch-prod-test-"));
  const config = {
    ...loadConfig({ CCH_MAX_CONCURRENT_RUNS: "1" }),
    dataDir,
    webDistDir: undefined,
  };
  const bootstrap = await createAppServices(config, {
    runExecutor: runExecutor(),
    broadcaster: () => {},
  });
  services = bootstrap.services;
  app = await buildApp(services, config);
  await services.auth.createUser("admin", "admin", "admin-pass");
  await services.auth.createUser("anna", "clerk", "anna-pass");
});

afterEach(async () => {
  resetLoginRateLimit();
  await app.close();
  await services.db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("auth hardening", () => {
  it("stores API keys only as hashes; rotated keys still authenticate", async () => {
    const admin = await login("admin", "admin-pass");
    const system = await services.auth.createUser("mailer", "system");
    const rotate = await app.inject({
      method: "POST",
      url: `/api/v1/users/${system.id}/api-key`,
      headers: authed(admin.cookie),
    });
    const key = (rotate.json() as { key: string }).key;
    const row = (await services.db.get("SELECT api_key, api_key_hash FROM users WHERE id = ?", [
      system.id,
    ])) as { api_key: string | null; api_key_hash: string };
    expect(row.api_key).toBeNull(); // plaintext never persisted
    expect(row.api_key_hash).not.toContain(key);
    expect(row.api_key_hash).toHaveLength(64);

    const probe = await app.inject({
      method: "GET",
      url: "/api/v1/items",
      headers: { authorization: `Bearer ${key}` },
    });
    expect(probe.statusCode).toBe(200);
  });

  it("migrates legacy plaintext keys at boot and keeps them working", async () => {
    const db = new Db(dataDir, { filename: "legacy.sqlite" });
    await db.ready();
    await db.run(
      "INSERT INTO users (id, name, role, api_key, created_at) VALUES ('usr_old', 'legacy', 'system', 'cch_plain', '2026-01-01')",
    );
    const auth = new AuthService(db);
    await auth.init(); // re-hashes legacy plaintext keys
    const row = (await db.get("SELECT api_key, api_key_hash FROM users WHERE id = 'usr_old'")) as {
      api_key: string | null;
      api_key_hash: string;
    };
    expect(row.api_key).toBeNull();
    expect(row.api_key_hash).toHaveLength(64);
    expect((await auth.authenticateRequest(undefined, "Bearer cch_plain"))?.name).toBe("legacy");
    await db.close();
  });

  it("rate-limits failed logins per IP", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await login("anna", "wrong");
      expect(res.status).toBe(401);
    }
    const blocked = await login("anna", "anna-pass"); // even correct credentials
    expect(blocked.status).toBe(429);
  });

  it("purges expired sessions", async () => {
    const user = await services.auth.createUser("u1", "clerk", "pw");
    const now = Date.now();
    await services.db.run(
      "INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      [
        "ses_expired",
        user.id,
        new Date(now - 7200_000).toISOString(),
        new Date(now - 3600_000).toISOString(),
      ],
    );
    await services.db.run(
      "INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      ["ses_valid", user.id, new Date(now).toISOString(), new Date(now + 3600_000).toISOString()],
    );
    const purged = await services.auth.purgeExpiredSessions();
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(
      await services.db.get("SELECT id FROM sessions WHERE id = 'ses_expired'"),
    ).toBeUndefined();
    expect(await services.db.get("SELECT id FROM sessions WHERE id = 'ses_valid'")).toBeDefined();
  });
});

describe("crash recovery", () => {
  it("marks stuck runs, jobs and items failed so they are startable again", async () => {
    const clerk = await login("anna", "anna-pass");
    const itemId = await createItem(clerk.cookie);

    // Simulate a crash mid-run: transient states everywhere.
    await services.db.run("UPDATE work_items SET status = 'running' WHERE id = ?", [itemId]);
    await services.db.run(
      "INSERT INTO agent_runs (id, work_item_id, user_id, model, thinking_level, status, started_at) VALUES ('run_stuck', ?, 'u', 'm', 'medium', 'running', ?)",
      [itemId, new Date().toISOString()],
    );
    await services.db.run(
      "INSERT INTO queue_jobs (id, kind, payload_json, status, created_at, started_at) VALUES ('job_stuck', 'run', '{}', 'running', ?, ?)",
      [new Date().toISOString(), new Date().toISOString()],
    );

    // Before recovery the item cannot be started.
    const blocked = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: authed(clerk.cookie),
    });
    expect(blocked.statusCode).toBe(409);

    const result = await recoverAfterCrash(services.db, services.items);
    expect(result.runsFailed).toBe(1);
    expect(result.jobsFailed).toBe(1);
    expect(result.itemsFailed).toBeGreaterThanOrEqual(1);
    expect((await services.items.getItem(itemId))?.status).toBe("failed");

    const restart = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: authed(clerk.cookie),
    });
    expect(restart.statusCode).toBe(202);
  });
});

describe("guardrails", () => {
  it("caps simultaneous runs (CCH_MAX_CONCURRENT_RUNS=1): second start is refused until the first finishes", async () => {
    const clerk = await login("anna", "anna-pass");
    const first = await createItem(clerk.cookie);
    const second = await createItem(clerk.cookie);

    scriptedRun(first);
    const runA = await app.inject({
      method: "POST",
      url: `/api/v1/items/${first}/runs`,
      headers: authed(clerk.cookie),
    });
    expect(runA.statusCode).toBe(202);

    // The run stalls in ask_user (no auto-answer in tests) → slot occupied.
    let questionId = "";
    for (let i = 0; i < 40 && !questionId; i++) {
      await new Promise((r) => setTimeout(r, 100));
      questionId =
        (await services.items.messagesFor(first)).find((m) => m.kind === "question")?.id ?? "";
    }
    expect(questionId).not.toBe("");

    const refused = await app.inject({
      method: "POST",
      url: `/api/v1/items/${second}/runs`,
      headers: authed(clerk.cookie),
    });
    expect(refused.statusCode).toBe(409);
    expect((refused.json() as { error: string }).error).toContain("parallele Läufe");

    const answer = await app.inject({
      method: "POST",
      url: `/api/v1/items/${first}/messages`,
      headers: authed(clerk.cookie),
      payload: { content: "Bestätigt.", message_id: questionId },
    });
    expect(answer.statusCode).toBe(200);
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if ((await services.items.getItem(first))?.status === "awaiting_signoff") break;
    }

    const retry = await app.inject({
      method: "POST",
      url: `/api/v1/items/${second}/runs`,
      headers: authed(clerk.cookie),
    });
    expect(retry.statusCode).toBe(202);
  });

  it("rejects oversized chat messages", async () => {
    const clerk = await login("anna", "anna-pass");
    const itemId = await createItem(clerk.cookie);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/messages`,
      headers: authed(clerk.cookie),
      payload: { content: "x".repeat(8001) },
    });
    expect(res.statusCode).toBe(400);
    const ok = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/messages`,
      headers: authed(clerk.cookie),
      payload: { content: "y".repeat(8000) },
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe("health endpoint", () => {
  it("answers unauthenticated with status and version", async () => {
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { status: string; version: string; uptime_s: number };
    expect(body.status).toBe("ok");
    expect(typeof body.uptime_s).toBe("number");
  });
});
