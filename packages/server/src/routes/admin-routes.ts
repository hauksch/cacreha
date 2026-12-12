import { buildSystemPrompt } from "@cch/agent";
import type { FastifyInstance } from "fastify";
import { XmlDocument } from "libxml2-wasm";
import type { Role } from "../auth.ts";
import {
  compileScript,
  errorMessage,
  runConversionScript,
  validateAgainstXsd,
} from "../export-adapter.ts";
import { conversionTestSuite } from "../export-testsuite.ts";
import type { RouteContext } from "./helpers.ts";

/** Admin management: users, clients, config, experiments. */
export function registerAdminRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { services, guards } = ctx;

  // ---- users ---------------------------------------------------------------
  app.get("/api/v1/users", { preHandler: guards.requireUser("clerk") }, async () =>
    services.auth.listUsers(),
  );

  app.get("/api/v1/users/detailed", { preHandler: guards.requireUser("admin") }, async () =>
    services.auth.listUsersDetailed(),
  );

  app.post("/api/v1/users", { preHandler: guards.requireUser("admin") }, async (request, reply) => {
    const { name, role, password } = request.body as {
      name?: string;
      role?: Role;
      password?: string;
    };
    if (!name || !role) return reply.code(400).send({ error: "name and role required" });
    const user = await services.auth.createUser(name, role, password);
    await services.items.audit(request.user!.id, "user.create", user.id, `${name}:${role}`);
    reply.code(201);
    return user;
  });

  app.patch(
    "/api/v1/users/:id",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const patch = request.body as { role?: Role; password?: string; disabled?: boolean };
      const user = await services.auth.updateUser(id, patch);
      if (!user) return reply.code(404).send({ error: "not found" });
      await services.items.audit(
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
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const key = await services.auth.rotateApiKey(id);
      if (!key)
        return reply
          .code(400)
          .send({ error: "api key rotation is only available for system users" });
      await services.items.audit(request.user!.id, "user.api-key-rotate", id, "");
      return { key };
    },
  );

  // ---- clients („Gläubiger“) -------------------------------------------------
  app.get("/api/v1/clients", { preHandler: guards.requireUser("clerk") }, async () =>
    services.clients.list(),
  );

  app.post(
    "/api/v1/clients",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const body = request.body as {
        clientno?: string;
        name?: string;
        settings?: Record<string, unknown>;
      };
      if (!body.clientno || !body.name)
        return reply.code(400).send({ error: "clientno and name required" });
      const client = await services.clients.create({
        clientno: body.clientno,
        name: body.name,
        settings: body.settings,
      });
      await services.items.audit(request.user!.id, "client.create", client.id, body.clientno);
      reply.code(201);
      return client;
    },
  );

  app.patch(
    "/api/v1/clients/:id",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const client = await services.clients.update(
        (request.params as { id: string }).id,
        request.body as never,
      );
      if (!client) return reply.code(404).send({ error: "not found" });
      await services.items.audit(request.user!.id, "client.update", client.id, "");
      return client;
    },
  );

  app.delete(
    "/api/v1/clients/:id",
    { preHandler: guards.requireUser("admin") },
    async (request) => {
      const removed = await services.clients.remove((request.params as { id: string }).id);
      await services.items.audit(
        request.user!.id,
        "client.delete",
        (request.params as { id: string }).id,
        "",
      );
      return { ok: removed };
    },
  );

  // ---- config ----------------------------------------------------------------
  app.get("/api/v1/config", { preHandler: guards.requireUser("admin") }, async () => ({
    retentionDays: await services.configService.getRetentionDays(14),
    eventCodes: (await services.configService.getEventCodes()).entries,
  }));

  app.patch("/api/v1/config", { preHandler: guards.requireUser("admin") }, async (request) => {
    const body = request.body as { retentionDays?: number };
    if (typeof body.retentionDays === "number" && body.retentionDays >= 0) {
      await services.configService.setRetentionDays(Math.floor(body.retentionDays));
      await services.items.audit(
        request.user!.id,
        "config.retention",
        "",
        String(body.retentionDays),
      );
    }
    return { retentionDays: await services.configService.getRetentionDays(14) };
  });

  app.post(
    "/api/v1/config/event-codes",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const entries = request.body as Array<{
        code?: string;
        label?: string;
        category?: string;
        sign?: string | null;
      }>;
      const problems = validateEventCodes(entries);
      if (problems.length > 0) return reply.code(400).send({ error: problems.join(" ") });
      await services.configService.setEventCodes(entries as never);
      await services.items.audit(
        request.user!.id,
        "config.event-codes",
        "",
        `${entries.length} Codes`,
      );
      return { ok: true };
    },
  );

  app.get(
    "/api/v1/config/event-codes",
    { preHandler: guards.requireUser("clerk") },
    async () => (await services.configService.getEventCodes()).entries,
  );

  app.get("/api/v1/config/ai", { preHandler: guards.requireUser("admin") }, async () =>
    services.configService.getAiSettings(),
  );

  app.patch("/api/v1/config/ai", { preHandler: guards.requireUser("admin") }, async (request) => {
    const body = request.body as {
      provider?: string;
      model?: string;
      thinkingLevel?: string;
      baseUrls?: Record<string, string>;
    };
    const next = await services.configService.setAiSettings(body);
    await services.items.audit(
      request.user!.id,
      "config.ai",
      "",
      JSON.stringify({
        provider: next.provider,
        model: next.model,
        thinkingLevel: next.thinkingLevel,
      }),
    );
    return next;
  });

  // ---- export conversion (script + XSD) --------------------------------------
  app.get("/api/v1/config/export-adapter", { preHandler: guards.requireUser("admin") }, async () =>
    services.configService.getExportAdapter(),
  );

  app.put(
    "/api/v1/config/export-adapter",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const body = request.body as {
        script?: string | null;
        xsd?: string | null;
        name?: string | null;
      };
      // Validate drafts before they become the active conversion.
      if (body.script !== undefined && body.script !== null && body.script.trim() !== "") {
        try {
          compileScript(body.script);
        } catch (error) {
          return reply.code(400).send({
            error: `Konvertierungsskript ist nicht gültiges JavaScript: ${errorMessage(error)}`,
          });
        }
      }
      if (body.xsd !== undefined && body.xsd !== null && body.xsd.trim() !== "") {
        try {
          const doc = XmlDocument.fromString(body.xsd);
          doc.dispose();
        } catch (error) {
          return reply
            .code(400)
            .send({ error: `XSD ist kein wohlgeformtes XML: ${errorMessage(error)}` });
        }
      }
      await services.configService.setExportAdapter({
        script: body.script === undefined ? undefined : body.script?.trim() || null,
        xsd: body.xsd === undefined ? undefined : body.xsd?.trim() || null,
        name: body.name === undefined ? undefined : body.name?.trim() || null,
      });
      await services.items.audit(
        request.user!.id,
        "config.export-adapter",
        "",
        `script: ${body.script === undefined ? "unchanged" : body.script ? "set" : "cleared"}, xsd: ${body.xsd === undefined ? "unchanged" : body.xsd ? "set" : "cleared"}`,
      );
      return services.configService.getExportAdapter();
    },
  );

  /** Runs the built-in conversion test suite; drafts override stored config. */
  app.post(
    "/api/v1/config/export-adapter/test",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const body = request.body as { script?: string | null; xsd?: string | null } | undefined;
      const stored = await services.configService.getExportAdapter();
      const script = body?.script !== undefined ? body.script : stored.script;
      const xsd = body?.xsd !== undefined ? body.xsd : stored.xsd;
      if (!script || script.trim() === "")
        return reply.code(400).send({ error: "kein Konvertierungsskript hinterlegt" });

      const results = conversionTestSuite().map((sample) => {
        const started = Date.now();
        let run: ReturnType<typeof runConversionScript> | undefined;
        let convertError: string | undefined;
        try {
          run = runConversionScript(script, sample.iff);
        } catch (error) {
          convertError = errorMessage(error);
        }
        let xsdErrors: string[] = [];
        let wellFormed = false;
        if (run && xsd && xsd.trim() !== "") {
          const check = validateAgainstXsd(run.files[0]?.content ?? "", xsd);
          xsdErrors = check.errors;
          wellFormed = check.wellFormed;
        } else if (run) {
          // Without an XSD only well-formedness is checked.
          try {
            const doc = XmlDocument.fromString(run.files[0]?.content ?? "");
            doc.dispose();
            wellFormed = true;
          } catch (error) {
            xsdErrors = [`XML nicht wohlgeformt: ${errorMessage(error)}`];
          }
        }
        const xml = run?.files[0]?.content ?? "";
        return {
          name: sample.name,
          description: sample.description,
          ok: !convertError && wellFormed && xsdErrors.length === 0,
          convertError,
          wellFormed,
          xsdErrors,
          xmlFiles: run?.files.map((f) => f.name) ?? [],
          logs: run?.logs ?? [],
          preview: xml.slice(0, 1200),
          durationMs: Date.now() - started,
        };
      });
      await services.items.audit(
        request.user!.id,
        "config.export-adapter.test",
        "",
        `${results.filter((r) => r.ok).length}/${results.length} bestanden`,
      );
      return { results };
    },
  );

  // ---- AI transcription endpoint + extraction toggles ---------------------------
  app.get("/api/v1/config/transcription", { preHandler: guards.requireUser("admin") }, async () =>
    services.configService.getTranscription(),
  );

  app.patch(
    "/api/v1/config/transcription",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const body = request.body as Partial<{
        apiStyle: string;
        model: string;
        baseUrl: string;
        apiKeyEnv: string;
        promptDefault: string;
        maxChars: number;
      }>;
      if (body.apiStyle !== undefined && !["anthropic", "openai"].includes(body.apiStyle)) {
        return reply.code(400).send({ error: "apiStyle muss anthropic oder openai sein" });
      }
      if (body.maxChars !== undefined && (!Number.isFinite(body.maxChars) || body.maxChars < 200)) {
        return reply.code(400).send({ error: "maxChars muss eine Zahl ≥ 200 sein" });
      }
      const next = await services.configService.setTranscription({
        apiStyle: body.apiStyle as "anthropic" | "openai" | undefined,
        model: body.model?.trim(),
        baseUrl: body.baseUrl?.trim(),
        apiKeyEnv: body.apiKeyEnv?.trim(),
        promptDefault: body.promptDefault?.trim(),
        maxChars: body.maxChars,
      });
      await services.items.audit(
        request.user!.id,
        "config.transcription",
        "",
        `style=${next.apiStyle} model=${next.model} keyEnv=${next.apiKeyEnv}`,
      );
      return next;
    },
  );

  app.get("/api/v1/config/extraction", { preHandler: guards.requireUser("admin") }, async () =>
    services.configService.getExtraction(),
  );

  app.patch(
    "/api/v1/config/extraction",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const body = request.body as Partial<{ ocr: boolean; ai: boolean }>;
      for (const key of ["ocr", "ai"] as const) {
        if (body[key] !== undefined && typeof body[key] !== "boolean") {
          return reply.code(400).send({ error: `${key} muss true oder false sein` });
        }
      }
      const next = await services.configService.setExtraction(body);
      await services.items.audit(
        request.user!.id,
        "config.extraction",
        "",
        `ocr=${next.ocr} ai=${next.ai}`,
      );
      return next;
    },
  );

  // ---- number pattern hints (agent prompt injection) ---------------------------
  app.get("/api/v1/config/number-hints", { preHandler: guards.requireUser("admin") }, async () =>
    services.configService.getNumberHints(),
  );

  app.patch(
    "/api/v1/config/number-hints",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const body = request.body as { casePattern?: string; clientPattern?: string };
      for (const [key, pattern] of Object.entries(body)) {
        if (typeof pattern !== "string" || pattern.trim() === "") continue;
        try {
          new RegExp(pattern);
        } catch (error) {
          return reply
            .code(400)
            .send({ error: `${key} ist kein gültiger regulärer Ausdruck: ${errorMessage(error)}` });
        }
      }
      const next = await services.configService.setNumberHints({
        casePattern: body.casePattern?.trim() || undefined,
        clientPattern: body.clientPattern?.trim() || undefined,
      });
      await services.items.audit(
        request.user!.id,
        "config.number-hints",
        "",
        `case=${next.casePattern} client=${next.clientPattern}`,
      );
      return next;
    },
  );

  // ---- prompt preview ----------------------------------------------------------
  /** Composes a variant's system prompt (or the default when no override). */
  app.post(
    "/api/v1/config/prompt-preview",
    { preHandler: guards.requireUser("admin") },
    async (request) => {
      const body = request.body as { prepend?: string; override?: string; append?: string };
      const prompt = buildSystemPrompt({
        metadataSet: "(Vorgangs-Metadaten: Dokumentliste, AZ-Kandidaten, Ereigniscodes …)",
        patch: {
          prepend: body.prepend || undefined,
          override: body.override || undefined,
          append: body.append || undefined,
        },
      });
      return { prompt };
    },
  );

  // ---- experiments -------------------------------------------------------------
  app.post("/api/v1/experiments", { preHandler: guards.requireUser("admin") }, async (request) => {
    await services.runs.setExperiments(request.body as never);
    return { ok: true };
  });

  app.get("/api/v1/experiments", { preHandler: guards.requireUser("clerk") }, async () =>
    services.runs.listExperiments(),
  );

  app.post(
    "/api/v1/experiments/:id/status",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { status } = request.body as { status?: string };
      const experiments = await services.runs.listExperiments();
      const experiment = experiments.find((e) => e.id === id);
      if (!experiment || !status || !["active", "paused", "done"].includes(status)) {
        return reply.code(400).send({ error: "unknown experiment or status" });
      }
      experiment.status = status as "active" | "paused" | "done";
      await services.runs.setExperiments(experiments);
      await services.items.audit(request.user!.id, "experiment.status", id, status);
      return { ok: true };
    },
  );

  // ---- queue --------------------------------------------------------------------
  app.post(
    "/api/v1/queue/runs",
    { preHandler: guards.requireUser("teamleader") },
    async (request, reply) => {
      const { item_ids } = request.body as { item_ids: string[] };
      const jobIds: string[] = [];
      for (const itemId of item_ids ?? []) {
        const job = await services.queue.enqueueRun(itemId, request.user!.id);
        if (typeof job === "string") jobIds.push(job);
      }
      reply.code(202);
      return { job_ids: jobIds };
    },
  );

  app.get("/api/v1/queue/jobs", { preHandler: guards.requireUser("clerk") }, async () =>
    services.queue.jobs(),
  );

  // ---- audit -----------------------------------------------------------------------
  app.get("/api/v1/audit", { preHandler: guards.requireUser("admin") }, async () => {
    return services.db.all(
      "SELECT actor_id, action, target, detail, created_at FROM audit_log ORDER BY id DESC LIMIT 500",
    );
  });
}

