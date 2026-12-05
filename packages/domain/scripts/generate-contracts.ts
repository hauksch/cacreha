import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIffJsonSchema } from "../src/iff-schema.ts";

const here = dirname(fileURLToPath(import.meta.url));
const outPath = join(here, "../../../docs/contracts/iff.schema.json");

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(buildIffJsonSchema(), null, 2)}\n`, "utf8");
console.log(`wrote ${outPath}`);
