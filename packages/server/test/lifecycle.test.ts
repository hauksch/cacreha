import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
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
import { type AppServices, buildApp } from "../src/app.ts";
import { AuthService } from "../src/auth.ts";
import { ClientService } from "../src/client-service.ts";
import { loadConfig } from "../src/config.ts";
import { ConfigService } from "../src/config-service.ts";
import { Db } from "../src/db.ts";
import { ExportService } from "../src/export-service.ts";
import { ItemService } from "../src/item-service.ts";
import { QueueService } from "../src/queue.ts";
import { ReportingService } from "../src/reporting-service.ts";
import { type RunExecutor, RunService } from "../src/run-service.ts";
import { FileStore } from "../src/storage.ts";
import { WsHub } from "../src/ws.ts";

let faux: ReturnType<typeof fauxProvider>;
let models: ReturnType<typeof createModels>;
let app: FastifyInstance;
let services: AppServices;
let dataDir: string;
let adminCookie: string;
let clerkCookie: string;
let clerk2Cookie: string;
let leaderCookie: string;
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

const VALID_IFF = {
  iff_version: "1.0",
  work_item_id: "",
  cases: [
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        name: { first_name: "Max", name1: "Mustermann", name2: "", name3: "" },
        persontype: 1,
        legalform: "",
        address: { street: "Musterweg 1", zip: "12345", city: "Musterstadt", country: "DE" },
      },
      subdebtors: [],
      events: [{ code: "H05", amount: 1200, date: "2026-03-01", voucher_no: "RE-1" }],
    },
  ],
};

beforeEach(async () => {
  faux = fauxProvider({ models: [{ id: "case-agent-mock" }] });
  models = createModels();
  models.setProvider(faux.provider);
  dataDir = mkdtempSync(path.join(tmpdir(), "cch-test-"));
  const db = new Db(dataDir);
  const store = new FileStore(dataDir, db);
  const configService = new ConfigService(db);
  const auth = new AuthService(db);
  const items = new ItemService(db, store);
  const ws = new WsHub();
  const executor: RunExecutor = {
    model: () => faux.getModel() as never,
    streamFn: () => models.streamSimple.bind(models) as unknown as never,
    thinkingLevel: () => "medium",
  };
  const runs = new RunService(db, items, configService, () => {}, executor);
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
  };
  const config = { ...loadConfig({}), dataDir, webDistDir: undefined };
  app = await buildApp(services, config);

  auth.createUser("admin", "admin", "admin-pass");
  auth.createUser("anna", "clerk", "anna-pass");
  auth.createUser("ben", "clerk", "ben-pass");
  auth.createUser("lea", "teamleader", "lea-pass");
  adminCookie = await login("admin", "admin-pass");
  clerkCookie = await login("anna", "anna-pass");
  clerk2Cookie = await login("ben", "ben-pass");
  leaderCookie = await login("lea", "lea-pass");
});

afterEach(async () => {
  await app.close();
});

