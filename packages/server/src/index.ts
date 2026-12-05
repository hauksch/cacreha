import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { RetentionService } from "./retention-service.ts";
import { createPiExecutor } from "./run-service.ts";
import { createAppServices } from "./services.ts";

export async function main(): Promise<void> {
  const config = loadConfig();
  const { services, store, queue } = createAppServices(config, {
    runExecutor: createPiExecutor(config.llmProvider, config.llmModelId, config.thinkingLevel),
  });
  const retention = new RetentionService(services.db, store, services.items);

  if (services.auth.countUsers() === 0) {
    if (config.adminPassword) {
      services.auth.createUser("admin", "admin", config.adminPassword);
      console.log("seeded admin user");
    } else {
      console.warn("no users — create one with CCH_ADMIN_PASSWORD set on first boot");
    }
  }

  const app = await buildApp(services, config);
  queue.startWorker(config.queueConcurrency);

  // Retention sweeper: hourly check, purge finished items after N days.
  const sweeper = setInterval(() => {
    try {
      const purged = retention.purgeExpired(
        services.configService.getRetentionDays(config.retentionDays),
      );
      for (const itemId of purged) console.log(`purged item ${itemId}`);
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
