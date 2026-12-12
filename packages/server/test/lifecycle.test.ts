import { randomUUID } from "node:crypto";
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
import { loadConfig } from "../src/config.ts";
import { RetentionService } from "../src/retention-service.ts";
import type { RunExecutor } from "../src/run-service.ts";
import { createAppServices } from "../src/services.ts";
import { ensurePgTestDatabase, pgDriverFields } from "./helpers-pg.ts";

let faux: ReturnType<typeof fauxProvider>;
let models: ReturnType<typeof createModels>;
let app: FastifyInstance;
let services: import("../src/services.ts").AppServices;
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

function validIff(): import("../../domain/src/iff.ts").Iff {
  return validIffDocument("");
}

let dataDir: string;

beforeEach(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "cch-lifecycle-test-"));
  const databaseUrl = await ensurePgTestDatabase("cch_test_lifecycle", { recreate: true });
  const config = {
    ...loadConfig({}),
    dataDir,
    webDistDir: undefined,
    ...pgDriverFields(databaseUrl),
  };

  faux = fauxProvider({ models: [{ id: "case-agent-mock" }] });
  models = createModels();
  models.setProvider(faux.provider);
  const executor: RunExecutor = {
    model: () => faux.getModel() as never,
    streamFn: () => models.streamSimple.bind(models) as unknown as never,
    thinkingLevel: () => "medium",
  };

  const bootstrap = await createAppServices(config, {
    runExecutor: executor,
    broadcaster: () => {},
  });
  services = bootstrap.services;
  app = await buildApp(services, config);

  await services.auth.createUser("admin", "admin", "admin-pass");
  await services.auth.createUser("anna", "clerk", "anna-pass");
  await services.auth.createUser("ben", "clerk", "ben-pass");
  await services.auth.createUser("lea", "teamleader", "lea-pass");
  adminCookie = await login("admin", "admin-pass");
  clerkCookie = await login("anna", "anna-pass");
  clerk2Cookie = await login("ben", "ben-pass");
  leaderCookie = await login("lea", "lea-pass");
});

