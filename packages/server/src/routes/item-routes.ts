import type { FastifyInstance } from "fastify";
import { buildItemTrace } from "../trace.ts";
import { canSeeItem, type RouteContext } from "./helpers.ts";

/** Intake, work-item CRUD, chat, runs, sign-off, assignment, deletion. */
export function registerItemRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { services, guards } = ctx;

  // ---- intake -------------------------------------------------------------
  app.post("/api/v1/items", { preHandler: guards.requireUser("clerk") }, async (request, reply) => {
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
    // An empty work item (no files) is valid when it carries a title — the
    // clerk creates the Vorgang manually and appends documents later.
    if (sources.length === 0 && !title.trim()) {
      return reply.code(400).send({ error: "at least one file or a title is required" });
    }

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
      : title.trim() || services.items.generateUploadTitle();
    const item = await services.items.createItem({
      title: finalTitle,
      sources,
      createdBy: user.id,
      source: isSystem ? "api" : "upload",
      autoAssignUserId: isSystem ? null : user.id,
    });
    reply.code(201);
    return item;
  });

  // Append documents to an existing item (assigned clerk or leadership).
  app.post(
    "/api/v1/items/:id/files",
    { preHandler: [guards.requireUser("clerk"), guards.requireAssigned()] },
    async (request, reply) => {
      const itemId = (request.params as { id: string }).id;
      const item = services.items.getItem(itemId);
      if (!item) return reply.code(404).send({ error: "not found" });
      if (item.status === "exported")
        return reply.code(409).send({ error: "Vorgang ist exportiert und abgeschlossen" });
      if (item.status === "running" || item.status === "queued") {
        return reply.code(409).send({
          error:
            "Vorgang wird gerade bearbeitet — Dateien anhängen ist während eines Laufs gesperrt",
        });
      }

      if (!request.headers["content-type"]?.includes("multipart/form-data")) {
        return reply.code(400).send({ error: "multipart/form-data mit Dateien erforderlich" });
      }
      const sources: Array<{ filename: string; data: Buffer }> = [];
      for await (const part of request.parts()) {
        if (part.type === "file") {
          sources.push({
            filename: part.filename || `file-${sources.length + 1}`,
            data: await part.toBuffer(),
          });
        }
      }
      if (sources.length === 0) {
        return reply.code(400).send({ error: "mindestens eine Datei erforderlich" });
      }

      const result = await services.items.appendFiles(itemId, sources, request.user!.id);
      if (!result.ok) return reply.code(409).send({ error: result.reason });
      services.ws.broadcast(itemId, { type: "files_appended", item_id: itemId });
      const ingest = services.items.ingestData(itemId);
      return {
        ...services.items.getItem(itemId)!,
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

  // ---- items ----------------------------------------------------------------
  app.get("/api/v1/items", { preHandler: guards.requireUser("clerk") }, async (request) => {
    const { status, assignee } = request.query as { status?: string; assignee?: string };
    const user = request.user!;
    return services.items
      .listItems({ status, assignee, viewer: { id: user.id, role: user.role } })
      .map((item) => ({ ...item }));
  });

  app.get(
    "/api/v1/items/:id",
    { preHandler: [guards.requireUser("clerk"), guards.requireCanSee()] },
    async (request, reply) => {
      const item = services.items.getItem((request.params as { id: string }).id)!;
      const ingest = services.items.ingestData(item.id);
      return {
        ...item,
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
    { preHandler: [guards.requireUser("clerk"), guards.requireAssigned()] },
    async (request, reply) => {
      const itemId = (request.params as { id: string }).id;
      const item = services.items.getItem(itemId);
      if (item?.status === "exported")
        return reply.code(409).send({ error: "Vorgang ist exportiert und abgeschlossen" });
      const { content, message_id } = request.body as { content?: string; message_id?: string };
      if (!content) return reply.code(400).send({ error: "content required" });
      if (content.length > 8000)
        return reply.code(400).send({ error: "Nachricht zu lang (maximal 8000 Zeichen)" });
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
    { preHandler: [guards.requireUser("clerk"), guards.requireCanSee()] },
    async (request) => {
      return services.items.messagesFor((request.params as { id: string }).id);
    },
  );

  // Tool calls across all runs of the item, in execution order — the chat
  // stream interleaves them at their chronological position.
  app.get(
    "/api/v1/items/:id/tool-calls",
    { preHandler: [guards.requireUser("clerk"), guards.requireCanSee()] },
    async (request) => {
      const itemId = (request.params as { id: string }).id;
      return services.db.sqlite
        .prepare(
          `SELECT tc.tool_call_id, tc.run_id, tc.tool, tc.args_summary, tc.duration_ms, tc.is_error, tc.created_at
           FROM tool_calls tc JOIN agent_runs r ON r.id = tc.run_id
           WHERE r.work_item_id = ? ORDER BY tc.created_at, tc.id`,
        )
        .all(itemId);
    },
  );

  app.post(
    "/api/v1/items/:id/runs",
    { preHandler: [guards.requireUser("clerk"), guards.requireAssigned()] },
    async (request, reply) => {
      const itemId = (request.params as { id: string }).id;
      const result = await services.runs.startRun(itemId, request.user!.id);
      if (typeof result !== "string") return reply.code(409).send(result);
      return reply.code(202).send({ run_id: result });
    },
  );

  app.post(
    "/api/v1/items/:id/signoff",
    { preHandler: [guards.requireUser("clerk"), guards.requireAssigned()] },
    async (request, reply) => {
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
    "/api/v1/items/:id/revoke-signoff",
    { preHandler: [guards.requireUser("clerk"), guards.requireAssigned()] },
    async (request, reply) => {
      const itemId = (request.params as { id: string }).id;
      const item = services.items.getItem(itemId);
      if (!item) return reply.code(404).send({ error: "not found" });
      if (item.status !== "ready_for_export")
        return reply
          .code(409)
          .send({ error: "nur freigegebene Vorgänge können widerrufen werden" });
      const submission = services.db.sqlite
        .prepare(
          "SELECT id FROM iff_submissions WHERE work_item_id = ? AND status = 'signed_off' ORDER BY created_at DESC LIMIT 1",
        )
        .get(itemId) as { id: string } | undefined;
      if (!submission) return reply.code(409).send({ error: "no signed-off submission found" });
      services.db.sqlite
        .prepare(
          "UPDATE iff_submissions SET status = 'accepted', signed_off_at = NULL, signed_off_by = NULL WHERE id = ?",
        )
        .run(submission.id);
      services.items.setStatus(itemId, "awaiting_signoff");
      services.items.audit(request.user!.id, "item.revoke-signoff", itemId, submission.id);
      services.ws.broadcast(itemId, {
        type: "signoff_revoked",
        item_id: itemId,
        payload: { submission_id: submission.id },
      });
      return { ok: true };
    },
  );

  app.post(
    "/api/v1/items/:id/assign",
    { preHandler: guards.requireUser("teamleader") },
    async (request, reply) => {
      const itemId = (request.params as { id: string }).id;
      const { user_id } = request.body as { user_id?: string | null };
      if (user_id && !services.auth.userById(user_id))
        return reply.code(400).send({ error: "unknown user" });
      services.items.assign(itemId, request.user!.id, user_id ?? null);
      return { ok: true };
    },
  );

  // Rename a work item — the assigned clerk or leadership.
  app.patch(
    "/api/v1/items/:id",
    { preHandler: [guards.requireUser("clerk"), guards.requireAssigned()] },
    async (request, reply) => {
      const itemId = (request.params as { id: string }).id;
      const { title } = request.body as { title?: string };
      const trimmed = title?.trim();
      if (!trimmed) return reply.code(400).send({ error: "title required" });
      if (trimmed.length > 200)
        return reply.code(400).send({ error: "Titel zu lang (max. 200 Zeichen)" });
      const item = services.items.getItem(itemId);
      if (!item) return reply.code(404).send({ error: "not found" });
      if (item.status === "exported")
        return reply.code(409).send({ error: "Vorgang ist exportiert und abgeschlossen" });
      services.items.renameItem(itemId, trimmed, request.user!.id);
      services.ws.broadcast(itemId, { type: "item_renamed", item_id: itemId });
      return { ok: true, title: trimmed };
    },
  );

  // Export preview: converts the LATEST IFF submission with the ACTIVE
  // conversion and returns the XML the batch export would produce — so the
  // reviewing clerk sees the conversion result before signing off.
  app.get(
    "/api/v1/items/:id/export-preview",
    { preHandler: [guards.requireUser("clerk"), guards.requireCanSee()] },
    async (request, reply) => {
      const itemId = (request.params as { id: string }).id;
      const latest = services.db.sqlite
        .prepare(
          "SELECT iff_json FROM iff_submissions WHERE work_item_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        )
        .get(itemId) as { iff_json: string } | undefined;
      if (!latest) return reply.code(404).send({ error: "keine IFF-Einreichung im Vorgang" });
      const adapter = services.export.activeAdapter();
      const iff = JSON.parse(latest.iff_json);
      const check = adapter.check(iff);
      if (!check.ok) {
        return reply.code(422).send({
          error: "Regelprüfung fehlgeschlagen",
          violations: check.violations,
          warnings: check.warnings,
        });
      }
      try {
        const files = adapter.serialize(iff).files;
        reply.header("content-type", "application/xml; charset=utf-8");
        return files.map((f) => f.content).join("\n");
      } catch (error) {
        return reply.code(422).send({
          error: `Konvertierung fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    },
  );

  app.delete(
    "/api/v1/items/:id",
    { preHandler: guards.requireUser("clerk") },
    async (request, reply) => {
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
    { preHandler: [guards.requireUser("clerk"), guards.requireCanSee()] },
    async (request) => {
      return services.db.sqlite
        .prepare(
          "SELECT id, run_id, iff_json, rule_json, accepted, status, created_at, signed_off_at FROM iff_submissions WHERE work_item_id = ? ORDER BY created_at, rowid",
        )
        .all((request.params as { id: string }).id);
    },
  );

  // ---- runs -----------------------------------------------------------------
  app.get(
    "/api/v1/runs/:id",
    { preHandler: guards.requireUser("clerk") },
    async (request, reply) => {
      const run = services.runs.runById((request.params as { id: string }).id);
      if (!run) return reply.code(404).send({ error: "not found" });
      // Run details are PII-free, but visibility follows the item.
      const item = services.items.getItem(run.work_item_id);
      if (!item) return reply.code(404).send({ error: "not found" });
      const user = request.user!;
      if (user.role === "clerk" && !canSeeItem(item, user)) {
        return reply.code(403).send({ error: "item is assigned to someone else" });
      }
      return {
        ...run,
        usage: JSON.parse(run.usage_json),
        tool_calls: services.runs.toolCallsFor(run.id),
      };
    },
  );

  // Admin review export: full plaintext trace of one item.
  app.get(
    "/api/v1/items/:id/trace",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const itemId = (request.params as { id: string }).id;
      const trace = buildItemTrace(services.db, services.items, itemId);
      if (trace === null) return reply.code(404).send({ error: "not found" });
      reply.header("Content-Type", "text/plain; charset=utf-8");
      reply.header("Content-Disposition", `attachment; filename="trace-${itemId}.txt"`);
      services.items.audit(request.user!.id, "item.trace", itemId, "");
      return trace;
    },
  );
}
