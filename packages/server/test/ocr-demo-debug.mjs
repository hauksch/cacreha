import path from "node:path";
import { loadConfig } from "../src/config.ts";
import { scanPng } from "../src/demo/fixtures.ts";
import { createAppServices } from "../src/services.ts";

const dataDir = "/home/hauke/Projects/casecreationharness/data/demo";
const config = { ...loadConfig(), dataDir, demo: true };
const { services } = await createAppServices(config, {
  runExecutor: {
    model: () => {
      throw new Error("x");
    },
    streamFn: () => {
      throw new Error("x");
    },
    thinkingLevel: () => "medium",
  },
  demo: true,
});
console.log("ocr present:", services.ocr !== undefined);
console.log("status:", JSON.stringify(await services.ocr.status()));
const png = await scanPng();
try {
  const r = await services.ocr.ocrImage("doc-x", 1, png, "image/png");
  console.log("OCR ok:", JSON.stringify(r.text.slice(0, 100)));
} catch (e) {
  console.log("OCR FAILED:", e.message);
}
process.exit(0);
