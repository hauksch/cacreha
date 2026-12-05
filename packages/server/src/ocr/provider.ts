import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { OcrProvider } from "@cch/agent";
import type { Db } from "../db.ts";

/**
 * In-application OCR: Tesseract runs inside resident worker threads, so
 * recognition and PDF rasterization never touch the main event loop and
 * other users are unaffected. A bounded worker pool caps CPU usage; results
 * are cached in SQLite keyed by content hash + page + languages, so repeated
 * OCR of the same page is instant.
 */

interface OcrWorkerSlot {
  worker: Worker;
  busy: boolean;
  inflight?: OcrJob;
  handler?: (message: OcrWorkerMessage) => void;
}

interface OcrWorkerMessage {
  id: string;
  ok: boolean;
  result?: { text: string; confidence?: number };
  error?: string;
}

interface OcrJob {
  id: string;
  kind: "image" | "pdf";
  dataBase64: string;
  page: number;
  sha256: string;
  resolve: (result: { text: string; confidence?: number }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const JOB_TIMEOUT_MS = 180_000;

export interface ServerOcrOptions {
  db: Db;
  dataDir: string;
  /** Override for prepared language data directory (default: <dataDir>/ocr-lang). */
  langDir?: string;
  langs?: string;
  concurrency?: number;
  dpi?: number;
}

function createRequireFromHere(): NodeRequire {
  return createRequire(import.meta.url);
}

/** Resolve a language data file from installed @tesseract.js-data packages. */
function resolveLangFile(lang: string): string | null {
  const req = createRequireFromHere();
  let pkgPath: string;
  try {
    pkgPath = req.resolve(`@tesseract.js-data/${lang}/package.json`);
  } catch {
    return null;
  }
  const pkgDir = path.dirname(pkgPath);
  const candidates = [
    path.join(pkgDir, `${lang}.traineddata.gz`),
    path.join(pkgDir, "4.0.0", `${lang}.traineddata.gz`),
    path.join(pkgDir, `${lang}.traineddata`),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export class ServerOcrProvider implements OcrProvider {
  readonly #db: Db;
  readonly #langs: string;
  readonly #langDir: string;
  readonly #dpi: number;
  readonly #concurrency: number;
  readonly #slots: OcrWorkerSlot[] = [];
  readonly #queue: OcrJob[] = [];
  readonly #workerScriptUrl = new URL("./ocr-worker.mjs", import.meta.url);
  #stats = { hits: 0, misses: 0 };

  constructor(options: ServerOcrOptions) {
    this.#db = options.db;
    this.#langs = options.langs ?? "deu+eng";
    this.#langDir = options.langDir ?? path.join(options.dataDir, "ocr-lang");
    this.#dpi = options.dpi ?? 200;
    this.#concurrency = Math.max(
      1,
      options.concurrency ?? Math.max(1, Math.min(4, os.cpus().length - 1)),
    );
    this.#prepareLangDir();
  }

  #prepareLangDir(): void {
    mkdirSync(this.#langDir, { recursive: true });
    for (const lang of this.#langs.split("+")) {
      const source = resolveLangFile(lang);
      const target = path.join(this.#langDir, `${lang}.traineddata.gz`);
      if (source && !existsSync(target)) {
        copyFileSync(source, target);
      }
    }
  }

  /** True when every requested language has prepared training data. */
  #languagesReady(): boolean {
    return this.#langs
      .split("+")
      .every((lang) => existsSync(path.join(this.#langDir, `${lang}.traineddata.gz`)));
  }

  async status(): Promise<
    { available: true; engine: string } | { available: false; reason: string }
  > {
    if (!this.#languagesReady()) {
      return {
        available: false,
        reason: `no local language data in ${this.#langDir} (expected: ${this.#langs})`,
      };
    }
    return { available: true, engine: `tesseract (${this.#langs}, ${this.#concurrency} worker)` };
  }

  async #cached(
    sha256: string,
    page: number,
  ): Promise<{ text: string; confidence?: number } | null> {
    const row = this.#db.sqlite
      .prepare(
        "SELECT text, confidence FROM ocr_results WHERE sha256 = ? AND page = ? AND langs = ?",
      )
      .get(sha256, page, this.#langs) as { text: string; confidence: number | null } | undefined;
    if (!row) return null;
    this.#stats.hits++;
    return { text: row.text, confidence: row.confidence ?? undefined };
  }

  async #storeCache(
    sha256: string,
    page: number,
    result: { text: string; confidence?: number },
  ): Promise<void> {
    this.#db.sqlite
      .prepare(
        `INSERT INTO ocr_results (sha256, page, langs, text, confidence, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(sha256, page, langs) DO NOTHING`,
      )
      .run(
        sha256,
        page,
        this.#langs,
        result.text,
        result.confidence ?? null,
        new Date().toISOString(),
      );
  }

  async #runJob(
    kind: "image" | "pdf",
    data: Buffer,
    page: number,
    sha256: string,
  ): Promise<{ text: string; confidence?: number }> {
    const cached = await this.#cached(sha256, page);
    if (cached) return cached;
    this.#stats.misses++;

    return new Promise((resolve, reject) => {
      const job: OcrJob = {
        id: `ocr_${crypto.randomUUID().replaceAll("-", "")}`,
        kind,
        dataBase64: data.toString("base64"),
        page,
        sha256,
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.#queue.findIndex((q) => q.id === job.id);
          if (index !== -1) this.#queue.splice(index, 1);
          reject(new Error(`OCR job timed out after ${JOB_TIMEOUT_MS / 1000}s`));
        }, JOB_TIMEOUT_MS),
      };
      job.timer.unref?.();
      this.#queue.push(job);
      this.#pump();
    });
  }

  #pump(): void {
    for (;;) {
      if (this.#queue.length === 0) return;
      let slot = this.#slots.find((s) => !s.busy);
      if (!slot) {
        if (this.#slots.length < this.#concurrency) {
          slot = { worker: this.#spawn(), busy: false };
          this.#slots.push(slot);
        } else {
          return; // all workers busy — jobs wait in the queue
        }
      }
      const current = slot;
      const job = this.#queue.shift()!;
      current.busy = true;
      current.inflight = job;
      const handler = async (message: OcrWorkerMessage) => {
        if (message.id !== job.id) return;
        current.worker.off("message", handler);
        current.busy = false;
        current.inflight = undefined;
        current.handler = undefined;
        clearTimeout(job.timer);
        if (message.ok) {
          // Tesseract reports 0–100; the OcrProvider contract uses 0–1.
          const result = {
            text: message.result!.text,
            confidence:
              message.result!.confidence !== undefined
                ? message.result!.confidence / 100
                : undefined,
          };
          await this.#storeCache(job.sha256, job.page, result);
          job.resolve(result);
        } else {
          job.reject(new Error(message.error ?? "OCR failed"));
        }
        this.#pump();
      };
      current.handler = handler;
      current.worker.on("message", handler);
      current.worker.postMessage({
        id: job.id,
        kind: job.kind,
        dataBase64: job.dataBase64,
        page: job.page,
      });
    }
  }

  #spawn(): Worker {
    const worker = new Worker(this.#workerScriptUrl, {
      workerData: {
        langs: this.#langs,
        langPath: this.#langDir,
        gzip: true,
        dpi: this.#dpi,
        standardFonts: `${path.dirname(createRequireFromHere().resolve("pdfjs-dist/package.json"))}/standard_fonts/`,
      },
    });
    worker.unref();
    worker.on("error", () => {
      const index = this.#slots.findIndex((s) => s.worker === worker);
      if (index === -1) return;
      const slot = this.#slots[index]!;
      this.#slots.splice(index, 1);
      if (slot.inflight) {
        clearTimeout(slot.inflight.timer);
        slot.inflight.reject(new Error("OCR worker crashed"));
      }
      this.#pump();
    });
    return worker;
  }

  /** Exposure for tests/diagnostics (PII-free counters). */
  stats(): { hits: number; misses: number; slots: number; queued: number } {
    return {
      hits: this.#stats.hits,
      misses: this.#stats.misses,
      slots: this.#slots.length,
      queued: this.#queue.length,
    };
  }

  async ocrImage(
    docId: string,
    page: number,
    image: Buffer,
    mimeType: string,
  ): Promise<{ text: string; confidence?: number }> {
    void mimeType;
    void docId;
    const sha256 = createHash("sha256").update(image).digest("hex");
    return this.#runJob("image", image, page, sha256);
  }

  async ocrPdfPage(
    docId: string,
    page: number,
    pdf: Buffer,
  ): Promise<{ text: string; confidence?: number } | null> {
    void docId;
    if (!this.#languagesReady()) return null;
    const sha256 = createHash("sha256").update(pdf).digest("hex");
    return this.#runJob("pdf", pdf, page, sha256);
  }
}
