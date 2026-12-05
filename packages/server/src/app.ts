import { mkdirSync } from "node:fs";
import path from "node:path";
import { buildGrid, extractHtmlBody } from "@cch/ingest";
import { fastifyCookie } from "@fastify/cookie";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { type AuthService, type Role, roleAtLeast, type User } from "./auth.ts";
import type { ClientService } from "./client-service.ts";
import type { ServerConfig } from "./config.ts";
import type { ConfigService } from "./config-service.ts";
import type { Db } from "./db.ts";
import type { ExportService } from "./export-service.ts";
import type { ItemService, WorkItem } from "./item-service.ts";
import type { QueueService } from "./queue.ts";
import type { ReportingService } from "./reporting-service.ts";
import type { RunService } from "./run-service.ts";
import type { FileStore } from "./storage.ts";
import type { WsHub } from "./ws.ts";

export interface AppServices {
  db: Db;
  auth: AuthService;
  items: ItemService;
  runs: RunService;
  queue: QueueService;
  export: ExportService;
  ws: WsHub;
  configService: ConfigService;
  store: FileStore;
  clients: ClientService;
  reporting: ReportingService;
  /** Present only in demo mode; enables the demo-info route and banner. */
  demoInfo?: { accounts: Array<{ name: string; role: string; password: string }> };
}

function canSeeItem(item: WorkItem, user: User): boolean {
  return !(
    user.role === "clerk" &&
    item.assigned_user_id !== null &&
    item.assigned_user_id !== user.id
  );
}

function mimeFor(type: string, data: Buffer): { mime: string; inline: boolean } {
  switch (type) {
    case "pdf":
      return { mime: "application/pdf", inline: true };
    case "image":
      return { mime: data[0] === 0x89 ? "image/png" : "image/jpeg", inline: true };
    case "csv":
      return { mime: "text/csv; charset=utf-8", inline: true };
    case "xml":
      return { mime: "text/xml; charset=utf-8", inline: true };
    case "json":
      return { mime: "application/json", inline: true };
    case "txt":
      return { mime: "text/plain; charset=utf-8", inline: true };
    case "eml":
      return { mime: "message/rfc822", inline: false };
    case "msg":
      return { mime: "application/vnd.ms-outlook", inline: false };
    case "xlsx":
      return {
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        inline: false,
      };
    case "zip":
      return { mime: "application/zip", inline: false };
    default:
      return { mime: "application/octet-stream", inline: false };
  }
}

interface AuthedRequest extends FastifyRequest {
  user?: User;
  sessionId?: string;
}

function itemJson(item: WorkItem) {
  return { ...item };
}

