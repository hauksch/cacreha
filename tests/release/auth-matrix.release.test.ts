import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../packages/server/src/app.ts";
import { loadConfig } from "../../packages/server/src/config.ts";
import { createAppServices } from "../../packages/server/src/services.ts";

/**
 * Systematic endpoint auth sweep for release preparation. The route table
 * below MUST list every registered /api route (the sync assertions at the
 * bottom fail when a route is added without a matrix entry — e.g. a new
 * endpoint shipping without a deliberate role decision).
 *
 * Assertions per route:
 *  - mutating routes without the CSRF header → 403 (before auth)
 *  - unauthenticated (with CSRF) → 401, public routes → not 401
 *  - clerk on admin/teamleader routes → 403
 *  - clerk on clerk routes → passes the gate (any non-401/403 answer)
 *  - admin passes everywhere
 */

type Access = "public" | "clerk" | "teamleader" | "admin";

const MATRIX: Array<{ method: string; url: string; access: Access; mutating?: boolean }> = [
  // auth
  { method: "POST", url: "/api/v1/auth/login", access: "public", mutating: true },
  { method: "POST", url: "/api/v1/auth/logout", access: "clerk", mutating: true },
  { method: "GET", url: "/api/v1/auth/me", access: "clerk" },
  { method: "GET", url: "/api/v1/demo/info", access: "public" },
  // items
  { method: "POST", url: "/api/v1/items", access: "clerk", mutating: true },
  { method: "GET", url: "/api/v1/items", access: "clerk" },
  { method: "GET", url: "/api/v1/items/:id", access: "clerk" },
  { method: "PATCH", url: "/api/v1/items/:id", access: "clerk", mutating: true, assigned: true },
  { method: "POST", url: "/api/v1/items/:id/files", access: "clerk", mutating: true, assigned: true },
  { method: "GET", url: "/api/v1/items/:id/messages", access: "clerk" },
  { method: "GET", url: "/api/v1/items/:id/tool-calls", access: "clerk" },
  { method: "GET", url: "/api/v1/items/:id/export-preview", access: "clerk" },
  { method: "POST", url: "/api/v1/items/:id/messages", access: "clerk", mutating: true, assigned: true },
  { method: "POST", url: "/api/v1/items/:id/runs", access: "clerk", mutating: true, assigned: true },
  { method: "POST", url: "/api/v1/items/:id/signoff", access: "clerk", mutating: true, assigned: true },
  { method: "POST", url: "/api/v1/items/:id/revoke-signoff", access: "clerk", mutating: true, assigned: true },
  { method: "POST", url: "/api/v1/items/:id/assign", access: "teamleader", mutating: true },
  { method: "DELETE", url: "/api/v1/items/:id", access: "clerk", mutating: true },
  { method: "GET", url: "/api/v1/items/:id/submissions", access: "clerk" },
  { method: "GET", url: "/api/v1/items/:id/docs/:docId", access: "clerk" },
  { method: "GET", url: "/api/v1/items/:id/files/:docId/content", access: "clerk" },
  { method: "GET", url: "/api/v1/items/:id/files/:docId/mail-html", access: "clerk" },
  { method: "GET", url: "/api/v1/items/:id/files/:docId/grid", access: "clerk" },
  { method: "GET", url: "/api/v1/items/:id/trace", access: "admin" },
  { method: "GET", url: "/api/v1/runs/:id", access: "clerk" },
  // users / clients
  { method: "GET", url: "/api/v1/users", access: "clerk" },
  { method: "GET", url: "/api/v1/users/detailed", access: "admin" },
  { method: "POST", url: "/api/v1/users", access: "admin", mutating: true },
  { method: "PATCH", url: "/api/v1/users/:id", access: "admin", mutating: true },
  { method: "POST", url: "/api/v1/users/:id/api-key", access: "admin", mutating: true },
  { method: "GET", url: "/api/v1/clients", access: "clerk" },
  { method: "POST", url: "/api/v1/clients", access: "admin", mutating: true },
  { method: "PATCH", url: "/api/v1/clients/:id", access: "admin", mutating: true },
  { method: "DELETE", url: "/api/v1/clients/:id", access: "admin", mutating: true },
  // config
  { method: "GET", url: "/api/v1/config", access: "admin" },
  { method: "PATCH", url: "/api/v1/config", access: "admin", mutating: true },
  { method: "POST", url: "/api/v1/config/event-codes", access: "admin", mutating: true },
  { method: "GET", url: "/api/v1/config/event-codes", access: "clerk" },
  { method: "GET", url: "/api/v1/config/ai", access: "admin" },
  { method: "PATCH", url: "/api/v1/config/ai", access: "admin", mutating: true },
  { method: "GET", url: "/api/v1/config/export-adapter", access: "admin" },
  { method: "PUT", url: "/api/v1/config/export-adapter", access: "admin", mutating: true },
  { method: "POST", url: "/api/v1/config/export-adapter/test", access: "admin", mutating: true },
  { method: "POST", url: "/api/v1/config/prompt-preview", access: "admin", mutating: true },
  { method: "GET", url: "/api/v1/config/number-hints", access: "admin" },
  { method: "PATCH", url: "/api/v1/config/number-hints", access: "admin", mutating: true },
  // experiments
  { method: "GET", url: "/api/v1/experiments", access: "clerk" },
  { method: "POST", url: "/api/v1/experiments", access: "admin", mutating: true },
  { method: "POST", url: "/api/v1/experiments/:id/status", access: "admin", mutating: true },
  // queue
  { method: "POST", url: "/api/v1/queue/runs", access: "teamleader", mutating: true },
  { method: "GET", url: "/api/v1/queue/jobs", access: "clerk" },
  // export / monitoring / reporting / audit
  { method: "POST", url: "/api/v1/export", access: "teamleader", mutating: true },
  { method: "GET", url: "/api/v1/monitoring/usage", access: "teamleader" },
  { method: "GET", url: "/api/v1/monitoring/tools", access: "teamleader" },
  { method: "GET", url: "/api/v1/monitoring/violations", access: "teamleader" },
  { method: "GET", url: "/api/v1/reporting/overview", access: "teamleader" },
  { method: "GET", url: "/api/v1/reporting/experiments/:id/report", access: "teamleader" },
  { method: "GET", url: "/api/v1/audit", access: "admin" },
];

