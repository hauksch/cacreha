import type { Db } from "./db.ts";
import type { ItemService } from "./item-service.ts";
import type { RunService } from "./run-service.ts";

function uuid(): string {
  return randomUUID().replaceAll("-", "");
}

import { randomUUID } from "node:crypto";

function now(): string {
  return new Date().toISOString();
}

/** DB-backed batch queue. Jobs execute sequentially (concurrency via runner). */
export class QueueService {
  readonly #db: Db;
  readonly #items: ItemService;
  readonly #runs: RunService;
  #timer: ReturnType<typeof setInterval> | null = null;
  #active = 0;

  constructor(db: Db, items: ItemService, runs: RunService) {
    this.#db = db;
    this.#items = items;
    this.#runs = runs;
  }

  enqueueRun(itemId: string, userId: string | null): string | { error: string } {
    const jobId = `job_${uuid()}`;
    this.#db.sqlite
      .prepare(
        "INSERT INTO queue_jobs (id, kind, payload_json, status, created_at) VALUES (?, 'run', ?, 'queued', ?)",
      )
      .run(jobId, JSON.stringify({ itemId, userId }), now());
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
      const job = this.#db.sqlite
        .prepare(
          "SELECT id, payload_json FROM queue_jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1",
        )
        .get() as { id: string; payload_json: string } | undefined;
      if (!job) return;
      this.#db.sqlite
        .prepare("UPDATE queue_jobs SET status = 'running', started_at = ? WHERE id = ?")
        .run(now(), job.id);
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
      // Wait for the run to reach a terminal-ish state by polling the item.
      for (;;) {
        await new Promise((r) => setTimeout(r, 500));
        const item = this.#items.getItem(payload.itemId);
        const run = this.#runs.runById(started);
        if (!item || !run) break;
        if (["running", "queued"].includes(item.status)) continue;
        // ask_user holds the run open while status is awaiting_user with an
        // unfinished run; poll until the run itself finishes.
        if (run.status === "running") continue;
        break;
      }
      this.#db.sqlite
        .prepare("UPDATE queue_jobs SET status = 'done', finished_at = ? WHERE id = ?")
        .run(now(), jobId);
    } catch (error) {
      this.#db.sqlite
        .prepare("UPDATE queue_jobs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?")
        .run(now(), error instanceof Error ? error.message : String(error), jobId);
    }
  }

  jobs(
    limit = 100,
  ): Array<{
    id: string;
    kind: string;
    status: string;
    created_at: string;
    finished_at: string | null;
    error: string | null;
  }> {
    return this.#db.sqlite
      .prepare(
        "SELECT id, kind, status, created_at, finished_at, error FROM queue_jobs ORDER BY created_at DESC LIMIT ?",
      )
      .all(limit) as never;
  }
}
