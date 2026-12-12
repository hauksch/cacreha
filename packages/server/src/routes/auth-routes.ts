import type { FastifyInstance, FastifyRequest } from "fastify";
import type { RouteContext } from "./helpers.ts";

/** Login brute-force guard: per-IP fixed window on failed attempts. */
const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX_FAILURES = 10;
const failureCounts = new Map<string, { count: number; windowStart: number }>();

function clientIp(request: FastifyRequest): string {
  return request.ip ?? "unknown";
}

function loginBlocked(request: FastifyRequest): { blocked: boolean; retryAfterS: number } {
  const key = clientIp(request);
  const entry = failureCounts.get(key);
  if (!entry) return { blocked: false, retryAfterS: 0 };
  if (Date.now() - entry.windowStart > RATE_WINDOW_MS) {
    failureCounts.delete(key);
    return { blocked: false, retryAfterS: 0 };
  }
  return {
    blocked: entry.count >= RATE_MAX_FAILURES,
    retryAfterS: Math.ceil((entry.windowStart + RATE_WINDOW_MS - Date.now()) / 1000),
  };
}

function recordLoginFailure(request: FastifyRequest): void {
  const key = clientIp(request);
  const entry = failureCounts.get(key);
  if (!entry || Date.now() - entry.windowStart > RATE_WINDOW_MS) {
    failureCounts.set(key, { count: 1, windowStart: Date.now() });
  } else {
    entry.count++;
  }
}

function clearLoginFailures(request: FastifyRequest): void {
  failureCounts.delete(clientIp(request));
}

/** Test hook: the limiter is process-wide by design. */
export function resetLoginRateLimit(): void {
  failureCounts.clear();
}

/** Auth, session and demo-info routes. */
export function registerAuthRoutes(
  app: FastifyInstance,
  ctx: RouteContext & { cookieSecure?: boolean },
): void {
  const { services, guards } = ctx;
  // Only meaningful behind TLS; deployments set CCH_COOKIE_SECURE=1 there.
  const cookieSecure = ctx.cookieSecure ?? false;

  app.post("/api/v1/auth/login", async (request, reply) => {
    const { name, password } = (request.body ?? {}) as { name?: string; password?: string };
    if (!name || !password) return reply.code(400).send({ error: "name and password required" });
    const gate = loginBlocked(request);
    if (gate.blocked) {
      reply.header("Retry-After", String(gate.retryAfterS));
      return reply
        .code(429)
        .send({ error: "zu viele fehlgeschlagene Anmeldungen — später erneut" });
    }
    const result = await services.auth.authenticatePassword(name, password);
    if (!result) {
      recordLoginFailure(request);
      return reply.code(401).send({ error: "invalid credentials" });
    }
    clearLoginFailures(request);
    reply.setCookie("cch_session", result.sessionId, {
      httpOnly: true,
      sameSite: "strict",
      secure: cookieSecure,
      path: "/",
      maxAge: 7 * 24 * 3600,
    });
    return { user: result.user };
  });

  app.post("/api/v1/auth/logout", { preHandler: guards.requireUser() }, async (request, reply) => {
    if (request.sessionId) await services.auth.destroySession(request.sessionId);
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