afterEach(async () => {
  await app.close();
  await services.db.close();
  rmSync(dataDir, { recursive: true, force: true });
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
  const iff = validIff();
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
    const item = (await services.items.getItem(itemId))!;
    expect(item.assigned_user_id).toBe(
      (await services.auth.listUsers()).find((u) => u.name === "anna")?.id,
    );

    const keyUser = await services.auth.createUser("mailer", "system");
    // Keys are stored hashed; the plaintext is only returned at rotation.
    const apiKey = (await services.auth.rotateApiKey(keyUser.id))!;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/items",
      headers: { authorization: `Bearer ${apiKey}` },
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

  it("creates empty work items manually and appends documents later", async () => {
    // Manual creation without files.
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/items",
      headers: authed(clerkCookie),
      payload: { title: "Manueller Nachtrag AZ 4711" },
    });
    expect(created.statusCode).toBe(201);
    const empty = created.json() as { id: string; status: string; attachment_types: string[] };
    expect(empty.status).toBe("new");
    expect(empty.attachment_types).toEqual([]);

    // Without a title and without files the intake refuses.
    const rejected = await app.inject({
      method: "POST",
      url: "/api/v1/items",
      headers: authed(clerkCookie),
      payload: {},
    });
    expect(rejected.statusCode).toBe(400);

    // Append a document: numbering continues past existing roots (doc-0001…).
    const { makePdf } = await import("../../ingest/test/fixtures.ts");
    const pdf = await makePdf(["Nachgereicht: Rechnung RE-2026-555 Mandant 4711"]);
    const boundary = "append-boundary";
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="nachtrag.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
      ),
      pdf,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const append = await app.inject({
      method: "POST",
      url: `/api/v1/items/${empty.id}/files`,
      headers: {
        ...authed(clerkCookie),
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });
    expect(append.statusCode).toBe(200);
    const appended = append.json() as {
      status: string;
      documents: Array<{ docId: string; filename: string; type: string }>;
    };
    expect(appended.status).toBe("preparsed");
    expect(appended.documents).toHaveLength(1);
    // Empty item: the appended doc IS the first root (doc-0000); an item with
    // existing roots continues numbering (see the second append below).
    expect(appended.documents[0]?.docId).toBe("doc-0000");
    expect(appended.documents[0]?.filename).toBe("nachtrag.pdf");

    // The appended document is served (content + numbering preserved).
    const content = await app.inject({
      method: "GET",
      url: `/api/v1/items/${empty.id}/files/doc-0000/content`,
      headers: authed(clerkCookie),
    });
    expect(content.statusCode).toBe(200);
    expect(content.headers["content-type"]).toBe("application/pdf");

    // A second append continues the numbering (doc-0002).
    const pdf2 = await makePdf(["Zweites Nachreich: RE-2026-556 Mandant 4711"]);
    const body2 = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="nachtrag2.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
      ),
      pdf2,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const append2 = await app.inject({
      method: "POST",
      url: `/api/v1/items/${empty.id}/files`,
      headers: {
        ...authed(clerkCookie),
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload: body2,
    });
    expect(append2.statusCode).toBe(200);
    expect(
      (append2.json() as { documents: Array<{ docId: string }> }).documents.map((d) => d.docId),
    ).toEqual(["doc-0000", "doc-0001"]);

    // Guard: an unassigned clerk (ben) may not append to anna's item.
    const denied = await app.inject({
      method: "POST",
      url: `/api/v1/items/${empty.id}/files`,
      headers: {
        ...authed(clerk2Cookie),
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });
    expect(denied.statusCode).toBe(403);

    // Guard: exported items refuse appends.
    await services.items.setStatus(empty.id, "exported");
    const onExported = await app.inject({
      method: "POST",
      url: `/api/v1/items/${empty.id}/files`,
      headers: {
        ...authed(clerkCookie),
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });
    expect(onExported.statusCode).toBe(409);
  });

  it("clerks cannot read chat, submissions, tool-calls or runs of foreign items", async () => {
    // anna's item with a chat message, submission and run.
    const itemId = await createEmlItem(clerkCookie);
    await services.items.addMessage(itemId, null, "assistant", "interne Notiz", "text");
    await services.db.run(
      "INSERT INTO iff_submissions (id, work_item_id, run_id, iff_json, rule_json, accepted, status, created_at) VALUES ('sub_foreign', ?, 'run_foreign', '{\"cases\":[]}', '{}', 1, 'accepted', ?)",
      [itemId, new Date().toISOString()],
    );
    await services.db.run(
      "INSERT INTO agent_runs (id, work_item_id, user_id, model, thinking_level, status, started_at) VALUES ('run_foreign', ?, 'u', 'm', 'medium', 'accepted', ?)",
      [itemId, new Date().toISOString()],
    );

    // ben (clerk, nicht zugewiesen) wird an allen vier Endpunkten abgewiesen.
    for (const path of ["messages", "submissions", "tool-calls"]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/items/${itemId}/${path}`,
        headers: authed(clerk2Cookie),
      });
      expect(res.statusCode, path).toBe(403);
    }
    const runRes = await app.inject({
      method: "GET",
      url: "/api/v1/runs/run_foreign",
      headers: authed(clerk2Cookie),
    });
    expect(runRes.statusCode).toBe(403);

    // Leitung sieht alles weiterhin.
    for (const path of ["messages", "submissions", "tool-calls"]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/items/${itemId}/${path}`,
        headers: authed(leaderCookie),
      });
      expect(res.statusCode, path).toBe(200);
    }
  });

  it("teamleader reassigns; clerks cannot assign others' items", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const anna = (await services.auth.listUsers()).find((u) => u.name === "anna")!;
    const ben = (await services.auth.listUsers()).find((u) => u.name === "ben")!;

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
    expect((await services.items.getItem(itemId))?.assigned_user_id).toBe(ben.id);
    void anna;
  });

  it("clerks see only their own and unassigned items; teamleaders see all", async () => {
    await createEmlItem(clerkCookie); // anna's item
    const ben = (await services.auth.listUsers()).find((u) => u.name === "ben")!;
    const keyUser = await services.auth.createUser("mailer2", "system");
    const apiKey = (await services.auth.rotateApiKey(keyUser.id))!;
    await app.inject({
      method: "POST",
      url: "/api/v1/items",
      headers: { authorization: `Bearer ${apiKey}` },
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
    expect(await services.items.getItem(itemId)).toBeUndefined();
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

    for (let i = 0; i < 150; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const item = (await services.items.getItem(itemId))!;
      if (item.status === "awaiting_signoff") break;
    }
    const item = (await services.items.getItem(itemId))!;
    expect(item.status).toBe("awaiting_signoff");

    const run = await app.inject({
      method: "GET",
      url: `/api/v1/runs/${runId}`,
      headers: authed(clerkCookie),
    });
    const runBody = run.json() as {
      status: string;
      usage: { input: number };
      tool_calls: Array<{ tool: string; args_summary: string | null }>;
    };
    expect(runBody.status).toBe("accepted");
    expect(runBody.usage.input).toBeGreaterThan(0);
    expect(runBody.tool_calls.map((t) => t.tool)).toContain("submit_iff");
    expect(runBody.tool_calls.some((t) => t.tool === "submit_iff" && t.args_summary !== null)).toBe(
      true,
    );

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
    expect((await services.items.getItem(itemId))?.status).toBe("ready_for_export");

    // Batch export is a leadership action: clerks are refused, the
    // assigned clerk's own leadership check runs via teamleader below.
    const clerkExport = await app.inject({
      method: "POST",
      url: "/api/v1/export",
      headers: authed(clerkCookie),
      payload: { all_ready: true },
    });
    expect(clerkExport.statusCode).toBe(403);
    const exportRes = await app.inject({
      method: "POST",
      url: "/api/v1/export",
      headers: authed(leaderCookie),
      payload: { all_ready: true },
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers["content-type"]).toContain("zip");
    expect(exportRes.payload.length).toBeGreaterThan(100);

    // Export completes the item: „exportbereit“ → „exportiert“.
    expect((await services.items.getItem(itemId))?.status).toBe("exported");
    expect((await services.items.getItem(itemId))?.completed_at).not.toBeNull();
  });

  it("ask_user pauses the run and the answer continues it", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const iff = validIff();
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
    for (let i = 0; i < 150; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const messages = await services.items.messagesFor(itemId);
      const question = messages.find((m) => m.kind === "question");
      if (question) {
        messageId = question.id;
        break;
      }
    }
    expect(messageId).not.toBe("");
    expect((await services.items.getItem(itemId))?.status).toBe("awaiting_user");

    const answer = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/messages`,
      headers: authed(clerkCookie),
      payload: { content: "Auskunftskosten", message_id: messageId },
    });
    expect(answer.statusCode).toBe(200);

    for (let i = 0; i < 150; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if ((await services.items.getItem(itemId))?.status === "awaiting_signoff") break;
    }
    expect((await services.items.getItem(itemId))?.status).toBe("awaiting_signoff");
    expect((await services.runs.runById(runId))?.status).toBe("accepted");

    // Tool calls are persisted at event time and exposed for the chat stream:
    // the ask_user row carries its timestamp + summary and precedes the
    // question message it produced.
    const toolRows = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/tool-calls`,
      headers: authed(clerkCookie),
    });
    expect(toolRows.statusCode).toBe(200);
    const tools = toolRows.json() as Array<{
      tool: string;
      tool_call_id: string | null;
      args_summary: string | null;
      created_at: string | null;
    }>;
    expect(tools.map((t) => t.tool)).toEqual(["ask_user", "submit_iff"]);
    expect(tools[0]?.tool_call_id).toBeTruthy();
    expect(tools[0]?.created_at).toBeTruthy();
    // ask_user-Zusammenfassung ist bewusst leer — die Frageblase folgt im
    // Stream; keine Fragendopplung.
    expect(tools[0]?.args_summary ?? "").not.toContain("Welche Kostenart");
    const question = (await services.items.messagesFor(itemId)).find((m) => m.kind === "question")!;
    expect(tools[0]!.created_at! <= question.created_at).toBe(true);
  });

  it("exports an admin trace and previews prompts", async () => {
    const itemId = await createEmlItem(clerkCookie);
    faux.setResponses(scriptedRunScript(itemId));
    await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: authed(clerkCookie),
    });
    for (let i = 0; i < 150; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if ((await services.items.getItem(itemId))?.status === "awaiting_signoff") break;
    }

    // Trace is admin-only and contains the whole review record as plaintext.
    const denied = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/trace`,
      headers: authed(clerkCookie),
    });
    expect(denied.statusCode).toBe(403);
    const trace = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/trace`,
      headers: authed(adminCookie),
    });
    expect(trace.statusCode).toBe(200);
    expect(trace.headers["content-type"]).toContain("text/plain");
    expect(trace.body).toContain(`TRACE VORGANG ${itemId}`);
    expect(trace.body).toContain("── AGENT-LÄUFE (1)");
    expect(trace.body).toContain("submit_iff");
    expect(trace.body).toContain("── IFF-EINREICHUNGEN (1)");

    // Prompt preview: default prompt when the override is empty, otherwise
    // the variant's own prompt (metadata block still appended).
    const base = await app.inject({
      method: "POST",
      url: "/api/v1/config/prompt-preview",
      headers: authed(adminCookie),
      payload: {},
    });
    const basePrompt = (base.json() as { prompt: string }).prompt;
    expect(basePrompt).toContain("Fall-Erstellungs-Agent");
    expect(basePrompt).toContain("Dokumente dieses Vorgangs");
    const override = await app.inject({
      method: "POST",
      url: "/api/v1/config/prompt-preview",
      headers: authed(adminCookie),
      payload: { override: "EIGENER PROMPT" },
    });
    const overridePrompt = (override.json() as { prompt: string }).prompt;
    expect(overridePrompt.startsWith("EIGENER PROMPT")).toBe(true);
    expect(overridePrompt).not.toContain("Fall-Erstellungs-Agent");
    expect(overridePrompt).toContain("Dokumente dieses Vorgangs");
  });

  it("reworks items after sign-off: message + run revokes sign-off and replays context", async () => {
    const itemId = await createEmlItem(clerkCookie);
    faux.setResponses(scriptedRunScript(itemId));
    await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: authed(clerkCookie),
    });
    for (let i = 0; i < 150; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if ((await services.items.getItem(itemId))?.status === "awaiting_signoff") break;
    }
    await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/signoff`,
      headers: authed(clerkCookie),
    });
    expect((await services.items.getItem(itemId))?.status).toBe("ready_for_export");

    const msg = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/messages`,
      headers: authed(clerkCookie),
      payload: { content: "Nachmeldung: der Debitor hat 250 EUR gezahlt, AZ 2612345111" },
    });
    expect(msg.statusCode).toBe(200);

    // Re-Run auf awaiting_signoff: Auto-Widerruf + Kontext-Replay.
    faux.setResponses(scriptedRunScript(itemId));
    const rerun = await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: authed(clerkCookie),
    });
    expect(rerun.statusCode).toBe(202);
    for (let i = 0; i < 150; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if ((await services.items.getItem(itemId))?.status === "awaiting_signoff") break;
    }
    expect((await services.items.getItem(itemId))?.status).toBe("awaiting_signoff");

    // Alte Freigabe automatisch widerrufen, zwei akzeptierte Einreichungen.
    const submissions = (await services.db.all(
      "SELECT status FROM iff_submissions WHERE work_item_id = ? ORDER BY created_at",
      [itemId],
    )) as Array<{ status: string }>;
    expect(submissions.filter((s) => s.status === "accepted").length).toBe(2);
    expect(submissions.some((s) => s.status === "signed_off")).toBe(false);

    // Nummern-Muster: Regex-Validierung + Admin-only.
    const bad = await app.inject({
      method: "PATCH",
      url: "/api/v1/config/number-hints",
      headers: authed(adminCookie),
      payload: { casePattern: "([" },
    });
    expect(bad.statusCode).toBe(400);
    const hints = await app.inject({
      method: "PATCH",
      url: "/api/v1/config/number-hints",
      headers: authed(adminCookie),
      payload: { casePattern: "^\\d{2}\\d{5}111$", clientPattern: "^111\\d{7}$" },
    });
    expect(hints.statusCode).toBe(200);
    expect((hints.json() as { casePattern: string }).casePattern).toBe("^\\d{2}\\d{5}111$");
    const denied = await app.inject({
      method: "PATCH",
      url: "/api/v1/config/number-hints",
      headers: authed(clerkCookie),
      payload: { casePattern: "x" },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("renames items and previews the conversion", async () => {
    const itemId = await createEmlItem(clerkCookie);
    faux.setResponses(scriptedRunScript(itemId));
    await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/runs`,
      headers: authed(clerkCookie),
    });
    for (let i = 0; i < 150; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if ((await services.items.getItem(itemId))?.status === "awaiting_signoff") break;
    }

    // Rename: empty title refused, valid title persisted + audited.
    const noTitle = await app.inject({
      method: "PATCH",
      url: `/api/v1/items/${itemId}`,
      headers: authed(clerkCookie),
      payload: { title: "   " },
    });
    expect(noTitle.statusCode).toBe(400);
    const rename = await app.inject({
      method: "PATCH",
      url: `/api/v1/items/${itemId}`,
      headers: authed(clerkCookie),
      payload: { title: "Neuer Vorgangsname" },
    });
    expect(rename.statusCode).toBe(200);
    expect((await services.items.getItem(itemId))?.title).toBe("Neuer Vorgangsname");

    // Export preview over the accepted submission with the placeholder adapter.
    const preview = await app.inject({
      method: "GET",
      url: `/api/v1/items/${itemId}/export-preview`,
      headers: authed(clerkCookie),
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers["content-type"]).toContain("application/xml");
    expect(preview.body).toContain("<caseExport");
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

describe("retention purge", () => {
  it("purges PII of finished items and clears orphaned OCR cache entries", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const now = new Date();
    await services.items.setStatus(itemId, "exported");
    await services.db.run("UPDATE work_items SET completed_at = ? WHERE id = ?", [
      new Date(now.getTime() - 30 * 24 * 3600 * 1000).toISOString(),
      itemId,
    ]);

    // Proxy-PII, das in Grabstein-Zeilen landen würde: Freitext-Titel (Rename),
    // Audit-Detail (Rename kopiert den Titel), Werkzeugzusammenfassung
    // (Suchanfrage kann Namen zitieren) und Regelbefunde (Beträge/Daten).
    await services.items.renameItem(itemId, "Nachmeldung Müller, AZ 202618774", "tester");
    const runId = "run_purgeprobe";
    await services.db.run(
      "INSERT INTO agent_runs (id, work_item_id, model, thinking_level, status, started_at) VALUES (?, ?, 'probe', 'low', 'accepted', ?)",
      [runId, itemId, now.toISOString()],
    );
    await services.db.run(
      "INSERT INTO tool_calls (run_id, seq, tool, args_digest, args_length, duration_ms, is_error, args_summary, created_at) VALUES (?, 0, 'search_text', 'd', 2, 5, 0, ?, ?)",
      [runId, "„Mustermann, Klaus“", now.toISOString()],
    );
    await services.db.run(
      "INSERT INTO iff_submissions (id, work_item_id, run_id, iff_json, rule_json, accepted, status, created_at) VALUES ('sub_purgeprobe', ?, ?, ?, ?, 1, 'accepted', ?)",
      [
        itemId,
        runId,
        JSON.stringify({ cases: [{ debtors: [{ name: { name1: "Mustermann" } }] }] }),
        JSON.stringify({
          violations: [{ rule_id: "R-X", message: "Mustermann 1200 EUR" }],
          warnings: [],
        }),
        now.toISOString(),
      ],
    );

    const fileRow = (await services.db.get(
      "SELECT sha256 FROM files WHERE work_item_id = ? LIMIT 1",
      [itemId],
    )) as { sha256: string };
    const insert = (sha256: string, text: string) =>
      services.db.run(
        "INSERT INTO ocr_results (sha256, page, langs, text, confidence, created_at) VALUES (?, ?, 'deu+eng', ?, 90, ?)",
        [sha256, 1, text, now.toISOString()],
      );
    await insert(fileRow.sha256, "erkannter Text mit PII");
    await insert("live-sha", "Text eines lebenden Dokuments");
    await services.db.run(
      "INSERT INTO work_items (id, title, status, source, created_at, updated_at, metadata, attachment_types) VALUES ('other-item', 'Lebendes Dokument', 'preparsed', 'upload', ?, ?, '{}', '[]')",
      [now.toISOString(), now.toISOString()],
    );
    await services.db.run(
      "INSERT INTO files (id, work_item_id, parent_file_id, filename, mime, size, sha256, storage_key, kind, doc_id, status) VALUES ('live-file', 'other-item', NULL, 'live.pdf', 'application/pdf', 1, 'live-sha', NULL, 'extracted', NULL, 'stored')",
    );

    const retention = new RetentionService(services.db, services.store, services.items);
    const purged = await retention.purgeExpired(14, now);

    expect(purged).toContain(itemId);
    expect(
      (
        (await services.db.get("SELECT COUNT(*) AS n FROM files WHERE work_item_id = ?", [
          itemId,
        ])) as { n: number }
      ).n,
    ).toBe(0);
    expect(
      (
        (await services.db.get("SELECT COUNT(*) AS n FROM messages WHERE work_item_id = ?", [
          itemId,
        ])) as { n: number }
      ).n,
    ).toBe(0);
    const submissions = (await services.db.all(
      "SELECT iff_json, rule_json FROM iff_submissions WHERE work_item_id = ?",
      [itemId],
    )) as Array<{ iff_json: string; rule_json: string }>;
    expect(submissions.length).toBe(1);
    expect(submissions[0]).toEqual({ iff_json: "{}", rule_json: "{}" });
    // Freitext-Zusammenfassungen sind redigiert; die Zählsäulen bleiben.
    const toolRow = (await services.db.get(
      "SELECT tool, args_summary, args_digest FROM tool_calls WHERE run_id = ?",
      [runId],
    )) as { tool: string; args_summary: string | null; args_digest: string };
    expect(toolRow.tool).toBe("search_text");
    expect(toolRow.args_summary).toBeNull();
    expect(toolRow.args_digest).toBe("d");
    // Grabstein: Titel redigiert, Metadaten weg, Lauf-Statistik bleibt.
    const tombstone = (await services.db.get(
      "SELECT title, purged_at, metadata FROM work_items WHERE id = ?",
      [itemId],
    )) as { title: string; purged_at: string | null; metadata: string };
    expect(tombstone.title).toBe("(bereinigt)");
    expect(tombstone.purged_at).not.toBeNull();
    expect(tombstone.metadata).toBe("{}");
    // Audit-Fakten bleiben (Aktion/Akteur/Zeit), Freitext-Details nicht —
    // außer dem Purge-Eintrag selbst (retention=…, PII-frei).
    const auditRows = (await services.db.all(
      "SELECT action, detail FROM audit_log WHERE target = ?",
      [itemId],
    )) as Array<{ action: string; detail: string }>;
    expect(
      auditRows.some((a) => a.detail.includes("Müller") || a.detail.includes("202618774")),
    ).toBe(false);
    expect(auditRows.some((a) => a.action === "item.purge")).toBe(true);
    expect(
      (
        (await services.db.get("SELECT COUNT(*) AS n FROM ocr_results WHERE sha256 = ?", [
          fileRow.sha256,
        ])) as { n: number }
      ).n,
    ).toBe(0);
    expect(
      (
        (await services.db.get(
          "SELECT COUNT(*) AS n FROM ocr_results WHERE sha256 = 'live-sha'",
        )) as { n: number }
      ).n,
    ).toBe(1);
  });

  it("manual deletion purges OCR cache entries of the deleted files", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const now = new Date();
    const fileRow = (await services.db.get(
      "SELECT sha256 FROM files WHERE work_item_id = ? LIMIT 1",
      [itemId],
    )) as { sha256: string };
    await services.db.run(
      "INSERT INTO ocr_results (sha256, page, langs, text, confidence, created_at) VALUES (?, 1, 'deu+eng', 'erkannter Text mit PII', 90, ?)",
      [fileRow.sha256, now.toISOString()],
    );
    await app.inject({
      method: "POST",
      url: `/api/v1/items/${itemId}/assign`,
      headers: authed(leaderCookie),
      payload: { user_id: null },
    });
    const ok = await app.inject({
      method: "DELETE",
      url: `/api/v1/items/${itemId}?confirm=true`,
      headers: authed(leaderCookie),
    });
    expect(ok.statusCode).toBe(200);
    expect(
      (
        (await services.db.get("SELECT COUNT(*) AS n FROM ocr_results WHERE sha256 = ?", [
          fileRow.sha256,
        ])) as { n: number }
      ).n,
    ).toBe(0);
  });
});

describe("monitoring aggregates", () => {
  it("aggregates PII-free usage and violation stats", async () => {
    const itemId = await createEmlItem(clerkCookie);
    const iff = validIff();
    iff.work_item_id = itemId;
    const bad = structuredClone(iff);
    bad.cases[0]!.debtors[0]!.persontype = 0;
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
    for (let i = 0; i < 150; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if ((await services.items.getItem(itemId))?.status === "awaiting_signoff") break;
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