const CATEGORY_PREFIX: Record<string, string> = {
  principal: "H",
  cost: "K",
  payment_credit: "Z",
};

/** Rule checks for the event-code table: 5-char codes, prefix/category match,
    plausible sign, no duplicates. Returns German problem sentences. */
export function validateEventCodes(
  entries: Array<{ code?: string; label?: string; category?: string; sign?: string | null }>,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  entries.forEach((entry, index) => {
    const where = `Zeile ${index + 1}`;
    const code = entry.code ?? "";
    if (!/^[HKZ]\d{1,4}$/.test(code)) {
      problems.push(
        `${where}: Code „${code || "leer"}“ muss dem Muster H/K/Z + 1–4 Ziffern folgen (z. B. H05).`,
      );
      return;
    }
    const prefix = code[0]!;
    const expectedPrefix = entry.category ? CATEGORY_PREFIX[entry.category] : undefined;
    if (expectedPrefix && expectedPrefix !== prefix) {
      problems.push(
        `${where}: Kategorie passt nicht zum Präfix von „${code}“ (${entry.category} erwartet ${expectedPrefix}).`,
      );
    }
    if (!entry.category || !CATEGORY_PREFIX[entry.category]) {
      problems.push(`${where}: unbekannte Kategorie „${entry.category ?? "leer"}“.`);
    }
    if (
      entry.sign !== null &&
      entry.sign !== undefined &&
      !["positive", "negative"].includes(entry.sign)
    ) {
      problems.push(`${where}: Vorzeichen muss positiv, negativ oder beliebig sein.`);
    }
    if (prefix !== "Z" && entry.sign === "negative") {
      problems.push(`${where}: nur Z-Codes dürfen negativ gebucht werden.`);
    }
    if (seen.has(code)) problems.push(`${where}: Code „${code}“ ist doppelt.`);
    seen.add(code);
  });
  return problems;
}
