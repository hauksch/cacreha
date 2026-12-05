// OCR worker thread: rasterizes PDF pages (pdfjs + @napi-rs/canvas) and runs
// Tesseract recognition fully off the main thread. One job at a time; the
// main-thread pool distributes jobs across several of these workers.
import { parentPort, workerData } from "node:worker_threads";
import { createCanvas } from "@napi-rs/canvas";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createWorker } from "tesseract.js";

const cfg = workerData ?? {};
const MAX_SIDE = 3500;

let workerPromise = null;

async function getTesseractWorker() {
  if (!workerPromise) {
    workerPromise = createWorker(cfg.langs, 1, {
      langPath: cfg.langPath,
      gzip: cfg.gzip !== false,
      logger: () => {},
    });
  }
  return workerPromise;
}

async function ocrImage(buf) {
  const worker = await getTesseractWorker();
  const result = await worker.recognize(buf);
  return { text: result.data.text ?? "", confidence: result.data.confidence };
}

async function rasterizePdfPage(buf, pageNumber) {
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buf),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    standardFontDataUrl: cfg.standardFonts,
  });
  const doc = await loadingTask.promise;

  try {
    const page = await doc.getPage(pageNumber);
    const baseScale = (cfg.dpi ?? 200) / 72;
    const initial = page.getViewport({ scale: baseScale });
    const shrink = Math.min(1, MAX_SIDE / Math.max(initial.width, initial.height));
    const viewport = page.getViewport({ scale: baseScale * shrink });

    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const canvasFactory = {
      create(width, height) {
        const c = createCanvas(width, height);
        return { canvas: c, context: c.getContext("2d") };
      },
      reset(canvasAndContext, width, height) {
        canvasAndContext.canvas.width = width;
        canvasAndContext.canvas.height = height;
      },
      destroy(canvasAndContext) {
        canvasAndContext.canvas = null;
        canvasAndContext.context = null;
      },
    };

    let renderParams = { canvasContext: ctx, viewport, canvasFactory };
    try {
      await page.render(renderParams).promise;
    } catch {
      // Older pdfjs builds take the factory from getDocument instead.
      renderParams = { canvasContext: ctx, viewport };
      await page.render(renderParams).promise;
    }

    const png = canvas.toBuffer("image/png");
    page.cleanup();
    return png;
  } finally {
    await doc.cleanup();
    await loadingTask.destroy();
  }
}

parentPort?.on("message", async (job) => {
  try {
    const buf = Buffer.from(job.dataBase64, "base64");
    const result =
      job.kind === "pdf"
        ? await ocrImage(await rasterizePdfPage(buf, job.page))
        : await ocrImage(buf);
    parentPort.postMessage({ id: job.id, ok: true, result });
  } catch (error) {
    parentPort.postMessage({
      id: job.id,
      ok: false,
      error: String(error && error.message ? error.message : error),
    });
  }
});