const PUBLIC = new Set(MATRIX.filter((m) => m.access === "public").map(routeKey));
const MIN_ROLE: Record<string, number> = { public: 0, clerk: 1, teamleader: 2, admin: 3 };
const ROLE_RANK: Record<string, number> = { system: 0, clerk: 1, teamleader: 2, admin: 3 };

function routeKey(m: { method: string; url: string }): string {
  return `${m.method} ${m.url}`;
}

function fillParams(url: string): string {
  return url
    .replace(":id", "x")
    .replace(":docId", "x")
    .replace(":runId", "x")
    .replace(":fileId", "x");
}

let app: Awaited<ReturnType<typeof buildApp>>;
let cookies: Record<string, string>;
const collected: Array<{ method: string; url: string }> = [];

beforeEach(async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "cch-release-matrix-"));
  const config = { ...loadConfig({}), dataDir, webDistDir: undefined };
  const { services } = createAppServices(config, {
    runExecutor: dummyExecutor(),
    broadcaster: () => {},
  });
  services.auth.createUser("admin", "admin", "admin-pass");
  services.auth.createUser("anna", "clerk", "anna-pass");
  services.auth.createUser("lea", "teamleader", "lea-pass");
  app = await buildApp(
    services,
    config,
    (route) => collected.push({ method: route.method, url: route.url }),
  );
  await app.ready();
  cookies = {
    admin: await login("admin", "admin-pass"),
    clerk: await login("anna", "anna-pass"),
    teamleader: await login("lea", "lea-pass"),
  };
  const me = await app.inject({
    method: "GET",
    url: "/api/v1/auth/me",
    headers: authed(cookies.admin),
  });
  console.log("DEBUG beforeEach me:", me.statusCode, me.body.slice(0, 120), "cookie:", cookies.admin.slice(0, 24));
});

afterEach(async () => {
  await app.close();
});

import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import type { RunExecutor } from "../../packages/server/src/run-service.ts";

function dummyExecutor(): RunExecutor {
  const faux = fauxProvider({ models: [{ id: "case-agent-mock" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  return {
    model: () => faux.getModel() as never,
    streamFn: () => models.streamSimple.bind(models) as unknown as never,
    thinkingLevel: () => "medium",
  };
}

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
  return { cookie: `cch_session=${cookie}`, "x-cch-request": "1" };
}

describe("release: endpoint auth matrix", () => {
  it("matrix is in sync with the registered route table", async () => {
    const apiRoutes = collected
      .filter((r) => r.url.startsWith("/api/v1") && r.method !== "HEAD")
      .map(routeKey)
      .sort();
    const matrixKeys = MATRIX.map(routeKey).sort();
    expect(apiRoutes, "routes missing from the MATRIX").toEqual(matrixKeys);
  });

  it("every route enforces its matrix role (unauth/clerk/teamleader/admin sweep)", async () => {
    for (const entry of MATRIX) {
      const url = fillParams(entry.url);
      const mutating = entry.mutating === true;
      const rank = MIN_ROLE[entry.access];

      // CSRF sweep: mutating routes refuse requests without the header,
      // before any authentication.
      if (mutating && entry.url !== "/api/v1/auth/login") {
        const noCsrf = await app.inject({
          method: entry.method as "GET",
          url,
        });
        if (noCsrf.statusCode !== 403) {
          console.log(
            `DEBUG noCsrf ${routeKey(entry)}: ${noCsrf.statusCode} ${noCsrf.body.slice(0, 100)}`,
          );
        }
        expect(noCsrf.statusCode, `${routeKey(entry)} without CSRF`).toBe(403);
      }

      // Unauthenticated (with CSRF): public passes, everything else 401.
      const unauth = await app.inject({
        method: entry.method as "GET",
        url,
        headers: mutating ? { "x-cch-request": "1" } : undefined,
      });
      if (entry.access === "public") {
        expect(unauth.statusCode, `${routeKey(entry)} public`).toBeLessThan(401);
      } else {
        expect(unauth.statusCode, `${routeKey(entry)} unauthenticated`).toBe(401);
      }

      // Role sweep: each role session must pass or be refused per matrix.
      // Side-effectful routes are skipped here (their CSRF + unauth checks
      // still ran above) — logout would destroy the sweep's own sessions.
      if (entry.url === "/api/v1/auth/logout") continue;
      for (const [role, cookie] of Object.entries(cookies)) {
        const res = await app.inject({
          method: entry.method as "GET",
          url,
          headers: authed(cookie),
        });
        // requireAssigned routes 403 on the dummy item id for every role —
        // only the 401 enforcement is asserted there (business rule lives in
        // the lifecycle suite).
        const passesGate = (code: number): boolean =>
          entry.assigned ? code !== 401 : ![401, 403].includes(code);
        if (ROLE_RANK[role] >= rank) {
          expect(
            passesGate(res.statusCode),
            `${routeKey(entry)} as ${role}: unexpected refusal ${res.statusCode}`,
          ).toBe(true);
        } else {
          expect(res.statusCode, `${routeKey(entry)} as ${role}`).toBe(403);
        }
      }
    }
  });

  it("healthz is public and carries security headers", async () => {
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });
});
