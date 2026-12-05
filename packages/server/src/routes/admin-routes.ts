import type { FastifyInstance } from "fastify";
import type { Role } from "../auth.ts";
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
    const user = services.auth.createUser(name, role, password);
    services.items.audit(request.user!.id, "user.create", user.id, `${name}:${role}`);
    reply.code(201);
    return user;
  });

  app.patch(
    "/api/v1/users/:id",
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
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
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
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
    { preHandler: guards.requireUser("admin") },
    async (request, reply) => {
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
    { preHandler: guards.requireUser("admin") },
    async (request) => {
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

  // ---- config ----------------------------------------------------------------
  app.get("/api/v1/config", { preHandler: guards.requireUser("admin") }, async () => ({
    retentionDays: services.configService.getRetentionDays(14),
    eventCodes: services.configService.getEventCodes().entries,
  }));

  app.patch("/api/v1/config", { preHandler: guards.requireUser("admin") }, async (request) => {
    const body = request.body as { retentionDays?: number };
    if (typeof body.retentionDays === "number" && body.retentionDays >= 0) {
      services.configService.setRetentionDays(Math.floor(body.retentionDays));
      services.items.audit(request.user!.id, "config.retention", "", String(body.retentionDays));
    }
    return { retentionDays: services.configService.getRetentionDays(14) };
  });

  app.post(
    "/api/v1/config/event-codes",
    { preHandler: guards.requireUser("admin") },
    async (request) => {
      services.configService.setEventCodes(request.body as never);
      return { ok: true };
    },
  );

  app.get(
    "/api/v1/config/event-codes",
    { preHandler: guards.requireUser("clerk") },
    async () => services.configService.getEventCodes().entries,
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
    const next = services.configService.setAiSettings(body);
    services.items.audit(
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

  // ---- experiments -------------------------------------------------------------
  app.post("/api/v1/experiments", { preHandler: guards.requireUser("admin") }, async (request) => {
    services.runs.setExperiments(request.body as never);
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

  // ---- queue --------------------------------------------------------------------
  app.post(
    "/api/v1/queue/runs",
    { preHandler: guards.requireUser("teamleader") },
    async (request, reply) => {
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

  app.get("/api/v1/queue/jobs", { preHandler: guards.requireUser("clerk") }, async () =>
    services.queue.jobs(),
  );

  // ---- audit -----------------------------------------------------------------------
  app.get("/api/v1/audit", { preHandler: guards.requireUser("admin") }, async () => {
    return services.db.sqlite
      .prepare(
        "SELECT actor_id, action, target, detail, created_at FROM audit_log ORDER BY id DESC LIMIT 500",
      )
      .all();
  });
}