async function createEmlItem(cookie: string): Promise<string> {
  const eml = Buffer.from(
    [
      "From: kunde@example.de",
      "To: inkasso@example.com",
      "Subject: Rechnung RE-2026-041 Mandant 4711",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Bitte begleichen Sie die offene Rechnung über 1.200,00 EUR (Az. 202618774).",
    ].join("\r\n"),
    "utf8",
  );
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/items",
    headers: authed(cookie),
    payload: {
      title: "Mandant 4711 — Rechnung",
      files: [{ filename: "mail.eml", data_base64: eml.toString("base64") }],
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json() as { id: string; status: string; assigned_user_id: string };
  expect(body.status).toBe("preparsed");
  return body.id;
}

function scriptedRunScript(itemId: string) {
  const iff = structuredClone(VALID_IFF);
  iff.work_item_id = itemId;
  return [
    fauxAssistantMessage([fauxToolCall("search_text", { query: "4711" })], {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage([fauxToolCall("submit_iff", iff)], { stopReason: "toolUse" }),
    fauxAssistantMessage("Fall erstellt.", { stopReason: "stop" }),
  ];
}

describe("auth and roles", () => {
  it("rejects unauthenticated access", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/items" });
    expect(res.statusCode).toBe(401);
  });

  it("requires the CSRF header on mutating requests", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie: `cch_session=${clerkCookie}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it("guards admin routes from clerks", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/users",
      headers: authed(clerkCookie),
      payload: { name: "x", role: "clerk" },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("intake and assignment", () => {
  it("upload auto-assigns the creator; the mail-fetcher path (api key) does not", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const item = services.items.getItem(itemId)!;
    expect(item.assigned_user_id).toBe(
      services.auth.listUsers().find((u) => u.name === "anna")?.id,
    );

    const keyUser = services.auth.createUser("mailer", "system");
    const apiKeyRow = services.db.sqlite
      .prepare("SELECT api_key FROM users WHERE id = ?")
      .get(keyUser.id) as { api_key: string };
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/items",
      headers: { authorization: `Bearer ${apiKeyRow.api_key}` },
      payload: {
        files: [
          {
            filename: "b.eml",
            data_base64: Buffer.from("Subject: x\r\nFrom: a@b.c\r\n\r\ny").toString("base64"),
          },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    expect((res.json() as { assigned_user_id: string | null }).assigned_user_id).toBeNull();
    expect((res.json() as { source: string }).source).toBe("api");
  });

  it("teamleader reassigns; clerks cannot assign others' items", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const anna = services.auth.listUsers().find((u) => u.name === "anna")!;
    const ben = services.auth.listUsers().find((u) => u.name === "ben")!;

    const denied = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/assign`,
      headers: authed(clerk2Cookie),
      payload: { user_id: ben.id },
    });
    expect(denied.statusCode).toBe(403);

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/assign`,
      headers: authed(leaderCookie),
      payload: { user_id: ben.id },
    });
    expect(res.statusCode).toBe(200);
    expect(services.items.getItem(itemId)?.assigned_user_id).toBe(ben.id);
    void anna;
  });

  it("clerks see only their own and unassigned items; teamleaders see all", async () => {
    await createEmlItem(clerkCookie); // anna's item
    const ben = services.auth.listUsers().find((u) => u.name === "ben")!;
    const keyUser = services.auth.createUser("mailer2", "system");
    const apiKeyRow = services.db.sqlite
      .prepare("SELECT api_key FROM users WHERE id = ?")
      .get(keyUser.id) as { api_key: string };
    await app.inject({
      method: "POST",
      url: "/api/v1/items",
      headers: { authorization: `Bearer ${apiKeyRow.api_key}` },
      payload: {
        files: [
          {
            filename: "b.eml",
            data_base64: Buffer.from("Subject: x\r\nFrom: a@b.c\r\n\r\ny").toString("base64"),
          },
        ],
      },
    });

    const annaList = await app.inject({
      method: "GET",
      url: "/api/v1/items",
      headers: authed(clerkCookie),
    });
    const annaIds = (annaList.json() as Array<{ id: string }>).map((i) => i.id);
    expect(annaIds).toHaveLength(2); // own + unassigned

    const benList = await app.inject({
      method: "GET",
      url: "/api/v1/items",
      headers: authed(clerk2Cookie),
    });
    const benView = benList.json() as Array<{ id: string; assigned_user_id: string | null }>;
    expect(benView).toHaveLength(1); // only the unassigned one
    expect(benView[0]?.assigned_user_id).toBeNull();

    const leaList = await app.inject({
      method: "GET",
      url: "/api/v1/items",
      headers: authed(leaderCookie),
    });
    expect((leaList.json() as unknown[]).length).toBe(2);

    // Detail of another clerk's item is off limits for a clerk.
    const annaItem = annaIds.find((id) => !benView.some((v) => v.id === id))!;
    const denied = await app.inject({
      method: "GET",
      url: `/api/v1/items/${annaItem}`,
      headers: authed(clerk2Cookie),
    });
    expect(denied.statusCode).toBe(403);
    const allowed = await app.inject({
      method: "GET",
      url: `/api/v1/items/${annaItem}`,
      headers: authed(clerkCookie),
    });
    expect(allowed.statusCode).toBe(200);
    void ben;
  });

  it("deletes only unassigned items and requires confirmation", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const unassigned = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/assign`,
      headers: authed(leaderCookie),
      payload: { user_id: null },
    });
    expect(unassigned.statusCode).toBe(200);
    const noConfirm = await app.inject({
      method: "DELETE",
      url: `/api/v1/items/${itemId}`,
      headers: authed(leaderCookie),
    });
    expect(noConfirm.statusCode).toBe(409);
    const ok = await app.inject({
      method: "DELETE",
      url: `/api/v1/items/${itemId}?confirm=true`,
      headers: authed(leaderCookie),
    });
    expect(ok.statusCode).toBe(200);
    expect(services.items.getItem(itemId)).toBeUndefined();
  });
});

