import type { FastifyInstance } from "fastify";
import type { RouteContext } from "./helpers.ts";

/** Per-item WebSocket channels for live run/chat updates. */
export function registerWsRoute(app: FastifyInstance, ctx: RouteContext): void {
  const { services } = ctx;

  app.get("/ws", { websocket: true }, async (socket, request) => {
    const query = request.query as { item?: string };
    const user = await services.auth.authenticateRequest(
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
}