export async function buildApp(
  services: AppServices,
  config: ServerConfig,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(fastifyCookie);
  await app.register(fastifyMultipart, { limits: { fileSize: 100 * 1024 * 1024, files: 20 } });
  await app.register(fastifyWebsocket);

  // ---- auth resolution ---------------------------------------------------
  app.addHook("onRequest", async (request: AuthedRequest, reply: FastifyReply) => {
    if (!request.url.startsWith("/api/")) return;
    const sessionId = request.cookies.cch_session;
    const user = services.auth.authenticateRequest(sessionId, request.headers.authorization);
    request.user = user ?? undefined;
    request.sessionId = sessionId;
    const isApi = request.headers.authorization?.startsWith("Bearer ");
    const mutating = ["POST", "PUT", "DELETE"].includes(request.method);
    if (
      mutating &&
      !isApi &&
      request.url !== "/api/v1/auth/login" &&
      request.headers["x-cch-request"] !== "1"
    ) {
      reply.code(403).send({ error: "missing CSRF header" });
    }
  });

  const requireUser =
    (minimum?: Exclude<Role, "system">) =>
    async (request: AuthedRequest, reply: FastifyReply): Promise<void> => {
      if (!request.user) {
        reply.code(401).send({ error: "not authenticated" });
        return;
      }
      if (minimum && request.user.role !== "system" && !roleAtLeast(request.user.role, minimum)) {
        reply.code(403).send({ error: `requires role ${minimum}` });
      }
    };

  const requireAssigned =
    () =>
    async (request: AuthedRequest, reply: FastifyReply): Promise<void> => {
      const user = request.user;
      if (!user) {
        reply.code(401).send({ error: "not authenticated" });
        return;
      }
      if (["teamleader", "admin"].includes(user.role)) return;
      const itemId = (request.params as { id?: string }).id;
      const item = itemId ? services.items.getItem(itemId) : undefined;
      if (item?.assigned_user_id !== user.id) {
        reply.code(403).send({ error: "item is not assigned to you" });
      }
    };

  // ---- auth ---------------------------------------------------------------
  app.post("/api/v1/auth/login", async (request: AuthedRequest, reply) => {
    const { name, password } = request.body as { name?: string; password?: string };
    if (!name || !password) return reply.code(400).send({ error: "name and password required" });
    const result = services.auth.authenticatePassword(name, password);
    if (!result) return reply.code(401).send({ error: "invalid credentials" });
    reply.setCookie("cch_session", result.sessionId, {
      httpOnly: true,
      sameSite: "strict",
      path: "/",
      maxAge: 7 * 24 * 3600,
    });
    return { user: result.user };
  });

  app.post(
    "/api/v1/auth/logout",
    { preHandler: requireUser() },
    async (request: AuthedRequest, reply) => {
      if (request.sessionId) services.auth.destroySession(request.sessionId);
      reply.clearCookie("cch_session", { path: "/" });
      return { ok: true };
    },
  );

  app.get("/api/v1/auth/me", { preHandler: requireUser() }, async (request: AuthedRequest) => ({
    user: request.user,
    demo: services.demoInfo !== undefined,
  }));

  app.get("/api/v1/demo/info", async () => {
    if (!services.demoInfo) return { demo: false };
    return { demo: true, accounts: services.demoInfo.accounts };
  });

  // ---- intake ---------------------------------------------------------------
  app.post(
    "/api/v1/items",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest, reply) => {
      const user = request.user!;
      const sources: Array<{ filename: string; data: Buffer }> = [];
      let title = "";

      if (request.headers["content-type"]?.includes("multipart/form-data")) {
        for await (const part of request.parts()) {
          if (part.type === "file") {
            sources.push({
              filename: part.filename || `file-${sources.length + 1}`,
              data: await part.toBuffer(),
            });
          } else if (part.fieldname === "title") {
            title = String(part.value ?? "");
          }
        }
      } else {
        const body = request.body as {
          title?: string;
          files?: Array<{ filename: string; data_base64: string }>;
        };
        for (const file of body.files ?? []) {
          sources.push({ filename: file.filename, data: Buffer.from(file.data_base64, "base64") });
        }
        title = body.title ?? "";
      }
      if (sources.length === 0)
        return reply.code(400).send({ error: "at least one file is required" });

      const idempotencyKey = request.headers["idempotency-key"] as string | undefined;
      if (idempotencyKey) {
        const existing = services.items.getItem(`item_${idempotencyKey}`);
        if (existing) return existing;
      }

      const isSystem = user.role === "system";
      // Upload titles are generated (timestamp + letter); API callers may set
      // their own title, otherwise the first filename is used.
      const finalTitle = isSystem
        ? title || sources[0]?.filename || "Vorgang"
        : services.items.generateUploadTitle();
      const item = await services.items.createItem({
        title: finalTitle,
        sources,
        createdBy: user.id,
        source: isSystem ? "api" : "upload",
        autoAssignUserId: isSystem ? null : user.id,
      });
      reply.code(201);
      return itemJson(item);
    },
  );

  // ---- items ----------------------------------------------------------------
  app.get("/api/v1/items", { preHandler: requireUser("clerk") }, async (request: AuthedRequest) => {
    const { status, assignee } = request.query as { status?: string; assignee?: string };
    const user = request.user!;
    return services.items
      .listItems({ status, assignee, viewer: { id: user.id, role: user.role } })
      .map(itemJson);
  });

  app.get(
    "/api/v1/items/:id",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest, reply) => {
      const item = services.items.getItem((request.params as { id: string }).id);
      if (!item) return reply.code(404).send({ error: "not found" });
      const viewer = request.user!;
      if (
        viewer.role === "clerk" &&
        item.assigned_user_id !== null &&
        item.assigned_user_id !== viewer.id
      ) {
        return reply.code(403).send({ error: "item is assigned to someone else" });
      }
      const ingest = services.items.ingestData(item.id);
      return {
        ...itemJson(item),
        metadata_set: ingest?.metadataSet ?? "",
        manifest: ingest?.bundle.manifest ?? [],
        documents: (ingest?.bundle.docs ?? []).map((d) => ({
          docId: d.docId,
          filename: d.filename,
          type: d.type,
          sections: d.sections.map((s) => s.name),
          notes: d.notes,
        })),
      };
    },
  );

  app.post(
    "/api/v1/items/:id/messages",
    { preHandler: [requireUser("clerk"), requireAssigned()] },
    async (request: AuthedRequest, reply) => {
      const itemId = (request.params as { id: string }).id;
      const { content, message_id } = request.body as { content?: string; message_id?: string };
      if (!content) return reply.code(400).send({ error: "content required" });
      if (message_id) {
        const ok = services.runs.answerQuestion(itemId, message_id, content);
        if (!ok) return reply.code(409).send({ error: "question no longer pending" });
        return { ok: true };
      }
      const message = services.items.addMessage(itemId, null, "user", content);
      services.ws.broadcast(itemId, {
        type: "user_message",
        item_id: itemId,
        payload: { content },
      });
      return { id: message };
    },
  );

  app.get(
    "/api/v1/items/:id/messages",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest) => {
      return services.items.messagesFor((request.params as { id: string }).id);
    },
  );

  app.post(
    "/api/v1/items/:id/runs",
    { preHandler: [requireUser("clerk"), requireAssigned()] },
    async (request: AuthedRequest, reply) => {
      const itemId = (request.params as { id: string }).id;
      const result = await services.runs.startRun(itemId, request.user!.id);
      if (typeof result !== "string") return reply.code(409).send(result);
      return reply.code(202).send({ run_id: result });
    },
  );

  app.post(
    "/api/v1/items/:id/signoff",
    { preHandler: [requireUser("clerk"), requireAssigned()] },
    async (request: AuthedRequest, reply) => {
      const itemId = (request.params as { id: string }).id;
      const submission = services.db.sqlite
        .prepare(
          "SELECT id FROM iff_submissions WHERE work_item_id = ? AND accepted = 1 AND status != 'signed_off' ORDER BY created_at DESC LIMIT 1",
        )
        .get(itemId) as { id: string } | undefined;
      if (!submission)
        return reply.code(409).send({ error: "no accepted IFF submission to sign off" });
      services.db.sqlite
        .prepare(
          "UPDATE iff_submissions SET status = 'signed_off', signed_off_at = ?, signed_off_by = ? WHERE id = ?",
        )
        .run(new Date().toISOString(), request.user!.id, submission.id);
      services.items.setStatus(itemId, "ready_for_export");
      services.items.audit(request.user!.id, "item.signoff", itemId, submission.id);
      services.ws.broadcast(itemId, {
        type: "signed_off",
        item_id: itemId,
        payload: { submission_id: submission.id },
      });
      return { ok: true };
    },
  );

  app.post(
    "/api/v1/items/:id/assign",
    { preHandler: requireUser("teamleader") },
    async (request: AuthedRequest, reply) => {
      const itemId = (request.params as { id: string }).id;
      const { user_id } = request.body as { user_id?: string | null };
      if (user_id && !services.auth.userById(user_id))
        return reply.code(400).send({ error: "unknown user" });
      services.items.assign(itemId, request.user!.id, user_id ?? null);
      return { ok: true };
    },
  );

  app.delete(
    "/api/v1/items/:id",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest, reply) => {
      const itemId = (request.params as { id: string }).id;
      const user = request.user!;
      const item = services.items.getItem(itemId);
      if (!item) return reply.code(404).send({ error: "not found" });
      if (item.assigned_user_id !== null && !["teamleader", "admin"].includes(user.role)) {
        return reply.code(403).send({ error: "item is assigned" });
      }
      const confirm =
        (request.body as { confirm?: boolean } | undefined)?.confirm === true ||
        (request.query as { confirm?: string }).confirm === "true";
      const result = services.items.deleteItem(itemId, user.id, confirm);
      if (!result.ok) return reply.code(409).send(result);
      return { ok: true };
    },
  );

  app.get(
    "/api/v1/items/:id/submissions",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest) => {
      return services.db.sqlite
        .prepare(
          "SELECT id, run_id, iff_json, rule_json, accepted, status, created_at, signed_off_at FROM iff_submissions WHERE work_item_id = ? ORDER BY created_at, rowid",
        )
        .all((request.params as { id: string }).id);
    },
  );

  // ---- file review (browser-builtin viewers where possible) ---------------
  const docType = (itemId: string, docId: string): string | undefined => {
    const ingest = services.items.ingestData(itemId);
    return ingest?.bundle.manifest.find((m) => m.docId === docId)?.type;
  };

  app.get(
    "/api/v1/items/:id/files/:docId/content",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest, reply) => {
      const { id, docId } = request.params as { id: string; docId: string };
      const item = services.items.getItem(id);
      if (!item) return reply.code(404).send({ error: "not found" });
      if (!canSeeItem(item, request.user!))
        return reply.code(403).send({ error: "item is assigned to someone else" });
      const row = services.db.sqlite
        .prepare("SELECT filename, storage_key FROM files WHERE work_item_id = ? AND doc_id = ?")
        .get(id, docId) as { filename: string; storage_key: string | null } | undefined;
      if (!row?.storage_key)
        return reply.code(404).send({ error: "no stored content for this document" });
      const data = services.store.read(row.storage_key);
      const { mime, inline } = mimeFor(docType(id, docId) ?? "unknown", data);
      reply.header("Content-Type", mime);
      reply.header(
        "Content-Disposition",
        `${inline ? "inline" : "attachment"}; filename="${row.filename.replace(/["\\]/g, "_")}"`,
      );
      return reply.send(data);
    },
  );

  app.get(
    "/api/v1/items/:id/files/:docId/mail-html",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest, reply) => {
      const { id, docId } = request.params as { id: string; docId: string };
      const item = services.items.getItem(id);
      if (!item) return reply.code(404).send({ error: "not found" });
      if (!canSeeItem(item, request.user!))
        return reply.code(403).send({ error: "item is assigned to someone else" });
      if (docType(id, docId) !== "eml")
        return reply.code(400).send({ error: "not a mail document" });
      const row = services.db.sqlite
        .prepare("SELECT storage_key FROM files WHERE work_item_id = ? AND doc_id = ?")
        .get(id, docId) as { storage_key: string | null } | undefined;
      if (!row?.storage_key) return reply.code(404).send({ error: "no stored content" });
      const html = await extractHtmlBody(services.store.read(row.storage_key));
      if (!html) return reply.code(404).send({ error: "mail has no HTML alternative" });
      // Consumed only inside <iframe sandbox> (no scripts, no same-origin).
      reply.header("Content-Type", "text/html; charset=utf-8");
      reply.header(
        "Content-Security-Policy",
        "default-src 'none'; img-src data: https:; style-src 'unsafe-inline'",
      );
      return reply.send(html);
    },
  );

  app.get(
    "/api/v1/items/:id/files/:docId/grid",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest, reply) => {
      const { id, docId } = request.params as { id: string; docId: string };
      const query = request.query as { sheet?: string; start?: string; max?: string };
      const item = services.items.getItem(id);
      if (!item) return reply.code(404).send({ error: "not found" });
      if (!canSeeItem(item, request.user!))
        return reply.code(403).send({ error: "item is assigned to someone else" });
      const type = docType(id, docId);
      if (type !== "csv" && type !== "xlsx")
        return reply.code(400).send({ error: "not a tabular document" });
      const row = services.db.sqlite
        .prepare("SELECT storage_key FROM files WHERE work_item_id = ? AND doc_id = ?")
        .get(id, docId) as { storage_key: string | null } | undefined;
      if (!row?.storage_key) return reply.code(404).send({ error: "no stored content" });
      const grid = await buildGrid(services.store.read(row.storage_key), {
        kind: type,
        sheet: query.sheet,
        start: query.start ? Number(query.start) : undefined,
        max: query.max ? Number(query.max) : undefined,
      });
      return grid;
    },
  );

  app.get(
    "/api/v1/items/:id/docs/:docId",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest, reply) => {
      const { id, docId } = request.params as { id: string; docId: string };
      const item = services.items.getItem(id);
      if (!item) return reply.code(404).send({ error: "not found" });
      if (!canSeeItem(item, request.user!))
        return reply.code(403).send({ error: "item is assigned to someone else" });
      const doc = services.items.ingestData(id)?.bundle.docs.find((d) => d.docId === docId);
      if (!doc) return reply.code(404).send({ error: "document not found" });
      return {
        docId: doc.docId,
        filename: doc.filename,
        type: doc.type,
        notes: doc.notes,
        sections: doc.sections,
      };
    },
  );

  // ---- management: users, clients, config, experiments --------------------
  app.get("/api/v1/users/detailed", { preHandler: requireUser("admin") }, async () =>
    services.auth.listUsersDetailed(),
  );

  app.patch(
    "/api/v1/users/:id",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest, reply) => {
      const { id } = request.params as { id: string };
      const patch = request.body as { role?: Role; password?: string; disabled?: boolean };
      const user = services.auth.updateUser(id, patch);
      if (!user) return reply.code(404).send({ error: "not found" });
      services.items.audit(
        request.user!.id,
        "user.update",
        id,
        JSON.stringify({
          role: patch.role,
          disabled: patch.disabled,
          passwordReset: patch.password !== undefined,
        }),
      );
      return user;
    },
  );

  app.post(
    "/api/v1/users/:id/api-key",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest, reply) => {
      const { id } = request.params as { id: string };
      const key = services.auth.rotateApiKey(id);
      if (!key)
        return reply
          .code(400)
          .send({ error: "api key rotation is only available for system users" });
      services.items.audit(request.user!.id, "user.api-key-rotate", id, "");
      return { key };
    },
  );

  app.get("/api/v1/clients", { preHandler: requireUser("clerk") }, async () =>
    services.clients.list(),
  );

  app.post(
    "/api/v1/clients",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest, reply) => {
      const body = request.body as {
        clientno?: string;
        name?: string;
        settings?: Record<string, unknown>;
      };
      if (!body.clientno || !body.name)
        return reply.code(400).send({ error: "clientno and name required" });
      const client = services.clients.create({
        clientno: body.clientno,
        name: body.name,
        settings: body.settings,
      });
      services.items.audit(request.user!.id, "client.create", client.id, body.clientno);
      reply.code(201);
      return client;
    },
  );

  app.patch(
    "/api/v1/clients/:id",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest, reply) => {
      const client = services.clients.update(
        (request.params as { id: string }).id,
        request.body as never,
      );
      if (!client) return reply.code(404).send({ error: "not found" });
      services.items.audit(request.user!.id, "client.update", client.id, "");
      return client;
    },
  );

  app.delete(
    "/api/v1/clients/:id",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest) => {
      const removed = services.clients.remove((request.params as { id: string }).id);
      services.items.audit(
        request.user!.id,
        "client.delete",
        (request.params as { id: string }).id,
        "",
      );
      return { ok: removed };
    },
  );

  app.get("/api/v1/config", { preHandler: requireUser("admin") }, async () => ({
    retentionDays: services.configService.getRetentionDays(14),
    eventCodes: services.configService.getEventCodes().entries,
  }));

  app.patch(
    "/api/v1/config",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest) => {
      const body = request.body as { retentionDays?: number };
      if (typeof body.retentionDays === "number" && body.retentionDays >= 0) {
        services.configService.setRetentionDays(Math.floor(body.retentionDays));
        services.items.audit(request.user!.id, "config.retention", "", String(body.retentionDays));
      }
      return { retentionDays: services.configService.getRetentionDays(14) };
    },
  );

  app.post(
    "/api/v1/experiments/:id/status",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest, reply) => {
      const { id } = request.params as { id: string };
      const { status } = request.body as { status?: string };
      const experiments = services.runs.listExperiments();
      const experiment = experiments.find((e) => e.id === id);
      if (!experiment || !status || !["active", "paused", "done"].includes(status)) {
        return reply.code(400).send({ error: "unknown experiment or status" });
      }
      experiment.status = status as "active" | "paused" | "done";
      services.runs.setExperiments(experiments);
      services.items.audit(request.user!.id, "experiment.status", id, status);
      return { ok: true };
    },
  );

  // ---- reporting -----------------------------------------------------------
  app.get(
    "/api/v1/reporting/overview",
    { preHandler: requireUser("teamleader") },
    async (request: AuthedRequest) => {
      const { days } = request.query as { days?: string };
      return services.reporting.overview(days ? Math.min(90, Math.max(1, Number(days))) : 14);
    },
  );

  app.get(
    "/api/v1/reporting/experiments/:id/report",
    { preHandler: requireUser("teamleader") },
    async (request: AuthedRequest, reply) => {
      const report = services.reporting.experimentReport((request.params as { id: string }).id);
      if (!report) return reply.code(404).send({ error: "experiment not found" });
      return report;
    },
  );

  // ---- runs / queue -----------------------------------------------------------
  app.get(
    "/api/v1/runs/:id",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest, reply) => {
      const run = services.runs.runById((request.params as { id: string }).id);
      if (!run) return reply.code(404).send({ error: "not found" });
      return {
        ...run,
        usage: JSON.parse(run.usage_json),
        tool_calls: services.runs.toolCallsFor(run.id),
      };
    },
  );

  app.post(
    "/api/v1/queue/runs",
    { preHandler: requireUser("teamleader") },
    async (request: AuthedRequest, reply) => {
      const { item_ids } = request.body as { item_ids: string[] };
      const jobIds: string[] = [];
      for (const itemId of item_ids ?? []) {
        const job = services.queue.enqueueRun(itemId, request.user!.id);
        if (typeof job === "string") jobIds.push(job);
      }
      reply.code(202);
      return { job_ids: jobIds };
    },
  );

  app.get("/api/v1/queue/jobs", { preHandler: requireUser("clerk") }, async () =>
    services.queue.jobs(),
  );

  // ---- users / admin ----------------------------------------------------------
  app.get("/api/v1/users", { preHandler: requireUser("clerk") }, async () =>
    services.auth.listUsers(),
  );

  app.post(
    "/api/v1/users",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest, reply) => {
      const { name, role, password } = request.body as {
        name?: string;
        role?: Role;
        password?: string;
      };
      if (!name || !role) return reply.code(400).send({ error: "name and role required" });
      const user = services.auth.createUser(name, role, password);
      services.items.audit(request.user!.id, "user.create", user.id, `${name}:${role}`);
      reply.code(201);
      return user;
    },
  );

  app.post(
    "/api/v1/config/event-codes",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest) => {
      services.configService.setEventCodes(request.body as never);
      return { ok: true };
    },
  );

  app.get(
    "/api/v1/config/event-codes",
    { preHandler: requireUser("clerk") },
    async () => services.configService.getEventCodes().entries,
  );

  app.post(
    "/api/v1/experiments",
    { preHandler: requireUser("admin") },
    async (request: AuthedRequest) => {
      services.runs.setExperiments(request.body as never);
      return { ok: true };
    },
  );

  app.get("/api/v1/experiments", { preHandler: requireUser("clerk") }, async () =>
    services.runs.listExperiments(),
  );

  // ---- monitoring (PII-free aggregates) ----------------------------------------
  app.get("/api/v1/monitoring/usage", { preHandler: requireUser("teamleader") }, async () => {
    const rows = services.db.sqlite
      .prepare(
        `SELECT model, experiment_id, variant_key, status,
                json_extract(usage_json, '$.input') as input,
                json_extract(usage_json, '$.output') as output,
                json_extract(usage_json, '$.costTotal') as cost,
                turns
         FROM agent_runs WHERE status != 'running' LIMIT 2000`,
      )
      .all() as Array<Record<string, unknown>>;
    const aggregate = { runs: rows.length, input: 0, output: 0, cost: 0, turns: 0 };
    const byVariant = new Map<
      string,
      { runs: number; input: number; output: number; cost: number }
    >();
    for (const row of rows) {
      aggregate.input += Number(row.input ?? 0);
      aggregate.output += Number(row.output ?? 0);
      aggregate.cost += Number(row.cost ?? 0);
      aggregate.turns += Number(row.turns ?? 0);
      const key = `${String(row.experiment_id ?? "-")}:${String(row.variant_key ?? "-")}`;
      const bucket = byVariant.get(key) ?? { runs: 0, input: 0, output: 0, cost: 0 };
      bucket.runs++;
      bucket.input += Number(row.input ?? 0);
      bucket.output += Number(row.output ?? 0);
      bucket.cost += Number(row.cost ?? 0);
      byVariant.set(key, bucket);
    }
    return { aggregate, by_variant: Object.fromEntries(byVariant) };
  });

  app.get("/api/v1/monitoring/tools", { preHandler: requireUser("teamleader") }, async () => {
    return services.db.sqlite
      .prepare(
        "SELECT tool, COUNT(*) as calls, AVG(duration_ms) as avg_ms, SUM(is_error) as errors FROM tool_calls GROUP BY tool ORDER BY calls DESC",
      )
      .all();
  });

  app.get("/api/v1/monitoring/violations", { preHandler: requireUser("teamleader") }, async () => {
    const rows = services.db.sqlite
      .prepare("SELECT rule_json FROM iff_submissions WHERE accepted = 0 LIMIT 2000")
      .all() as Array<{ rule_json: string }>;
    const counts = new Map<string, number>();
    for (const row of rows) {
      const parsed = JSON.parse(row.rule_json) as { violations?: Array<{ rule_id: string }> };
      for (const violation of parsed.violations ?? []) {
        counts.set(violation.rule_id, (counts.get(violation.rule_id) ?? 0) + 1);
      }
    }
    return Object.fromEntries(counts);
  });

  app.get("/api/v1/audit", { preHandler: requireUser("admin") }, async () => {
    return services.db.sqlite
      .prepare(
        "SELECT actor_id, action, target, detail, created_at FROM audit_log ORDER BY id DESC LIMIT 500",
      )
      .all();
  });

  // ---- export -------------------------------------------------------------------
  app.post(
    "/api/v1/export",
    { preHandler: requireUser("clerk") },
    async (request: AuthedRequest, reply) => {
      const { item_ids, all_ready } = request.body as { item_ids?: string[]; all_ready?: boolean };
      const ids = all_ready
        ? services.export.readyItemIds()
        : services.export.readyItemIds(item_ids);
      await services.export.sendZip(reply, ids, request.user!.id);
      return reply;
    },
  );

  // ---- websocket ------------------------------------------------------------------
  app.get("/ws", { websocket: true }, (socket, request: AuthedRequest) => {
    const query = request.query as { item?: string };
    const user = services.auth.authenticateRequest(
      request.cookies.cch_session,
      request.headers.authorization,
    );
    if (!user || !query.item) {
      socket.close(4001, "unauthorized");
      return;
    }
    services.ws.join(query.item, socket);
    socket.send(
      JSON.stringify({ type: "hello", item_id: query.item, ts: new Date().toISOString() }),
    );
  });

  // ---- static web -------------------------------------------------------------------
  if (config.webDistDir) {
    const root = path.resolve(config.webDistDir);
    mkdirSync(root, { recursive: true });
    await app.register(fastifyStatic, { root, prefix: "/" });
  }

  return app;
}
