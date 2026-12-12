# casecreationharness

[![ci](https://github.com/hauksch/cacreha/actions/workflows/ci.yml/badge.svg)](https://github.com/hauksch/cacreha/actions/workflows/ci.yml)
[![audit](https://github.com/hauksch/cacreha/actions/workflows/audit.yml/badge.svg)](https://github.com/hauksch/cacreha/actions/workflows/audit.yml)
[![pages](https://github.com/hauksch/cacreha/actions/workflows/pages.yml/badge.svg)](https://github.com/hauksch/cacreha/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node 22.19+](https://img.shields.io/badge/node-22.19%2B-green.svg)](https://nodejs.org)
[![Demo](https://img.shields.io/badge/demo-hauksch.github.io%2Fcacreha-blue.svg)](https://hauksch.github.io/cacreha/)

AI harness for creating German debt-collection cases (Inkasso-Fälle) from mixed-format
inbound documents. Work items („Vorgänge“, one chat each) are explored by an LLM agent
using a document tool suite; the agent produces a versioned intermediate format (IFF,
JSON) that is validated by a rule machine, signed off by a human, and converted into the
Fachanwendung import format (XML) for batch export.

German Fachbegriffe are quoted throughout; the domain language lives in `docs/contracts/`.

## Layout

| Path               | Purpose                                                                                                                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/contracts/`  | Versioned contracts: IFF JSON Schema, export XML shape, API, retention, A/B testing                                                                                                                                                     |
| `packages/domain/` | IFF schema + types (zod = source of truth), event-code tables (H/K/Z), persontype classifier, name splitter („SG“ + 4×40 letterhead), rule machine, serializer adapter + placeholder XML                                                |
| `packages/ingest/` | Deterministic intake: magic-byte detection, per-format extraction (eml/msg/pdf incl. ZUGFeRD children, xlsx/csv/xml/json/txt/image/zip), structured text, manifest tree, metadata set for the prompt                                    |
| `packages/agent/`  | Agent runtime on pi-mono (`pi-ai`, `pi-agent-core`): tool suite (documents, search, tables, OCR, `ask_user`, `submit_iff`), prompt assembly, run loop with turn/token budgets, usage/cost capture, deterministic A/B variant assignment |
| `packages/server/` | Fastify app: SQLite (WAL), auth/roles, REST + WebSocket, intake endpoint, run service, batch queue, retention sweeper, ZIP export, monitoring aggregates                                                                                |
| `packages/web/`    | React + Vite SPA: worklist, chat item view with live streaming and IFF review/sign-off, admin (users, monitoring, experiments, audit)                                                                                                   |

## Running (development)

```bash
npm install
npm run build          # includes web build (tsc + vite)
npm run test           # vitest across all packages (fully offline)
npm run dev:server     # Fastify + SQLite on http://127.0.0.1:8420
npm run dev:web        # Vite dev server on http://127.0.0.1:5173 (proxies /api + /ws)
```

First boot with `CCH_ADMIN_PASSWORD` set seeds an `admin` user; create clerks/teamleaders
in the admin UI. Upload creates items assigned to the uploader; the authenticated intake
endpoint (`Authorization: Bearer <api key>`, role `system`) creates unassigned items for
the mail fetcher.

Configuration is environment-based — see [.env.example](./.env.example). The LLM backend
is configured via `CCH_PROVIDER`/`CCH_MODEL` (pi-ai resolves provider API keys from the
standard environment variables, e.g. `ANTHROPIC_API_KEY`). Without a model configured the
run endpoint fails clearly; everything else works.

## Data privacy & retention

Source files, extracted text, chat transcripts, and IFF snapshots contain PII and are
purged `CCH_RETENTION_DAYS` (default 14) after an item reaches a terminal state
(`exported`/`failed`/`cancelled`). Personal data **by proxy** is redacted in the same
pass: rule-finding messages, tool-call summaries (search queries can quote names),
audit free-text details and item titles. Manual deletion of an item is the individual
erasure path and cleans the OCR cache immediately. Retained forever, PII-free: run
records (model, variant, usage/cost, turns), tool-call digests (name, duration, arg
hash — never raw arguments), rule-violation counts, audit actions. The house rule
applies: no person data in logs, metadata, or aggregates — the purge is tested. The
full deletion concept (data map, backup position, Art.-17 flow):
[docs/contracts/retention.md](./docs/contracts/retention.md).

## Testing

`npm run test` runs the offline suites (200+ tests) across the packages:

- golden-file and table-driven tests for schema, rule machine, name splitter, serializers
- fixture corpus (generated eml/pdf incl. embedded ZUGFeRD XML, xlsx, csv, xml, json)
- offline agent e2e via the pi-ai faux provider: explore → rejected submission →
  rectified → accepted
- server integration tests over HTTP (auth/roles, assignment rules, full
  run → sign-off → export lifecycle, monitoring aggregates)
- production behaviors: hashed API keys, login rate limiting, crash recovery,
  run-concurrency cap, message caps, health endpoint

`npm run verify` runs the full gate (typecheck + lint + tests + build). Beyond it:
`npm run test:release` runs the extended release suite (production boot smoke,
endpoint auth matrix, backup round-trip, bundle hygiene) — only before a release,
never in the commit flow; `npm run e2e:ai` is the cost-gated real-model eval.

## Production

Deployment, environment variables, backups, shutdown behavior, crash recovery and
security notes are collected in [docs/operations.md](./docs/operations.md); the
production deployment (PostgreSQL + nginx + Podman containers) in
[docs/deployment.md](./docs/deployment.md); the
dependency & supply-chain review (inventory, audit posture, policies) lives in
[docs/dependencies.md](./docs/dependencies.md). Short form:
single-node process (`npm start`), `CCH_ADMIN_PASSWORD` on first boot, model configured
in Verwaltung, `npm run db:backup` on a timer, `/healthz` for liveness, SIGTERM triggers
a graceful shutdown with bounded wait for active runs; crashed runs are recovered at the
next boot.

## Known limitations (deferred)

- The export XML adapter ships as a documented placeholder plus an admin-configurable
  conversion script with XSD test suite ([docs/operations.md](./docs/operations.md),
  Verwaltung → Export-Format); direct push into the Fachanwendung is not implemented.
- The review UI shows the accepted IFF read-only; user-side IFF editing (and the
  edit-distance metric it enables) is deferred — correction counts per run are the
  current A/B signal.
- Audio intake (voicemail transcription) is out of scope.
- SSO/LDAP login is not implemented (local users + system API keys only); PostgreSQL
  behind the same repository boundaries is a planned swap once multi-node is needed.

## License

[MIT](./LICENSE) — same as the other repos under [hauksch](https://github.com/hauksch).

Third-party notes: the web bundle ships the Inter variable font
([SIL Open Font License 1.1](https://openfontlicense.org/), via
`@fontsource-variable/inter`); OCR language data comes from the
`@tesseract.js-data/*` packages (MIT). The dependency tree is permissive only
(MIT/Apache-2.0/BSD/ISC/OFL — see [docs/dependencies.md](./docs/dependencies.md));
dual-licensed packages are used under their MIT option, and nothing copyleft
touches the source or the built bundle.
