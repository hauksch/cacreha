import type { FastifyInstance } from "fastify";
import type { RouteContext } from "./helpers.ts";

/** A/B experiment reports. */
export function registerReportingRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { services, guards } = ctx;

  app.get(
    "/api/v1/reporting/overview",
    { preHandler: guards.requireUser("teamleader") },
    async (request) => {
      const { days } = request.query as { days?: string };
      return services.reporting.overview(days ? Math.min(90, Math.max(1, Number(days))) : 14);
    },
  );

  app.get(
    "/api/v1/reporting/experiments/:id/report",
    { preHandler: guards.requireUser("teamleader") },
    async (request, reply) => {
      const report = await services.reporting.experimentReport(
        (request.params as { id: string }).id,
      );
      if (!report) return reply.code(404).send({ error: "experiment not found" });
      return report;
    },
  );
}