describe("run → sign-off → export lifecycle", () => {
  it("runs the agent, accepts the IFF, signs off and exports a ZIP", async () => {
    const itemId = await createEmlItem(clerkCookie);
    faux.setResponses(scriptedRunScript(itemId));

    const start = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: authed(clerkCookie),
    });
    expect(start.statusCode).toBe(202);
    const runId = (start.json() as { run_id: string }).run_id;

    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const item = services.items.getItem(itemId)!;
      if (item.status === "awaiting_signoff") break;
    }
    const item = services.items.getItem(itemId)!;
    expect(item.status).toBe("awaiting_signoff");

    const run = await app.inject({
      method: "GET",
      url: `/api/v1/runs/${runId}`,
      headers: authed(clerkCookie),
    });
    const runBody = run.json() as {
      status: string;
      usage: { input: number };
      tool_calls: Array<{ tool: string }>;
    };
    expect(runBody.status).toBe("accepted");
    expect(runBody.usage.input).toBeGreaterThan(0);
    expect(runBody.tool_calls.map((t) => t.tool)).toContain("submit_iff");

    // Another clerk may not sign off someone else's item.
    const denied = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/signoff`,
      headers: authed(clerk2Cookie),
    });
    expect(denied.statusCode).toBe(403);

    const signoff = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/signoff`,
      headers: authed(clerkCookie),
    });
    expect(signoff.statusCode).toBe(200);
    expect(services.items.getItem(itemId)?.status).toBe("ready_for_export");

    const exportRes = await app.inject({
      method: "POST",
      url: "/api/v1/export",
      headers: authed(clerkCookie),
      payload: { all_ready: true },
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers["content-type"]).toContain("zip");
    expect(exportRes.payload.length).toBeGreaterThan(100);

    // Export completes the item: „exportbereit“ → „exportiert“.
    expect(services.items.getItem(itemId)?.status).toBe("exported");
    expect(services.items.getItem(itemId)?.completed_at).not.toBeNull();
  });

  it("ask_user pauses the run and the answer continues it", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const iff = structuredClone(VALID_IFF);
    iff.work_item_id = itemId;
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("ask_user", { question: "Welche Kostenart?" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxToolCall("submit_iff", iff)], { stopReason: "toolUse" }),
      fauxAssistantMessage("ok", { stopReason: "stop" }),
    ]);
    const start = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: authed(clerkCookie),
    });
    const runId = (start.json() as { run_id: string }).run_id;

    // wait for the question
    let messageId = "";
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const messages = services.items.messagesFor(itemId);
      const question = messages.find((m) => m.kind === "question");
      if (question) {
        messageId = question.id;
        break;
      }
    }
    expect(messageId).not.toBe("");
    expect(services.items.getItem(itemId)?.status).toBe("awaiting_user");

    const answer = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/messages`,
      headers: authed(clerkCookie),
      payload: { content: "Auskunftskosten", message_id: messageId },
    });
    expect(answer.statusCode).toBe(200);

    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (services.items.getItem(itemId)?.status === "awaiting_signoff") break;
    }
    expect(services.items.getItem(itemId)?.status).toBe("awaiting_signoff");
    expect(services.runs.runById(runId)?.status).toBe("accepted");
  });
});

describe("file review endpoints", () => {
  async function createRichItem(cookie: string): Promise<string> {
    const { makePdf, makeXlsx } = await import("../../ingest/test/fixtures.ts");
    const pdf = await makePdf(["Rechnung RE-2026-777 Mandant 4711"]);
    const xlsx = await makeXlsx([
      {
        name: "Forderungen",
        rows: [
          ["Belegnr", "Betrag"],
          ["RE-1", "600,00"],
        ],
      },
    ]);
    const boundary = "viewer-boundary";
    const eml = [
      "From: kunde@example.de",
      "To: inkasso@example.com",
      "Subject: Rechnung RE-2026-777",
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      'Content-Type: multipart/alternative; boundary="alt-viewer"',
      "",
      "--alt-viewer",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Bitte begleichen Sie die Rechnung.",
      "--alt-viewer",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<html><body><p>Bitte begleichen Sie die <b>Rechnung RE-2026-777</b>.</p><script>alert("xss")</script></body></html>',
      "--alt-viewer--",
      "",
      `--${boundary}`,
      'Content-Type: application/pdf; name="rechnung.pdf"',
      'Content-Disposition: attachment; filename="rechnung.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      pdf.toString("base64"),
      "",
      `--${boundary}`,
      'Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="liste.xlsx"',
      'Content-Disposition: attachment; filename="liste.xlsx"',
      "Content-Transfer-Encoding: base64",
      "",
      xlsx.toString("base64"),
      "",
      `--${boundary}--`,
    ].join("\r\n");
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/items",
      headers: authed(cookie),
      payload: {
        title: "Review-Test",
        files: [{ filename: "mail.eml", data_base64: Buffer.from(eml, "utf8").toString("base64") }],
      },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { id: string }).id;
  }

  it("serves pdf content, mail html, grids and doc sections with visibility rules", async () => {
    const itemId = await createRichItem(clerkCookie);
    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}`,
      headers: authed(clerkCookie),
    });
    const docs = (
      detail.json() as { manifest: Array<{ docId: string; type: string; children?: string[] }> }
    ).manifest;
    const emlDoc = docs.find((d) => d.type === "eml")!;
    const pdfDoc = docs.find((d) => d.type === "pdf")!;
    const xlsxDoc = docs.find((d) => d.type === "xlsx")!;

    // pdf content: builtin viewer payload
    const pdfRes = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/files/${pdfDoc.docId}/content`,
      headers: authed(clerkCookie),
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.headers["content-type"]).toBe("application/pdf");
    expect(pdfRes.payload.startsWith("%PDF")).toBe(true);

    // mail html: sandboxed-iframe payload, scripts must be present in the source
    // (the sandbox attribute, not server sanitization, is the containment).
    const htmlRes = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/files/${emlDoc.docId}/mail-html`,
      headers: authed(clerkCookie),
    });
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.headers["content-type"]).toContain("text/html");
    expect(htmlRes.payload).toContain("alert(");

    // grid over the xlsx attachment
    const gridRes = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/files/${xlsxDoc.docId}/grid`,
      headers: authed(clerkCookie),
    });
    expect(gridRes.statusCode).toBe(200);
    const grid = gridRes.json() as { columns: string[]; rows: string[][]; totalRows: number };
    expect(grid.columns).toContain("Belegnr");
    expect(grid.rows[0]).toContain("RE-1");
    expect(grid.totalRows).toBe(1);

    // structured text of the eml
    const sections = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/docs/${emlDoc.docId}`,
      headers: authed(clerkCookie),
    });
    const sectionNames = (sections.json() as { sections: Array<{ name: string }> }).sections.map(
      (s) => s.name,
    );
    expect(sectionNames).toContain("headers");
    expect(sectionNames).toContain("body");

    // grid on a non-tabular doc is a 400
    const badGrid = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/files/${emlDoc.docId}/grid`,
      headers: authed(clerkCookie),
    });
    expect(badGrid.statusCode).toBe(400);

    // another clerk cannot view anna's document content
    const denied = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/files/${pdfDoc.docId}/content`,
      headers: authed(clerk2Cookie),
    });
    expect(denied.statusCode).toBe(403);
  });
});

describe("monitoring aggregates", () => {
  it("aggregates PII-free usage and violation stats", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const iff = structuredClone(VALID_IFF);
    iff.work_item_id = itemId;
    const bad = structuredClone(iff);
    (bad.cases[0]!.debtor as { persontype: number }).persontype = 0;
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("submit_iff", bad)], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("submit_iff", iff)], { stopReason: "toolUse" }),
      fauxAssistantMessage("ok", { stopReason: "stop" }),
    ]);
    await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: authed(clerkCookie),
    });
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (services.items.getItem(itemId)?.status === "awaiting_signoff") break;
    }
    const usage = await app.inject({
      method: "GET",
      url: "/api/v1/monitoring/usage",
      headers: authed(leaderCookie),
    });
    expect(usage.statusCode).toBe(200);
    const body = usage.json() as {
      aggregate: { runs: number };
      by_variant: Record<string, { runs: number }>;
    };
    expect(body.aggregate.runs).toBe(1);
    const violations = await app.inject({
      method: "GET",
      url: "/api/v1/monitoring/violations",
      headers: authed(leaderCookie),
    });
    expect((violations.json() as Record<string, number>)["R-PERSONTYPE-ZERO"]).toBe(1);
    void randomUUID;
  });
});
