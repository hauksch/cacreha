import { extractHtmlBody } from "@cch/ingest";
import type { FastifyInstance } from "fastify";
import { buildGrid } from "../grid.ts";
import type { RouteContext } from "./helpers.ts";

function inlineByType(type: string): boolean {
  return ["pdf", "image", "csv", "xml", "json", "txt"].includes(type);
}

/** File review: raw content, mail HTML, tabular grids, structured-text sections. */
export function registerFileRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { services, guards } = ctx;

  const docType = async (itemId: string, docId: string): Promise<string | undefined> => {
    const ingest = await services.items.ingestData(itemId);
    return ingest?.bundle.manifest.find((m) => m.docId === docId)?.type;
  };

  const storedFile = async (
    itemId: string,
    docId: string,
  ): Promise<{ filename: string; mime: string; storage_key: string } | undefined> => {
    return (await services.db.get(
      "SELECT filename, mime, storage_key FROM files WHERE work_item_id = ? AND doc_id = ?",
      [itemId, docId],
    )) as { filename: string; mime: string; storage_key: string } | undefined;
  };

  app.get(
    "/api/v1/items/:id/files/:docId/content",
    { preHandler: [guards.requireUser("clerk"), guards.requireCanSee()] },
    async (request, reply) => {
      const { id, docId } = request.params as { id: string; docId: string };
      const row = await storedFile(id, docId);
      if (!row?.storage_key)
        return reply.code(404).send({ error: "no stored content for this document" });
      const data = services.store.read(row.storage_key);
      const type = (await docType(id, docId)) ?? "unknown";
      reply.header("Content-Type", row.mime);
      reply.header(
        "Content-Disposition",
        `${inlineByType(type) ? "inline" : "attachment"}; filename="${row.filename.replace(/["\\]/g, "_")}"`,
      );
      return reply.send(data);
    },
  );

  app.get(
    "/api/v1/items/:id/files/:docId/mail-html",
    { preHandler: [guards.requireUser("clerk"), guards.requireCanSee()] },
    async (request, reply) => {
      const { id, docId } = request.params as { id: string; docId: string };
      if ((await docType(id, docId)) !== "eml")
        return reply.code(400).send({ error: "not a mail document" });
      const row = await storedFile(id, docId);
      if (!row?.storage_key) return reply.code(404).send({ error: "no stored content" });
      const html = await extractHtmlBody(services.store.read(row.storage_key));
      if (!html) return reply.code(404).send({ error: "mail has no HTML alternative" });
      // Consumed only inside <iframe sandbox> (no scripts, no same-origin).
      reply.header("Content-Type", "text/html; charset=utf-8");
      reply.header(
        "Content-Security-Policy",
        "default-src 'none'; img-src data: https:; style-src 'unsafe-inline'",
      );
      return reply.send(html);
    },
  );

  app.get(
    "/api/v1/items/:id/files/:docId/grid",
    { preHandler: [guards.requireUser("clerk"), guards.requireCanSee()] },
    async (request, reply) => {
      const { id, docId } = request.params as { id: string; docId: string };
      const query = request.query as { sheet?: string; start?: string; max?: string };
      const type = await docType(id, docId);
      if (type !== "csv" && type !== "xlsx")
        return reply.code(400).send({ error: "not a tabular document" });
      const row = await storedFile(id, docId);
      if (!row?.storage_key) return reply.code(404).send({ error: "no stored content" });
      return buildGrid(services.store.read(row.storage_key), {
        kind: type,
        sheet: query.sheet,
        start: query.start ? Number(query.start) : undefined,
        max: query.max ? Number(query.max) : undefined,
      });
    },
  );

  app.get(
    "/api/v1/items/:id/docs/:docId",
    { preHandler: [guards.requireUser("clerk"), guards.requireCanSee()] },
    async (request, reply) => {
      const { id, docId } = request.params as { id: string; docId: string };
      const doc = (await services.items.ingestData(id))?.bundle.docs.find((d) => d.docId === docId);
      if (!doc) return reply.code(404).send({ error: "document not found" });
      return {
        docId: doc.docId,
        filename: doc.filename,
        type: doc.type,
        notes: doc.notes,
        sections: doc.sections,
      };
    },
  );
}
