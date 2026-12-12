import type { Db } from "./db.ts";
import type { ItemService } from "./item-service.ts";

export interface RecoveryResult {
  runsFailed: number;
  jobsFailed: number;
  itemsFailed: number;
}

/**
 * Crash recovery: a killed process leaves runs, queue jobs and items in
 * transient states (running/queued) that would block restarts forever —
 * `startRun` refuses those statuses. Marks them honestly as failed so every
 * item is startable again after a restart.
 */
export async function recoverAfterCrash(
  db: Db,
  items: ItemService,
  at = new Date().toISOString(),
): Promise<RecoveryResult> {
  const stuckRuns = (await db.all("SELECT id FROM agent_runs WHERE status = 'running'")) as Array<{
    id: string;
  }>;
  for (const run of stuckRuns) {
    await db.run(
      "UPDATE agent_runs SET status = 'failed', finished_at = ?, ended_reason = ? WHERE id = ?",
      [at, "server restarted during run", run.id],
    );
  }

  const jobs = await db.run(
    "UPDATE queue_jobs SET status = 'failed', finished_at = ?, error = ? WHERE status = 'running'",
    [at, "server restart"],
  );

  const stuckItems = (await db.all(
    "SELECT id FROM work_items WHERE status IN ('running', 'queued')",
  )) as Array<{ id: string }>;
  for (const item of stuckItems) {
    await items.setStatus(item.id, "failed");
  }

  return {
    runsFailed: stuckRuns.length,
    jobsFailed: jobs.changes,
    itemsFailed: stuckItems.length,
  };
}
