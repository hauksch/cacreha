# Dependency & Supply-Chain Review

State as of the 2026-12 hardening pass; re-reviewed after the append/empty-item
feature (see „Review 2026-12 #2“ below) and again once the repository went
public (see „Public-repo threat model“). Revisit quarterly or on every new dependency.

## Public-repo threat model (2026-12 #4)

The repo at github.com/hauksch/cacreha is public; the supply-chain surface now
includes what a stranger can get the CI runner to execute:

- **Install-script prevention, not detection**: both workflows run
  `npm ci --ignore-scripts` — a dependency's `preinstall`/`install`/`postinstall`
  can never execute in a runner, even in a PR that smuggles one into the
  lockfile. `scripts/audit-tree.ts` keeps the tree verified script-free so this
  costs nothing (native/wasm packages ship prebuilt via optionalDependencies;
  verified: full build + suite pass with `--ignore-scripts`).
- **Least-privilege workflows**: both workflows declare `permissions: contents:
  read`, pin actions by commit SHA, reference no secrets, and never use
  `pull_request_target`. There is nothing in CI worth stealing.
- **First-time contributors**: GitHub's default requires manual approval before
  workflows from outside collaborators run — a stranger's PR cannot execute CI
  unattended.
- **Registry-only provenance**: every `resolved` URL in the lockfile points at
  `registry.npmjs.org` (508/508, re-verified after the override regeneration);
  no git or foreign-tarball dependencies exist. Integrity hashes cover the whole
  tree; `npm ci` refuses mismatches.
- **Remaining (GitHub settings, owner decision)**: branch protection on `main`
  (require the `ci` check, block force-push) and secret scanning + push
  protection. Not settable from the workflows.

## Policies

- **Reproducible installs**: the lockfile (`package-lock.json`) is committed; production
  installs use `npm ci` (never `npm install`), `--omit=dev` after the web bundle is
  built. `engine-strict` is on (`.npmrc`) — Node ≥ 22.19 is enforced (`node:sqlite`).
- **Install scripts**: the dependency tree contains **zero** `preinstall`/`install`/
  `postinstall` scripts (verified against the lockfile). Any new transitive dependency
  that adds one must be reviewed before it enters the lockfile. Platform binaries are
  provided via optional dependencies (`@napi-rs/canvas`, `@biomejs/biome`), not downloads.
- **Network at runtime**: the server talks to exactly one external endpoint — the
  configured LLM provider (pi-ai catalog). OCR language data is vendored as npm packages
  (`@tesseract.js-data/{deu,eng}`), not fetched at runtime. `libxml2-wasm` ships its
  WASM blob in the package. The SPA loads only same-origin assets (no CDN).
- **Updates**: run `npm outdated`, apply minor/patch updates deliberately, re-run
  `npm run verify`. Major bumps require reading the changelog; `overrides` in the root
  `package.json` are allowed for transitive pinning with a comment in this file.
  Regenerating the lockfile requires npm ≥ 10 (`npx npm@10 install` after removing
  `package-lock.json` — npm ≤ 9 silently ignores `overrides` in workspaces).
- **Accepting a finding**: any `npm audit` finding that is not fixed must be listed
  below with its reachability rationale. Re-check on every audit change.

## Runtime dependencies (production)

| Package (workspace)                                              | Purpose                                    | Notes                                                                                                                                     |
| ---------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| fastify, @fastify/cookie, @fastify/multipart, @fastify/websocket | HTTP/WS server stack                       | Fastify v5 line; keep in lockstep majors.                                                                                                 |
| @fastify/static (server)                                         | Serves the built SPA + SPA fallback        | **v11** — earlier majors had path-traversal/auth-bypass advisories.                                                                       |
| archiver (server)                                                | Export ZIP streaming                       | v7 with scoped overrides (`glob`/`minimatch` via archiver-utils). v8 is an API rewrite without types — migration is a deliberate project. |
| exceljs (server/ingest)                                          | XLSX read/write                            | Transitives overridden: `uuid` ≥ 11.1.1, `unzipper` ≥ 0.12.5 (Zip-Slip), `glob`/`minimatch` via archiver-utils (see overrides section).   |
| libxml2-wasm (server)                                            | XSD validation of conversion output        | WASM bundled, no network.                                                                                                                 |
| tesseract.js + @napi-rs/canvas + @tesseract.js-data/* (server)   | OCR in worker threads                      | Language packs from the `@tesseract.js-data/*` packages (MIT); canvas is a prebuilt native addon.                                         |
| pdfjs-dist (server)                                              | PDF text extraction + rasterization        | Vendored worker files.                                                                                                                    |
| mailparser (ingest)                                              | eml parsing                                | Mature; heavy transitive tree, audited.                                                                                                   |
| @kenjiuno/msgreader (ingest)                                     | msg parsing                                | Small project — pinned `^1.29.0`; treat updates with care.                                                                                |
| fast-xml-parser, papaparse, fflate (ingest/domain/web)           | XML/CSV/zip primitives                     | No install scripts, no network.                                                                                                           |
| unpdf (ingest)                                                   | Serverless-friendly pdf.js wrapper         |                                                                                                                                           |
| @earendil-works/pi-ai, pi-agent-core, pi-schema (agent/server)   | LLM runtime (models, streaming, tool loop) | The only code that talks to an LLM endpoint; keys from standard env vars.                                                                 |
| @fontsource-variable/inter (root/web)                            | Self-hosted UI font (no CDN)               |                                                                                                                                           |

## Development-only dependencies

vitest (v5), @biomejs/biome, typescript, @types/*, @vitejs/plugin-react, vite (web build
— needed at deploy time, not at runtime), tsx (runtime TS execution — deliberately a
**production** dependency so `npm ci --omit=dev` yields a runnable server).

## Audit findings — resolved via overrides (2026-12 #3)

`npm audit --omit=dev --audit-level=high` reports **0 vulnerabilities**. The
formerly accepted `exceljs → archiver → archiver-utils/zip-stream → glob/minimatch`
chain and the high-severity `unzipper` Zip-Slip advisory (GHSA-2756-j7rr-9464,
`unzipper` reads untrusted xlsx uploads inside exceljs) are fixed with scoped root
`overrides` (regenerate the lockfile after touching them — npm ≤ 9 silently ignores
overrides in workspaces; use `npx npm@10 install` after removing the lockfile):

- `unzipper ^0.12.5` — patched release; exceljs round-trip tests pass.
- `archiver-utils → minimatch ^11.0.11` — clears the minimatch advisories
  (GHSA-g3v3…/escape mismatch) in both archiver chains.
- `archiver-utils → glob ^14.0.7` — clears the glob moderates. archiver-utils only
  uses glob for directory expansion; our export appends in-memory buffers, the
  vulnerable glob paths are unreachable, and the full suite (xlsx ingest, table
  tools, export ZIP, backup round-trip) passes on glob 14.
- `uuid ^11.1.1` — unchanged (buffer bounds in v3/v5/v6 with `buf`).

archiver v8 (upstream fix without overrides) remains a deliberate migration, not a
blind override; revisit when the glob/unzipper overrides get stale.

## Review 2026-12 #2 (dependency tree audit)

- **Declaration gaps closed**: `@cch/agent` was importing `papaparse` and `@cch/server`
  was importing `@earendil-works/pi-agent-core`, `exceljs` and `pdf-lib` without
  declaring them (they resolved via workspace hoisting only). All four are now declared
  where they are used; `@fontsource-variable/inter` moved from the root package to
  `@cch/web` (the only importer).
- **Verification**: script-checked every workspace — declared vs. imported (excluding
  `@cch/*`, `@types/*` and node builtins); all workspaces clean now.
- **Audit**: see the overrides section above (0 findings since 2026-12 #3); zero
  install lifecycle scripts (re-checked).
- **Duplicates**: the `exceljs` nesting chain (`archiver` 5/7, `glob` 7/10/14,
  `minimatch` 3/5/11) and `mailparser`'s AWS SDK chain; npm nesting isolates them
  from each other.
- **Deferred majors** (current == wanted, no advisory; deliberate):
  `@fastify/multipart` 10, `vite` 8, `@vitejs/plugin-react` 6, `unpdf` 2,
  `archiver` 8 (see above), `typescript` 7, `@types/node` 26.
- **Web bundle**: 433 kB JS — contains only react/react-dom/router + app code;
  none of the server-side heavy dependencies leak into it (verified by marker scan).

## Postgres driver (2026-12)

`pg` (node-postgres, MIT, no lifecycle scripts) entered as a production
dependency of `@cch/server` for the postgres driver (docs/deployment.md).
`@types/pg` is dev-only. The driver sits behind the async adapter in
`packages/server/src/db.ts`; the whole server suite runs against a real
PostgreSQL in CI (second job) and locally via `scripts/dev-postgres.sh`.

## Fixed in this pass

- `@fastify/static` 8 → **11**: path traversal, route-guard bypass and non-canonical
  URL authorization-bypass advisories (our SPA-serving path).
- `vitest` 3 → **5** (dev): critical prototype-pollution/RCE advisories in tinypool and
  arbitrary-file-read in @vitest/mocker — dev-only exposure, but upgraded since 5.x
  runs the suite unchanged.
- `uuid` override (see above).
- Baseline security headers + CSP on all server responses; mail HTML moved from
  `srcDoc` (inherits parent CSP) to a sandboxed iframe loading the endpoint directly
  (own CSP). See `docs/operations.md` § Security notes.
