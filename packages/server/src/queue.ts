import { randomUUID } from "node:crypto";
import type { Db } from "./db.ts";
import type { ItemService } from "./item-service.ts";
import type { RunService } from "./run-service.ts";

function uuid(): string {
  return randomUUID().replaceAll("-", "");
}

function now(): string {
  return new Date().toISOString();
}

/** DB-backed batch queue. Jobs execute sequentially (concurrency via runner). */
export class QueueService {
  readonly #db: Db;
  readonly #items: ItemService;
  readonly #runs: RunService;
  readonly #maxConcurrent: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #active = 0;

  constructor(db: Db, items: ItemService, runs: RunService, maxConcurrent = Infinity) {
    this.#db = db;
    this.#items = items;
    this.#runs = runs;
    this.#maxConcurrent = maxConcurrent;
  }

  async enqueueRun(itemId: string, userId: string | null): Promise<string | { error: string }> {
    const jobId = `job_${uuid()}`;
    await this.#db.run(
      "INSERT INTO queue_jobs (id, kind, payload_json, status, created_at) VALUES (?, 'run', ?, 'queued', ?)",
      [jobId, JSON.stringify({ itemId, userId }), now()],
    );
    return jobId;
  }

  startWorker(concurrency: number): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.tick(concurrency), 1000);
    this.#timer.unref?.();
  }

  stopWorker(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  async tick(concurrency: number): Promise<void> {
    while (this.#active < concurrency) {
      // Share the global run budget with directly started runs: never claim a
      // job when the cap is already reached (the job stays queued).
      if (this.#runs.activeRunIds().length >= this.#maxConcurrent) return;
      const job = (await this.#db.get(
        "SELECT id, payload_json FROM queue_jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1",
      )) as { id: string; payload_json: string } | undefined;
      if (!job) return;
      await this.#db.run("UPDATE queue_jobs SET status = 'running', started_at = ? WHERE id = ?", [
        now(),
        job.id,
      ]);
      this.#active++;
      void this.runJob(
        job.id,
        JSON.parse(job.payload_json) as { itemId: string; userId: string | null },
      ).finally(() => {
        this.#active--;
      });
    }
  }

  async runJob(jobId: string, payload: { itemId: string; userId: string | null }): Promise<void> {
    try {
      const started = await this.#runs.startRun(payload.itemId, payload.userId);
      if (typeof started !== "string") throw new Error(started.error);
      await this.#runs.runCompletion(started);
      await this.#db.run("UPDATE queue_jobs SET status = 'done', finished_at = ? WHERE id = ?", [
        now(),
        jobId,
      ]);
    } catch (error) {
      await this.#db.run(
        "UPDATE queue_jobs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?",
        [now(), error instanceof Error ? error.message : String(error), jobId],
      );
    }
  }

  async jobs(limit = 100): Promise<
    Array<{
      id: string;
      kind: string;
      status: string;
      created_at: string;
      finished_at: string | null;
      error: string | null;
    }>
  > {
    return (await this.#db.all(
      "SELECT id, kind, status, created_at, finished_at, error FROM queue_jobs ORDER BY created_at DESC LIMIT ?",
      [limit],
    )) as Array<{
      id: string;
      kind: string;
      status: string;
      created_at: string;
      finished_at: string | null;
      error: string | null;
    }>;
  }
}
