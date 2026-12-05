import type { FastifyInstance } from "fastify";
import type { RouteContext } from "./helpers.ts";

/** Auth, session and demo-info routes. */
export function registerAuthRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { services, guards } = ctx;

  app.post("/api/v1/auth/login", async (request, reply) => {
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

  app.post("/api/v1/auth/logout", { preHandler: guards.requireUser() }, async (request, reply) => {
    if (request.sessionId) services.auth.destroySession(request.sessionId);
    reply.clearCookie("cch_session", { path: "/" });
    return { ok: true };
  });

  app.get("/api/v1/auth/me", { preHandler: guards.requireUser() }, async (request) => ({
    user: request.user,
    demo: services.demoInfo !== undefined,
  }));

  app.get("/api/v1/demo/info", async () => {
    if (!services.demoInfo) return { demo: false };
    return { demo: true, accounts: services.demoInfo.accounts };
  });
}
