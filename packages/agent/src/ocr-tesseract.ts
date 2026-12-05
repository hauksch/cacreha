import type { OcrProvider } from "./tools/ocr.ts";

export interface TesseractOcrOptions {
  languages?: string;
  /** Worker script/asset paths for fully offline deployments (no CDN fetch). */
  workerPath?: string;
  corePath?: string;
  langPath?: string;
}

/** Minimal structural type for the optional tesseract.js package. */
interface TesseractModule {
  recognize(
    image: Buffer,
    langs: string,
    options?: { workerPath?: string; corePath?: string; langPath?: string },
  ): Promise<{ data: { text: string; confidence?: number } }>;
}

/**
 * In-process OCR via tesseract.js (de+en). Loaded lazily: the deployment must
 * provide the `tesseract.js` package; when absent the provider reports
 * unavailable and the agent is told to ask the user instead. Swappable for an
 * API-backed provider without touching tools or loop.
 */
export function createTesseractOcrProvider(options: TesseractOcrOptions = {}): OcrProvider {
  const languages = options.languages ?? "deu+eng";
  let cached: TesseractModule | null | undefined;

  async function loadTesseract(): Promise<TesseractModule | null> {
    if (cached !== undefined) return cached;
    try {
      // Computed specifier keeps TS from statically resolving the optional dep.
      const specifier = ["tesseract", ".js"].join("");
      const mod = (await import(/* @vite-ignore */ specifier)) as unknown as TesseractModule;
      cached = typeof mod?.recognize === "function" ? mod : null;
    } catch {
      cached = null;
    }
    return cached;
  }

  return {
    async status() {
      const mod = await loadTesseract();
      return mod
        ? { available: true as const, engine: `tesseract.js (${languages})` }
        : { available: false as const, reason: "tesseract.js is not installed on this deployment" };
    },
    async ocrImage(docId, page, image, mimeType) {
      const mod = await loadTesseract();
      if (!mod)
        throw new Error(
          "tesseract.js is not installed on this deployment; ask the user to read the content",
        );
      void mimeType;
      void page;
      void docId;
      const result = await mod.recognize(image, languages, {
        workerPath: options.workerPath,
        corePath: options.corePath,
        langPath: options.langPath,
      });
      return {
        text: result.data.text,
        confidence: result.data.confidence !== undefined ? result.data.confidence / 100 : undefined,
      };
    },
  };
}
