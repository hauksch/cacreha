# Dependency & Supply-Chain Review

State as of the 2026-12 hardening pass; re-reviewed after the append/empty-item
feature (see „Review 2026-12 #2“ below). Revisit quarterly or on every new dependency.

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
- **Accepting a finding**: any `npm audit` finding that is not fixed must be listed
  below with its reachability rationale. Re-check on every audit change.

## Runtime dependencies (production)

| Package (workspace)                                              | Purpose                                    | Notes                                                                                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| fastify, @fastify/cookie, @fastify/multipart, @fastify/websocket | HTTP/WS server stack                       | Fastify v5 line; keep in lockstep majors.                                                                                                       |
| @fastify/static (server)                                         | Serves the built SPA + SPA fallback        | **v11** — earlier majors had path-traversal/auth-bypass advisories.                                                                             |
| archiver (server)                                                | Export ZIP streaming                       | v7: transitively pulls `glob` (see accepted findings). v8 is an API rewrite without types — migration is a deliberate project, not an override. |
| exceljs (server/ingest)                                          | XLSX read/write                            | Transitive `uuid` is overridden to ≥ 11.1.1; `glob` chain accepted (below).                                                                     |
| libxml2-wasm (server)                                            | XSD validation of conversion output        | WASM bundled, no network.                                                                                                                       |
| tesseract.js + @napi-rs/canvas + @tesseract.js-data/* (server)   | OCR in worker threads                      | Language packs vendored; canvas is a prebuilt native addon.                                                                                     |
| pdfjs-dist (server)                                              | PDF text extraction + rasterization        | Vendored worker files.                                                                                                                          |
| mailparser (ingest)                                              | eml parsing                                | Mature; heavy transitive tree, audited.                                                                                                         |
| @kenjiuno/msgreader (ingest)                                     | msg parsing                                | Small project — pinned `^1.29.0`; treat updates with care.                                                                                      |
| fast-xml-parser, papaparse, fflate (ingest/domain/web)           | XML/CSV/zip primitives                     | No install scripts, no network.                                                                                                                 |
| unpdf (ingest)                                                   | Serverless-friendly pdf.js wrapper         |                                                                                                                                                 |
| @earendil-works/pi-ai, pi-agent-core, pi-schema (agent/server)   | LLM runtime (models, streaming, tool loop) | The only code that talks to an LLM endpoint; keys from standard env vars.                                                                       |
| @fontsource-variable/inter (root/web)                            | Self-hosted UI font (no CDN)               |                                                                                                                                                 |

## Development-only dependencies

vitest (v5), @biomejs/biome, typescript, @types/*, @vitejs/plugin-react, vite (web build
— needed at deploy time, not at runtime), tsx (runtime TS execution — deliberately a
**production** dependency so `npm ci --omit=dev` yields a runnable server).

## Audit findings — accepted with rationale (2026-12)

`npm audit` currently reports **7 moderate, 0 high, 0 critical** — all transitive via
`exceljs → archiver@7 → archiver-utils/zip-stream → glob ≤ 14.0.5`:

- _Glob: AbortSignal cancellation bypass_ / _absolute `ignore` pattern bypass_: both
  vectors require calling glob's own API with attacker-controlled patterns/signals.
  exceljs/archiver use glob only internally for file expansion; our code appends
  in-memory buffers — the vulnerable paths are unreachable.
- _minimatch ReDoS_ (via glob): input to exceljs/archiver is our own export data, not
  untrusted glob expressions.
- *uuid < 11.1.1* (buffer bounds in v3/v5/v6 with `buf`): overridden to `^11.1.1`
  (verified: exceljs round-trip tests pass on uuid 11).

Upgrading archiver to v8 would clear the glob chain but is a ground-up API rewrite
(class-based, no types, no default export) — tracked as a deliberate migration, not a
blind override. Revisit if any of these moderates get promoted.

## Review 2026-12 #2 (dependency tree audit)

- **Declaration gaps closed**: `@cch/agent` was importing `papaparse` and `@cch/server`
  was importing `@earendil-works/pi-agent-core`, `exceljs` and `pdf-lib` without
  declaring them (they resolved via workspace hoisting only). All four are now declared
  where they are used; `@fontsource-variable/inter` moved from the root package to
  `@cch/web` (the only importer).
- **Verification**: script-checked every workspace — declared vs. imported (excluding
  `@cch/*`, `@types/*` and node builtins); all workspaces clean now.
- **Audit**: unchanged at 7 moderate (the accepted exceljs→archiver→glob chain); no
  deprecated packages; zero install lifecycle scripts (re-checked).
- **Duplicates (35 packages with multiple versions)**: dominated by `exceljs`'s
  `archiver@5` chain (`archiver` 5+7, `archiver-utils` 2/3/5, `glob` 7/10/14,
  `minimatch` 3/5/9/11) and `mailparser`'s AWS SDK chain. Unavoidable without
  replacing exceljs; isolated from each other by npm nesting.
- **Deferred majors** (current == wanted, no advisory; deliberate):
  `@fastify/multipart` 10, `vite` 8, `@vitejs/plugin-react` 6, `unpdf` 2,
  `archiver` 8 (see above), `typescript` 7, `@types/node` 26.
- **Web bundle**: 433 kB JS — contains only react/react-dom/router + app code;
  none of the server-side heavy dependencies leak into it (verified by marker scan).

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
