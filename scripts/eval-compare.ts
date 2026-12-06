/**
 * Compares two inference-eval reports scenario by scenario:
 *
 *   npm run eval:compare -- data/eval/inference-report-A.json data/eval/inference-report-B.json
 *
 * Prints per-scenario deltas (accepted, turns, tokens, duration) and an
 * overall verdict. Exit code 1 when a previously passing scenario regressed.
 */
import { readFileSync } from "node:fs";

interface ScenarioResult {
  key: string;
  status: string;
  accepted: boolean;
  turns: number;
  asks: number;
  rejections: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  error?: string;
}

interface Report {
  model?: string;
  thinking?: string;
  prompt_fingerprint?: string;
  results: ScenarioResult[];
}

const [oldPath, newPath] = process.argv.slice(2);
if (!oldPath || !newPath) {
  console.error("usage: tsx scripts/eval-compare.ts <old-report.json> <new-report.json>");
  process.exit(1);
}

const oldReport: Report = JSON.parse(readFileSync(oldPath, "utf8"));
const newReport: Report = JSON.parse(readFileSync(newPath, "utf8"));

const fmt = (r: ScenarioResult): string =>
  `${r.accepted ? "✓" : "✗"} turns=${r.turns} asks=${r.asks} rej=${r.rejections} tok=${r.inputTokens}/${r.outputTokens} ${(r.durationMs / 1000).toFixed(1)}s`;

console.log(
  `alt:  ${oldPath}${oldReport.prompt_fingerprint ? ` (prompt ${oldReport.prompt_fingerprint})` : ""}`,
);
console.log(
  `neu:  ${newPath}${newReport.prompt_fingerprint ? ` (prompt ${newReport.prompt_fingerprint})` : ""}\n`,
);

const keys = [
  ...new Set([...oldReport.results.map((r) => r.key), ...newReport.results.map((r) => r.key)]),
];
const regressions: string[] = [];
const rows: string[] = [
  "| Szenario | alt → neu akzeptiert | Turns | Tokens | Dauer | Urteil |",
  "|---|---|---|---|---|---|",
];
for (const key of keys) {
  const a = oldReport.results.find((r) => r.key === key);
  const b = newReport.results.find((r) => r.key === key);
  if (!a || !b) {
    rows.push(
      `| ${key} | ${a ? "✓" : "—"} → ${b ? "✓" : "—"} | — | — | — | Szenario fehlt in ${!a ? "alt" : "neu"} |`,
    );
    continue;
  }
  const improved = !a.accepted && b.accepted;
  const regressed = a.accepted && !b.accepted;
  if (regressed) regressions.push(key);
  const verdict = regressed
    ? "REGRESSION"
    : improved
      ? "verbessert"
      : a.accepted === b.accepted
        ? "gleich"
        : "—";
  const tokens = `${a.inputTokens + a.outputTokens} → ${b.inputTokens + b.outputTokens}`;
  const duration = `${(a.durationMs / 1000).toFixed(1)}s → ${(b.durationMs / 1000).toFixed(1)}s`;
  rows.push(
    `| ${key} | ${a.accepted ? "✓" : "✗"} → ${b.accepted ? "✓" : "✗"} | ${a.turns} → ${b.turns} | ${tokens} | ${duration} | ${verdict} |`,
  );
}
console.log(rows.join("\n"));

const oldPass = oldReport.results.filter((r) => r.accepted).length;
const newPass = newReport.results.filter((r) => r.accepted).length;
console.log(
  `\n${oldPass}/${oldReport.results.length} → ${newPass}/${newReport.results.length} akzeptiert`,
);
if (regressions.length > 0) {
  console.error(`REGRESSIONEN: ${regressions.join(", ")}`);
  process.exit(1);
}
