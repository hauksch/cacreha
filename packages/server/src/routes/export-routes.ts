import type { FastifyInstance } from "fastify";
import type { RouteContext } from "./helpers.ts";

/** Batch ZIP export of signed-off items. */
export function registerExportRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { services, guards } = ctx;

  app.post(
    "/api/v1/export",
    { preHandler: guards.requireUser("teamleader") },
    async (request, reply) => {
      const { item_ids, all_ready } = request.body as { item_ids?: string[]; all_ready?: boolean };
      const ids = all_ready
        ? await services.export.readyItemIds()
        : await services.export.readyItemIds(item_ids);
      await services.export.sendZip(reply, ids, request.user!.id);
      return reply;
    },
  );
}
