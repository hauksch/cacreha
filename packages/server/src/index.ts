import { type AppServices, buildApp } from "./app.ts";
import { AuthService } from "./auth.ts";
import { ClientService } from "./client-service.ts";
import { loadConfig } from "./config.ts";
import { ConfigService } from "./config-service.ts";
import { Db } from "./db.ts";
import { ExportService } from "./export-service.ts";
import { ItemService } from "./item-service.ts";
import { ServerOcrProvider } from "./ocr/provider.ts";
import { QueueService } from "./queue.ts";
import { ReportingService } from "./reporting-service.ts";
import { createPiExecutor, RunService } from "./run-service.ts";
import { FileStore } from "./storage.ts";
import { WsHub } from "./ws.ts";

export async function main(): Promise<void> {
  const config = loadConfig();
  const db = new Db(config.dataDir);
  const store = new FileStore(config.dataDir, db);
  const configService = new ConfigService(db);
  const auth = new AuthService(db);
  const items = new ItemService(db, store);
  const ws = new WsHub();

  if (auth.countUsers() === 0) {
    if (config.adminPassword) {
      auth.createUser("admin", "admin", config.adminPassword);
      console.log("seeded admin user");
    } else {
      console.warn("no users — create one with CCH_ADMIN_PASSWORD set on first boot");
    }
  }

  const executor = createPiExecutor(config.llmProvider, config.llmModelId, config.thinkingLevel);
  const ocr = new ServerOcrProvider({
    db,
    dataDir: config.dataDir,
    langs: config.ocrLangs,
    concurrency: config.ocrConcurrency,
  });
  const runs = new RunService(
    db,
    items,
    configService,
    (itemId, envelope) => ws.broadcast(itemId, envelope),
    executor,
    { ocr },
  );
  const queue = new QueueService(db, items, runs);
  const exporter = new ExportService(db, items);
  const clients = new ClientService(db);
  const reporting = new ReportingService(db);

  const services: AppServices = {
    db,
    auth,
    items,
    runs,
    queue,
    export: exporter,
    ws,
    configService,
    store,
    clients,
    reporting,
  };
  const app = await buildApp(services, config);

  queue.startWorker(config.queueConcurrency);

  // Retention sweeper: hourly check, purge finished items after N days.
  const sweeper = setInterval(() => {
    try {
      const retentionDays = configService.getRetentionDays(config.retentionDays);
      const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000).toISOString();
      const due = db.sqlite
        .prepare(
          "SELECT id FROM work_items WHERE purged_at IS NULL AND completed_at IS NOT NULL AND completed_at < ?",
        )
        .all(cutoff) as Array<{ id: string }>;
      for (const { id: itemId } of due) {
        store.purgeItem(itemId);
        db.sqlite.prepare("DELETE FROM files WHERE work_item_id = ?").run(itemId);
        db.sqlite.prepare("DELETE FROM messages WHERE work_item_id = ?").run(itemId);
        db.sqlite
          .prepare("UPDATE iff_submissions SET iff_json = '{}' WHERE work_item_id = ?")
          .run(itemId);
        db.sqlite
          .prepare(
            "UPDATE work_items SET purged_at = ?, metadata = '{}', attachment_types = '[]' WHERE id = ?",
          )
          .run(new Date().toISOString(), itemId);
        items.audit("system", "item.purge", itemId, `retention=${retentionDays}d`);
        console.log(`purged item ${itemId}`);
      }
    } catch (error) {
      console.error("sweeper failed:", error);
    }
  }, 3600 * 1000);
  sweeper.unref();

  await app.listen({ port: config.port, host: config.host });
  console.log(`casecreationharness listening on http://${config.host}:${config.port}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
