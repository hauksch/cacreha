import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";

type WebSocket = {
  send(data: string): unknown;
  readyState: number;
  OPEN: number;
  once(event: string, cb: () => void): unknown;
};

/** Per-item WebSocket channels for live run/chat updates. */
export class WsHub {
  readonly #channels = new Map<string, Set<WebSocket>>();

  join(itemId: string, socket: WebSocket): void {
    let set = this.#channels.get(itemId);
    if (!set) {
      set = new Set();
      this.#channels.set(itemId, set);
    }
    set.add(socket);
    socket.once("close", () => {
      set?.delete(socket);
      if (set && set.size === 0) this.#channels.delete(itemId);
    });
  }

  broadcast(itemId: string, envelope: Record<string, unknown>): void {
    const set = this.#channels.get(itemId);
    if (!set) return;
    const message = JSON.stringify({
      ...envelope,
      seq: randomUUID(),
      ts: new Date().toISOString(),
    });
    for (const socket of set) {
      if (socket.readyState === socket.OPEN) socket.send(message);
    }
  }
}
