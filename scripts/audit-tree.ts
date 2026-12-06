/**
 * Supply-chain gate: fails when any dependency in the lockfile declares an
 * install lifecycle script (preinstall/install/postinstall). The current tree
 * is verified clean (see docs/dependencies.md); this keeps it that way.
 *
 *   npm run audit:tree        # or: npx tsx scripts/audit-tree.ts
 */
import { readFileSync } from "node:fs";

const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as {
  packages: Record<string, { scripts?: Record<string, string> }>;
};

const offenders: string[] = [];
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path) continue; // root package
  const scripts = entry.scripts ?? {};
  const hooks = ["preinstall", "install", "postinstall"].filter((hook) => scripts[hook]);
  if (hooks.length > 0) {
    offenders.push(`${path}: ${hooks.map((h) => scripts[h]).join(" ; ")}`);
  }
}

if (offenders.length > 0) {
  console.error("dependencies with install lifecycle scripts found:");
  for (const line of offenders) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`ok: ${Object.keys(lock.packages).length - 1} dependencies, no install scripts`);
