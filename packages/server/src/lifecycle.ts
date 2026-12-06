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
export function recoverAfterCrash(
  db: Db,
  items: ItemService,
  at = new Date().toISOString(),
): RecoveryResult {
  const stuckRuns = db.sqlite
    .prepare("SELECT id FROM agent_runs WHERE status = 'running'")
    .all() as Array<{ id: string }>;
  for (const run of stuckRuns) {
    db.sqlite
      .prepare(
        "UPDATE agent_runs SET status = 'failed', finished_at = ?, ended_reason = ? WHERE id = ?",
      )
      .run(at, "server restarted during run", run.id);
  }

  const jobs = db.sqlite
    .prepare(
      "UPDATE queue_jobs SET status = 'failed', finished_at = ?, error = ? WHERE status = 'running'",
    )
    .run(at, "server restart");

  const stuckItems = db.sqlite
    .prepare("SELECT id FROM work_items WHERE status IN ('running', 'queued')")
    .all() as Array<{ id: string }>;
  for (const item of stuckItems) {
    items.setStatus(item.id, "failed");
  }

  return {
    runsFailed: stuckRuns.length,
    jobsFailed: Number(jobs.changes),
    itemsFailed: stuckItems.length,
  };
}
