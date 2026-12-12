import { createReadStream, mkdirSync } from "node:fs";
import path from "node:path";
import { fastifyCookie } from "@fastify/cookie";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import type { ServerConfig } from "./config.ts";
import { registerAdminRoutes } from "./routes/admin-routes.ts";
import { registerAuthRoutes } from "./routes/auth-routes.ts";
import { registerExportRoutes } from "./routes/export-routes.ts";
import { registerFileRoutes } from "./routes/file-routes.ts";
import { type AuthedRequest, makeGuards } from "./routes/helpers.ts";
import { registerItemRoutes } from "./routes/item-routes.ts";
import { registerMonitoringRoutes } from "./routes/monitoring-routes.ts";
import { registerReportingRoutes } from "./routes/reporting-routes.ts";
import { registerWsRoute } from "./routes/ws-routes.ts";
import type { AppServices } from "./services.ts";

export type { AppServices } from "./services.ts";

/** Auth resolution + CSRF for /api routes. */
function registerAuthHook(app: FastifyInstance, services: AppServices): void {
  app.addHook("onRequest", async (request: AuthedRequest, reply) => {
    if (!request.url.startsWith("/api/")) return;
    const sessionId = request.cookies.cch_session;
    const user = await services.auth.authenticateRequest(sessionId, request.headers.authorization);
    request.user = user ?? undefined;
    request.sessionId = sessionId;
    const isApi = request.headers.authorization?.startsWith("Bearer ");
    const mutating = ["POST", "PUT", "PATCH", "DELETE"].includes(request.method);
    if (
      mutating &&
      !isApi &&
      request.url !== "/api/v1/auth/login" &&
      request.headers["x-cch-request"] !== "1"
    ) {
      reply.code(403).send({ error: "missing CSRF header" });
    }
  });
}

/**
 * Baseline security headers on every response; a restrictive CSP on HTML.
 * The SPA has no inline scripts/styles (Vite emits files), and framed
 * documents (PDF preview, mail HTML) are same-origin endpoints that carry
 * their own response CSP inside `<iframe sandbox>`.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook("onSend", async (_request, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Frame-Options", "SAMEORIGIN");
    const type = reply.getHeader("content-type");
    if (typeof type === "string" && type.includes("text/html")) {
      reply.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    }
  });
}

export async function buildApp(
  services: AppServices,
  config: ServerConfig,
  onRoute?: (route: { method: string; url: string }) => void,
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: { paths: ["req.headers.cookie", "req.headers.authorization"], censor: "[redacted]" },
    },
  });
  await app.register(fastifyCookie);
  await app.register(fastifyMultipart, { limits: { fileSize: 100 * 1024 * 1024, files: 20 } });
  await app.register(fastifyWebsocket);

  registerAuthHook(app, services);
  registerSecurityHeaders(app);
  // Release suite: collect the registered route table for the auth matrix.
  if (onRoute)
    app.addHook("onRoute", (route) =>
      onRoute({ method: String(route.method), url: String(route.url) }),
    );

  const guards = makeGuards(services);
  const ctx = { services, guards };

  registerAuthRoutes(app, { ...ctx, cookieSecure: config.cookieSecure });
  registerItemRoutes(app, ctx);
  registerFileRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  registerMonitoringRoutes(app, ctx);
  registerReportingRoutes(app, ctx);
  registerExportRoutes(app, ctx);
  registerWsRoute(app, ctx);

  // Liveness: no auth, no data — safe for load balancers and uptime checks.
  app.get("/healthz", async () => ({
    status: "ok",
    version: process.env.npm_package_version ?? "dev",
    uptime_s: Math.round(process.uptime()),
  }));

  // ---- static web + SPA fallback ---------------------------------------------
  if (config.webDistDir) {
    const root = path.resolve(config.webDistDir);
    mkdirSync(root, { recursive: true });
    await app.register(fastifyStatic, { root, prefix: "/" });

    // Client-side routes (/login, ?item=…) have no server-side file. Unknown
    // non-API GETs serve the SPA entry point; API paths keep their JSON 404.
    const indexHtml = path.join(root, "index.html");
    app.setNotFoundHandler((request, reply) => {
      if (
        request.method === "GET" &&
        !request.url.startsWith("/api/") &&
        !request.url.startsWith("/ws")
      ) {
        reply.type("text/html").send(createReadStream(indexHtml));
        return;
      }
      reply.code(404).send({ error: "not found" });
    });
  }

  return app;
}
