/**
 * Release tooling: generates the changelog from the commit history and bumps
 * the version with an annotated tag. Follows the repo's commit convention
 * (`feat:`, `fix:`, optionally prefixed with `=` from harness commits).
 *
 *   npm run release -- --dry-run            # preview next patch + changelog
 *   npm run release -- --minor --dry-run
 *   npm run release                         # bump patch, write CHANGELOG.md, tag vX.Y.Z
 *   npm run release -- --minor
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

interface Args {
  bump: "patch" | "minor" | "major";
  dryRun: boolean;
  withAi: boolean;
}

function parseArgs(): Args {
  const raw = process.argv.slice(2);
  const bump = raw.includes("--minor") ? "minor" : raw.includes("--major") ? "major" : "patch";
  return { bump, dryRun: raw.includes("--dry-run"), withAi: raw.includes("--with-ai") };
}

function git(args: string): string {
  return execSync(`git ${args}`, { encoding: "utf8" }).trim();
}

/** `=feat: x` / `feat(scope): y` → { type, scope, message }. */
function normalize(subject: string): { type: string; scope: string; message: string } {
  const cleaned = subject.replace(/^=/, "");
  const match = cleaned.match(/^(\w+)(?:\(([^)]+)\))?:\s*(.+)$/);
  if (!match) return { type: "other", scope: "", message: cleaned };
  return { type: match[1]!, scope: match[2] ?? "", message: match[3]! };
}

const TYPE_LABELS: Record<string, string> = {
  feat: "Features",
  fix: "Fixes",
  perf: "Performance",
  docs: "Dokumentation",
  refactor: "Refactoring",
  test: "Tests",
  style: "Style",
  chore: "Allgemein",
};
const FALLBACK_LABEL = "Allgemein";

function bumpVersion(version: string, bump: Args["bump"]): string {
  const [major, minor, patch] = version.split(".").map(Number);
  if (bump === "major") return `${major! + 1}.0.0`;
  if (bump === "minor") return `${major!}.${minor! + 1}.0`;
  return `${major!}.${minor!}.${patch! + 1}`;
}

const args = parseArgs();
const current = JSON.parse(readFileSync("package.json", "utf8")).version as string;
const next = bumpVersion(current, args.bump);

const lastTag = git("describe --tags --abbrev=0 2>/dev/null || echo ''") || null;
const range = lastTag ? `${lastTag}..HEAD` : "HEAD";
const commits = git(`log ${range} --pretty=%s`).split("\n").filter(Boolean);

const groups = new Map<string, string[]>();
for (const subject of commits) {
  const { type, scope, message } = normalize(subject);
  const label = TYPE_LABELS[type] ?? FALLBACK_LABEL;
  const line = scope ? `${message} (${scope})` : message;
  groups.set(label, [...(groups.get(label) ?? []), line]);
}

const today = new Date().toISOString().slice(0, 10);
let section = `## ${next} — ${today}\n`;
for (const [label, lines] of groups) {
  section += `\n### ${label}\n${lines.map((l) => `- ${l}`).join("\n")}\n`;
}
if (commits.length === 0) section += "\nKeine Änderungen seit dem letzten Release.\n";

console.log(`Release ${current} → ${next} (${args.bump}${args.dryRun ? ", dry-run" : ""})`);
console.log(`Commits seit ${lastTag ?? "Anfang"}: ${commits.length}\n${section}`);

if (args.dryRun) process.exit(0);

// Pre-flight: the standard gate plus the extended release suite must be green
// before anything is tagged. The real-model eval only runs with --with-ai
// (costs money); supply-chain gates run offline.
console.log("running npm run verify …");
execSync("npm run verify", { stdio: "inherit" });
console.log("running npm run test:release …");
execSync("npm run test:release", { stdio: "inherit" });
console.log("running npm run audit:tree …");
execSync("npm run audit:tree", { stdio: "inherit" });
if (args.withAi) {
  console.log("running npm run e2e:ai (real model — costs money) …");
  execSync("npm run e2e:ai", { stdio: "inherit" });
}

// Update version files (root + workspaces, keep versions in lockstep).
for (const file of [
  "package.json",
  "packages/domain/package.json",
  "packages/ingest/package.json",
  "packages/agent/package.json",
  "packages/server/package.json",
  "packages/web/package.json",
]) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.version = next;
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

// Prepend the new section to the changelog.
const changelogPath = "CHANGELOG.md";
const header = "# Changelog\n\n";
const existing = existsSync(changelogPath)
  ? readFileSync(changelogPath, "utf8").replace(/^# Changelog\n\n?/, "")
  : "";
writeFileSync(changelogPath, `${header}${section}\n${existing}`);

git("add -A");
git(`commit -m "release: ${next}"`);
git(`tag -a v${next} -m "v${next}"`);
execSync("npm install --package-lock-only", { stdio: "inherit" });
git("add package-lock.json");
git(`commit --amend --no-edit`);

console.log(`released ${next} — push with: git push origin main --follow-tags`);
